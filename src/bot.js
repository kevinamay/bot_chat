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
import { getReplyForNow } from './schedule.js';
import { DailyStateStore } from './state.js';
import { buildWelcomeMenuPayload, sendWithFallback } from './menu.js';
import { normalizeJid } from './filter.js';
import { createMessageHandler, logInfo, sleep } from './message-handler.js';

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
  let isShuttingDown = false;
  let reconnectTimer = null;
  let didSendStartupSelfTest = false;

  const log = (message) => logInfo(config, message);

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
    deps: { log },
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

  async function sendStartupSelfTest(sock, selfJid, me) {
    try {
      await sleep(2000);
      const reply = getReplyForNow(config, new Date());
      let sent;
      if (config.menu) {
        const payloads = buildWelcomeMenuPayload(config.menu, {
          inWorkHours: reply.inWorkHours,
          displayName: sock.user?.name || '',
        });
        sent = await sendWithFallback(sock, selfJid, payloads, {
          contextLabel: 'SELF-TEST',
          log,
        });
      } else {
        const testMsg =
          `✅ *TEST KONEKSI BOT BERHASIL*\n` +
          `Bot aktif di nomor *${me}*.\n` +
          `Mode saat ini: *${reply.mode}*\n\n` +
          `Contoh balasan otomatis yang akan terkirim ke pengirim baru:\n` +
          `"${reply.text}"\n\n` +
          `_(Tips: balas *!testbot* di chat ini kapan saja untuk mengetes respons bot tanpa perlu HP kedua.)_`;
        sent = await sock.sendMessage(selfJid, { text: testMsg });
      }
      rememberBotMessage(sent?.key?.id);
      log(`[SELF-TEST] Pesan menu uji coba terkirim ke ${me} (chat diri sendiri).`);
    } catch (err) {
      log(`[SELF-TEST] Gagal mengirim pesan tes koneksi: ${err?.message || err}`);
    }
  }

  async function connect() {
    if (isShuttingDown) return;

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
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        console.log('\n======================================================');
        console.log('SCAN QR CODE INI DARI WHATSAPP DI HP KAMU:');
        console.log('Buka WhatsApp -> Perangkat Tertaut -> Tautkan Perangkat');
        console.log('======================================================\n');
        qrcodeTerminal.generate(qr, { small: true });

        try {
          await QRCode.toFile(config.qrImagePath, qr, { width: 420, margin: 2 });
          log(`QR Code juga disimpan sebagai gambar di: ${config.qrImagePath}`);
        } catch (err) {
          log(`Gagal menyimpan gambar qr.png: ${err.message}`);
        }
      }

      if (connection === 'open') {
        removeQrImageIfExists(config.qrImagePath);
        updateOwnIds(sock.user);
        const selfJid = sock.user?.id ? normalizeJid(sock.user.id) : '';
        const me = selfJid ? selfJid.split('@')[0] : 'terhubung';
        log(`BOT AKTIF & TERHUBUNG ke WhatsApp (${me})!`);

        // Pulihkan timer menu tertunda dari daily-state.json jika bot sempat restart sebelum menu terkirim
        handleSingleMessage.restorePendingMenuTimers(sock);

        if (sendSelfTestOnConnect && !didSendStartupSelfTest && selfJid) {
          didSendStartupSelfTest = true;
          await sendStartupSelfTest(sock, selfJid, me);
        }
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;

        if (isShuttingDown) return;

        if (isLoggedOut) {
          removeQrImageIfExists(config.qrImagePath);
          log(
            'Sesi WhatsApp terputus (logged out). Hapus folder "auth_info" lalu jalankan ulang "npm start" untuk scan QR baru.'
          );
          return;
        }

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

  function shutdown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    for (const timer of pendingMenuTimers.values()) {
      clearTimeout(timer);
    }
    pendingMenuTimers.clear();
    removeQrImageIfExists(config.qrImagePath);
    log('Menghentikan bot dengan aman...');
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
