import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import qrcodeTerminal from 'qrcode-terminal';
import QRCode from 'qrcode';
import { DailyStateStore } from './state.js';
import { normalizeJid } from './filter.js';
import { createMessageHandler } from './message-handler.js';

function removeFileIfExists(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // abaikan
  }
}

/**
 * Mengelola satu atau banyak akun WhatsApp secara bersamaan (masing-masing dengan sesi auth_info & QR sendiri).
 * Akun "default" memakai folder `auth_info/` dan `data/daily-state.json` yang sudah ada agar tidak perlu scan ulang.
 */
export function createWaAccountManager({
  config,
  chatLogger,
  inboxStore,
  log,
  sendSelfTestOnConnect = false,
  createSocketFn = null,
}) {
  const registryFile = path.join(config.rootDir, 'data', 'wa-accounts.json');
  const multiAuthRoot = path.join(config.rootDir, 'auth_info_accounts');
  const sessions = new Map();
  let isShuttingDown = false;

  function loadRegistry() {
    let list = [];
    if (fs.existsSync(registryFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(registryFile, 'utf8'));
        if (Array.isArray(parsed)) list = parsed;
      } catch {
        list = [];
      }
    }
    if (!list.some((a) => a.id === 'default')) {
      list.unshift({
        id: 'default',
        label: 'WA Utama',
        isDefault: true,
        createdAt: new Date().toISOString(),
      });
      saveRegistry(list);
    }
    return list;
  }

  function saveRegistry(list) {
    const dir = path.dirname(registryFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${registryFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), 'utf8');
    fs.renameSync(tmp, registryFile);
  }

  function resolveAccountPaths(account) {
    if (account.id === 'default') {
      return {
        authDir: config.authDir,
        stateFile: config.stateFile,
        qrImagePath: config.qrImagePath,
      };
    }
    return {
      authDir: path.join(multiAuthRoot, account.id),
      stateFile: path.join(config.rootDir, 'data', `daily-state-${account.id}.json`),
      qrImagePath: path.join(config.rootDir, 'data', `qr-${account.id}.png`),
    };
  }

  function createSession(accountMeta) {
    const paths = resolveAccountPaths(accountMeta);
    const stateStore = new DailyStateStore(paths.stateFile, config.timezone);
    const botSentMessageIds = new Map();
    const inProgressContacts = new Set();
    const pendingMenuTimers = new Map();
    const ownIds = new Set();

    let activeSocket = null;
    let reconnectTimer = null;
    let isSwitching = false;
    let isRemoved = false;
    let didSendStartupSelfTest = false;

    const status = {
      id: accountMeta.id,
      label: accountMeta.label || accountMeta.id,
      isDefault: Boolean(accountMeta.isDefault || accountMeta.id === 'default'),
      state: 'connecting',
      connectedPhone: '',
      connectedName: '',
      qrDataUrl: '',
      qrUpdatedAt: null,
      lastDisconnectCode: null,
      startedAt: new Date().toISOString(),
    };

    const acctLog = (msg) =>
      log(accountMeta.id === 'default' ? msg : `[WA:${status.label}] ${msg}`);

    function rememberBotMessage(id) {
      if (!id) return;
      botSentMessageIds.set(id, Date.now());
      const cutoff = Date.now() - 5 * 60 * 1000;
      for (const [key, createdAt] of botSentMessageIds.entries()) {
        if (createdAt < cutoff) botSentMessageIds.delete(key);
      }
    }

    function clearPendingTimers() {
      for (const timer of pendingMenuTimers.values()) clearTimeout(timer);
      pendingMenuTimers.clear();
    }

    function updateOwnIds(user) {
      ownIds.clear();
      if (!user) return;
      if (user.id) {
        const normalized = normalizeJid(user.id);
        ownIds.add(normalized);
        const phone = normalized.split('@')[0].replace(/[^\d]/g, '');
        if (phone) ownIds.add(phone);
      }
      if (user.lid) ownIds.add(normalizeJid(user.lid));
    }

    const handleSingleMessage = createMessageHandler({
      config,
      stateStore,
      runtime: {
        accountId: status.id,
        accountLabel: status.label,
        ownIds,
        botSentMessageIds,
        inProgressContacts,
        pendingMenuTimers,
        rememberBotMessage,
        getSocket: () => activeSocket,
      },
      deps: {
        log: acctLog,
        chatLogger,
        onChatActivity: (activity) => {
          if (inboxStore) {
            Promise.resolve(
              inboxStore.recordMessage({
                ...activity,
                accountId: status.id,
                accountLabel: status.label,
              })
            ).catch(() => {});
          }
        },
      },
    });

    async function connect() {
      if (isShuttingDown || isRemoved) return;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }

      status.state = 'connecting';
      let sock;
      if (typeof createSocketFn === 'function') {
        sock = await createSocketFn({ account: accountMeta, paths });
      } else {
        const { state, saveCreds } = await useMultiFileAuthState(paths.authDir);
        const { version } = await fetchLatestBaileysVersion();

        sock = makeWASocket({
          version,
          auth: state,
          logger: pino({ level: 'silent' }),
          browser: Browsers.windows('Desktop'),
          markOnlineOnConnect: false,
          syncFullHistory: false,
        });
        sock.ev.on('creds.update', saveCreds);
      }

      activeSocket = sock;

      sock.ev.on('connection.update', async (update) => {
        if (sock !== activeSocket) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          status.state = 'qr';
          status.connectedPhone = '';
          status.connectedName = '';
          status.qrUpdatedAt = new Date().toISOString();

          if (status.isDefault) {
            console.log('\n======================================================');
            console.log('SCAN QR CODE INI DARI WHATSAPP DI HP KAMU:');
            console.log('Buka WhatsApp -> Perangkat Tertaut -> Tautkan Perangkat');
            console.log('======================================================\n');
            qrcodeTerminal.generate(qr, { small: true });
          } else {
            acctLog('QR Code baru tersedia di Web Admin Dashboard -> Koneksi & QR WA.');
          }

          try {
            status.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
            const qrDir = path.dirname(paths.qrImagePath);
            if (!fs.existsSync(qrDir)) fs.mkdirSync(qrDir, { recursive: true });
            await QRCode.toFile(paths.qrImagePath, qr, { width: 420, margin: 2 });
          } catch (err) {
            acctLog(`Gagal membuat gambar QR Code: ${err.message}`);
          }
        }

        if (connection === 'open') {
          removeFileIfExists(paths.qrImagePath);
          updateOwnIds(sock.user);
          const selfJid = sock.user?.id ? normalizeJid(sock.user.id) : '';
          const me = selfJid ? selfJid.split('@')[0] : 'terhubung';

          status.state = 'connected';
          status.connectedPhone = me;
          status.connectedName = sock.user?.name || '';
          status.qrDataUrl = '';
          status.qrUpdatedAt = null;
          status.lastDisconnectCode = null;

          acctLog(`BOT AKTIF & TERHUBUNG ke WhatsApp (${me})!`);
          handleSingleMessage.restorePendingMenuTimers(sock);

          if (status.isDefault && sendSelfTestOnConnect && !didSendStartupSelfTest && selfJid) {
            didSendStartupSelfTest = true;
            await handleSingleMessage.runStartupSelfTest(sock, selfJid, me);
          }
        }

        if (connection === 'close') {
          if (isShuttingDown || isSwitching || isRemoved) return;
          const statusCode = lastDisconnect?.error?.output?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          status.lastDisconnectCode = statusCode ?? null;

          if (isLoggedOut) {
            removeFileIfExists(paths.qrImagePath);
            status.state = 'logged_out';
            status.connectedPhone = '';
            status.connectedName = '';
            status.qrDataUrl = '';
            acctLog('Sesi WhatsApp terputus (logged out). Klik "Ganti Nomor WA" di Dashboard untuk scan QR baru.');
            return;
          }

          status.state = 'disconnected';
          acctLog(`Koneksi terputus (kode: ${statusCode ?? 'unknown'}). Menyambungkan ulang dalam 3 detik...`);
          reconnectTimer = setTimeout(() => {
            connect().catch((err) => acctLog(`Gagal menyambungkan ulang: ${err.message}`));
          }, 3000);
        }
      });

      sock.ev.on('messages.upsert', async (upsert) => {
        if (sock !== activeSocket) return;
        if (upsert.type !== 'notify') return;
        for (const msg of upsert.messages || []) {
          try {
            await handleSingleMessage(sock, msg);
          } catch (err) {
            acctLog(`Error memproses pesan: ${err.message}`);
          }
        }
      });
    }

    async function switchAccount() {
      isSwitching = true;
      try {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        clearPendingTimers();
        ownIds.clear();
        status.state = 'connecting';
        status.connectedPhone = '';
        status.connectedName = '';
        status.qrDataUrl = '';
        status.qrUpdatedAt = null;
        removeFileIfExists(paths.qrImagePath);

        const prev = activeSocket;
        activeSocket = null;
        if (prev) {
          try {
            await prev.logout();
          } catch {
            try {
              prev.end(undefined);
            } catch {
              // abaikan
            }
          }
        }

        if (fs.existsSync(paths.authDir)) {
          fs.rmSync(paths.authDir, { recursive: true, force: true });
        }
      } finally {
        isSwitching = false;
      }

      connect().catch((err) => acctLog(`Gagal memulai sesi QR baru: ${err.message}`));
    }

    async function reconnect() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const prev = activeSocket;
      activeSocket = null;
      if (prev) {
        try {
          prev.end(undefined);
        } catch {
          // abaikan
        }
      }
      connect().catch((err) => acctLog(`Gagal menyambungkan ulang: ${err.message}`));
    }

    async function sendDashboardAdminReply({ contactKey, replyJid, phoneNumber, displayName, text, actingUser }) {
      if (!activeSocket || status.state !== 'connected') {
        throw new Error(`Nomor WhatsApp "${status.label}" sedang tidak terhubung.`);
      }
      const targetJid = replyJid || contactKey;
      const sent = await activeSocket.sendMessage(targetJid, { text });
      const waMessageId = sent?.key?.id || '';
      rememberBotMessage(waMessageId);

      // Pause bot untuk nomor ini sampai jam 00:00 & batalkan timer menu tertunda
      const timer = pendingMenuTimers.get(contactKey);
      if (timer) {
        clearTimeout(timer);
        pendingMenuTimers.delete(contactKey);
      }
      stateStore.markAdminPaused(contactKey, new Date());

      const now = new Date();
      const logEntry = {
        contactKey,
        phoneNumber: phoneNumber || contactKey.split('@')[0],
        displayName: displayName || '',
        direction: 'outgoing',
        senderRole: 'admin',
        messageType: 'text',
        eventType: 'admin_reply',
        text,
        waMessageId,
        timestamp: now,
        meta: {
          via: 'dashboard',
          accountId: status.id,
          accountLabel: status.label,
          adminId: actingUser.id,
          adminUsername: actingUser.username,
          adminName: actingUser.name || actingUser.username,
        },
      };

      if (chatLogger) {
        await chatLogger.logChat(logEntry);
      }
      if (inboxStore) {
        await inboxStore.recordMessage({
          accountId: status.id,
          accountLabel: status.label,
          contactKey,
          replyJid: targetJid,
          phoneNumber: logEntry.phoneNumber,
          displayName: displayName || '',
          direction: 'outgoing',
          senderRole: 'admin',
          eventType: 'admin_reply',
          text,
          waMessageId,
          timestampIso: now.toISOString(),
          adminName: actingUser.name || actingUser.username,
          adminUsername: actingUser.username,
        });
      }

      acctLog(
        `[DASHBOARD REPLY] ${actingUser.name} (@${actingUser.username}) membalas ke ${logEntry.phoneNumber} -> bot auto-pause.`
      );
      return { waMessageId, sentAt: now.toISOString() };
    }

    async function destroy({ wipeAuth = false } = {}) {
      isRemoved = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      clearPendingTimers();
      removeFileIfExists(paths.qrImagePath);
      const prev = activeSocket;
      activeSocket = null;
      if (prev) {
        try {
          if (wipeAuth) await prev.logout();
        } catch {
          // abaikan
        }
        try {
          prev.end(undefined);
        } catch {
          // abaikan
        }
      }
      if (wipeAuth && fs.existsSync(paths.authDir)) {
        fs.rmSync(paths.authDir, { recursive: true, force: true });
      }
    }

    return {
      status,
      stateStore,
      pendingMenuTimers,
      connect,
      switchAccount,
      reconnect,
      sendDashboardAdminReply,
      destroy,
    };
  }

  async function startAll() {
    const accounts = loadRegistry();
    for (const acc of accounts) {
      if (!sessions.has(acc.id)) {
        const session = createSession(acc);
        sessions.set(acc.id, session);
        session.connect().catch((err) => log(`Gagal memulai akun WA "${acc.label}": ${err.message}`));
      }
    }
  }

  function listAccounts() {
    return [...sessions.values()].map((s) => ({ ...s.status }));
  }

  function getDefaultStatus() {
    const def = sessions.get('default');
    return def ? { ...def.status } : null;
  }

  async function addAccount(rawLabel) {
    const label = String(rawLabel || '').trim().slice(0, 40);
    if (!label) {
      throw new Error('Nama/label nomor WhatsApp wajib diisi (contoh: WA Sales 2).');
    }
    const accounts = loadRegistry();
    if (accounts.length >= 10) {
      throw new Error('Maksimal 10 nomor WhatsApp per instance server.');
    }
    const id = `wa_${crypto.randomBytes(4).toString('hex')}`;
    const meta = { id, label, isDefault: false, createdAt: new Date().toISOString() };
    accounts.push(meta);
    saveRegistry(accounts);

    const session = createSession(meta);
    sessions.set(id, session);
    session.connect().catch((err) => log(`Gagal menghubungkan akun WA baru "${label}": ${err.message}`));
    return { ...session.status };
  }

  async function switchAccount(accountId = 'default') {
    const session = sessions.get(accountId);
    if (!session) throw new Error(`Akun WhatsApp "${accountId}" tidak ditemukan.`);
    await session.switchAccount();
    return { ...session.status };
  }

  async function reconnectAccount(accountId = 'default') {
    const session = sessions.get(accountId);
    if (!session) throw new Error(`Akun WhatsApp "${accountId}" tidak ditemukan.`);
    await session.reconnect();
    return { ...session.status };
  }

  async function removeAccount(accountId) {
    if (accountId === 'default') {
      throw new Error('Akun WA Utama tidak bisa dihapus. Gunakan tombol "Ganti Nomor WA" untuk mengganti nomornya.');
    }
    const session = sessions.get(accountId);
    if (!session) throw new Error(`Akun WhatsApp "${accountId}" tidak ditemukan.`);
    await session.destroy({ wipeAuth: true });
    sessions.delete(accountId);

    const accounts = loadRegistry().filter((a) => a.id !== accountId);
    saveRegistry(accounts);
    return true;
  }

  function listAllContacts() {
    const all = [];
    for (const session of sessions.values()) {
      for (const c of session.stateStore.listContacts(new Date())) {
        all.push({
          ...c,
          accountId: session.status.id,
          accountLabel: session.status.label,
        });
      }
    }
    return all.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }

  function resetContact(contactKey, accountId = 'default') {
    const session = sessions.get(accountId) || sessions.get('default');
    if (!session) return false;
    const timer = session.pendingMenuTimers.get(contactKey);
    if (timer) {
      clearTimeout(timer);
      session.pendingMenuTimers.delete(contactKey);
    }
    return session.stateStore.resetContact(contactKey, new Date());
  }

  function pauseContact(contactKey, accountId = 'default') {
    const session = sessions.get(accountId) || sessions.get('default');
    if (!session) return;
    const timer = session.pendingMenuTimers.get(contactKey);
    if (timer) {
      clearTimeout(timer);
      session.pendingMenuTimers.delete(contactKey);
    }
    session.stateStore.markAdminPaused(contactKey, new Date());
  }

  async function sendDashboardAdminReply(accountId, payload) {
    const session = sessions.get(accountId || 'default');
    if (!session) {
      throw new Error(`Akun WhatsApp "${accountId}" tidak ditemukan.`);
    }
    return await session.sendDashboardAdminReply(payload);
  }

  async function shutdownAll() {
    isShuttingDown = true;
    for (const session of sessions.values()) {
      await session.destroy({ wipeAuth: false });
    }
    sessions.clear();
  }

  return {
    startAll,
    listAccounts,
    getDefaultStatus,
    addAccount,
    switchAccount,
    reconnectAccount,
    removeAccount,
    listAllContacts,
    resetContact,
    pauseContact,
    sendDashboardAdminReply,
    shutdownAll,
  };
}
