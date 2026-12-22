import fs from 'node:fs';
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
import { createFirebaseChatLogger } from './firebase-logger.js';
import { createMessageHandler, logInfo } from './message-handler.js';
import { getReplyForNow } from './schedule.js';
import { serializeBotSettings, updateBotSettings } from './config.js';
import { createAdminStore, resolveSessionSecret } from './admin-auth.js';
import { createApiServer } from './api-server.js';

export { createMessageHandler } from './message-handler.js';

function removeQrImageIfExists(qrPath) {
  try {
    if (fs.existsSync(qrPath)) {
      fs.unlinkSync(qrPath);
    }
  } catch {
    // abaikan jika file sedang dibuka
  }
}

export async function startBot(config, options = {}) {
  const { sendSelfTestOnConnect = false } = options;
  const stateStore = new DailyStateStore(config.stateFile, config.timezone);
  const botSentMessageIds = new Map();
  const inProgressContacts = new Set();
  const pendingMenuTimers = new Map();
  const ownIds = new Set();

  let activeSocket = null;
  let apiServer = null;
  let isShuttingDown = false;
  let isSwitchingAccount = false;
  let reconnectTimer = null;
  let didSendStartupSelfTest = false;

  const connectionState = {
    state: 'connecting',
    connectedPhone: '',
    connectedName: '',
    qrDataUrl: '',
    qrUpdatedAt: null,
    lastDisconnectCode: null,
    startedAt: new Date().toISOString(),
  };

  const log = (message) => logInfo(config, message);
  const chatLogger = createFirebaseChatLogger(config, { log });

  function rememberBotMessage(id) {
    if (!id) return;
    botSentMessageIds.set(id, Date.now());
    // Bersihkan ID lama (> 5 menit) agar memori tidak menumpuk
    const cutoff = Date.now() - 5 * 60 * 1000;
    for (const [key, createdAt] of botSentMessageIds.entries()) {
      if (createdAt < cutoff) botSentMessageIds.delete(key);
    }
  }

  const handleSingleMessage = createMessageHandler({
    config,
    stateStore,
    runtime: {
      ownIds,
      botSentMessageIds,
      inProgressContacts,
      pendingMenuTimers,
      rememberBotMessage,
      getSocket: () => activeSocket,
    },
    deps: { log, chatLogger },
  });

  function updateOwnIds(user) {
    ownIds.clear();
    if (!user) return;
    if (user.id) {
      const normalized = normalizeJid(user.id);
      ownIds.add(normalized);
      const phone = normalized.split('@')[0].replace(/[^\d]/g, '');
      if (phone) ownIds.add(phone);
    }
    if (user.lid) {
      ownIds.add(normalizeJid(user.lid));
    }
  }

  function clearPendingTimers() {
    for (const timer of pendingMenuTimers.values()) {
      clearTimeout(timer);
    }
    pendingMenuTimers.clear();
  }

  async function connect() {
    if (isShuttingDown) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }

    connectionState.state = 'connecting';
    const { state, saveCreds } = await useMultiFileAuthState(config.authDir);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      browser: Browsers.windows('Desktop'),
      markOnlineOnConnect: false,
      syncFullHistory: false,
    });

    activeSocket = sock;
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async (update) => {
      if (sock !== activeSocket) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        connectionState.state = 'qr';
        connectionState.connectedPhone = '';
        connectionState.connectedName = '';
        connectionState.qrUpdatedAt = new Date().toISOString();

        console.log('\n======================================================');
        console.log('SCAN QR CODE INI DARI WHATSAPP DI HP KAMU:');
        console.log('Buka WhatsApp -> Perangkat Tertaut -> Tautkan Perangkat');
        console.log('======================================================\n');
        qrcodeTerminal.generate(qr, { small: true });

        try {
          connectionState.qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          await QRCode.toFile(config.qrImagePath, qr, { width: 420, margin: 2 });
          log(`QR Code juga disimpan sebagai gambar di: ${config.qrImagePath}`);
        } catch (err) {
          log(`Gagal membuat gambar QR Code: ${err.message}`);
        }
      }

      if (connection === 'open') {
        removeQrImageIfExists(config.qrImagePath);
        updateOwnIds(sock.user);
        const selfJid = sock.user?.id ? normalizeJid(sock.user.id) : '';
        const me = selfJid ? selfJid.split('@')[0] : 'terhubung';

        connectionState.state = 'connected';
        connectionState.connectedPhone = me;
        connectionState.connectedName = sock.user?.name || '';
        connectionState.qrDataUrl = '';
        connectionState.qrUpdatedAt = null;
        connectionState.lastDisconnectCode = null;

        log(`BOT AKTIF & TERHUBUNG ke WhatsApp (${me})!`);

        // Pulihkan timer menu tertunda dari daily-state.json jika bot sempat restart sebelum menu terkirim
        handleSingleMessage.restorePendingMenuTimers(sock);

        if (sendSelfTestOnConnect && !didSendStartupSelfTest && selfJid) {
          didSendStartupSelfTest = true;
          await handleSingleMessage.runStartupSelfTest(sock, selfJid, me);
        }
      }

      if (connection === 'close') {
        if (isShuttingDown || isSwitchingAccount) return;
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        connectionState.lastDisconnectCode = statusCode ?? null;

        if (isLoggedOut) {
          removeQrImageIfExists(config.qrImagePath);
          connectionState.state = 'logged_out';
          connectionState.connectedPhone = '';
          connectionState.connectedName = '';
          connectionState.qrDataUrl = '';
          log(
            'Sesi WhatsApp terputus (logged out). Gunakan tombol "Ganti Nomor WA" di Dashboard atau hapus folder "auth_info" lalu jalankan ulang.'
          );
          return;
        }

        connectionState.state = 'disconnected';
        log(
          `Koneksi terputus (kode: ${statusCode ?? 'unknown'}). Menyambungkan ulang dalam 3 detik...`
        );
        reconnectTimer = setTimeout(() => {
          connect().catch((err) => {
            log(`Gagal menyambungkan ulang: ${err.message}`);
          });
        }, 3000);
      }
    });

    sock.ev.on('messages.upsert', async (upsert) => {
      if (sock !== activeSocket) return;
      // Hanya proses pesan real-time baru, abaikan sinkronisasi riwayat lama (append)
      if (upsert.type !== 'notify') return;

      for (const msg of upsert.messages || []) {
        try {
          await handleSingleMessage(sock, msg);
        } catch (err) {
          log(`Error memproses pesan: ${err.message}`);
        }
      }
    });
  }

  const botController = {
    getStatus() {
      const workReply = getReplyForNow(config, new Date());
      return {
        ...connectionState,
        workMode: workReply.mode,
        inWorkHours: workReply.inWorkHours,
        firebaseEnabled: Boolean(chatLogger.enabled),
        firebaseCollection: chatLogger.collectionName || '',
        settings: serializeBotSettings(config),
      };
    },
    async switchAccount() {
      isSwitchingAccount = true;
      try {
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        clearPendingTimers();
        ownIds.clear();
        connectionState.state = 'connecting';
        connectionState.connectedPhone = '';
        connectionState.connectedName = '';
        connectionState.qrDataUrl = '';
        connectionState.qrUpdatedAt = null;
        removeQrImageIfExists(config.qrImagePath);

        const prevSocket = activeSocket;
        activeSocket = null;
        if (prevSocket) {
          try {
            await prevSocket.logout();
          } catch {
            try {
              prevSocket.end(undefined);
            } catch {
              // abaikan
            }
          }
        }

        if (fs.existsSync(config.authDir)) {
          fs.rmSync(config.authDir, { recursive: true, force: true });
        }
      } finally {
        isSwitchingAccount = false;
      }

      // Jalankan koneksi baru agar QR Code baru langsung terbit ke Dashboard & terminal
      connect().catch((err) => {
        log(`Gagal memulai sesi QR baru: ${err.message}`);
      });
    },
    async reconnect() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      const prevSocket = activeSocket;
      activeSocket = null;
      if (prevSocket) {
        try {
          prevSocket.end(undefined);
        } catch {
          // abaikan
        }
      }
      connect().catch((err) => {
        log(`Gagal menyambungkan ulang: ${err.message}`);
      });
    },
    listContacts() {
      return stateStore.listContacts(new Date());
    },
    resetContact(contactKey) {
      const timer = pendingMenuTimers.get(contactKey);
      if (timer) {
        clearTimeout(timer);
        pendingMenuTimers.delete(contactKey);
      }
      return stateStore.resetContact(contactKey, new Date());
    },
    pauseContact(contactKey) {
      const timer = pendingMenuTimers.get(contactKey);
      if (timer) {
        clearTimeout(timer);
        pendingMenuTimers.delete(contactKey);
      }
      stateStore.markAdminPaused(contactKey, new Date());
    },
    getSettings() {
      return serializeBotSettings(config);
    },
    updateSettings(patch) {
      return updateBotSettings(config, patch, { persistToEnv: true });
    },
  };

  // Jalankan REST API Server untuk Web Admin Dashboard terpisah (jika API_ENABLED=true)
  if (config.apiEnabled) {
    const adminStore = createAdminStore({
      db: chatLogger.db || null,
      collectionName: config.firebaseAdminCollection,
      fallbackFile: config.adminUsersFallbackFile,
      bootstrapUsername: config.bootstrapAdminUsername,
      bootstrapPassword: config.bootstrapAdminPassword,
      log,
    });
    await adminStore.ensureBootstrapAdmin();

    const sessionSecret = resolveSessionSecret(
      config.adminSessionSecret,
      config.sessionSecretFile
    );

    apiServer = createApiServer({
      config,
      adminStore,
      sessionSecret,
      botController,
      chatLogger,
      log,
    });

    await new Promise((resolve, reject) => {
      apiServer.once('error', reject);
      apiServer.listen(config.apiPort, config.apiHost, () => {
        apiServer.off('error', reject);
        log(
          `[API] Admin Dashboard API aktif di http://${config.apiHost}:${config.apiPort} (auth store: ${adminStore.storageMode})`
        );
        resolve();
      });
    });
  }

  function shutdown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    clearPendingTimers();
    removeQrImageIfExists(config.qrImagePath);
    log('Menghentikan bot dengan aman...');
    try {
      apiServer?.close();
    } catch {
      // abaikan
    }
    try {
      activeSocket?.end(undefined);
    } catch {
      // abaikan
    }
    process.exit(0);
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  await connect();
}
