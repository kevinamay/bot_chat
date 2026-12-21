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
          await handleSingleMessage.runStartupSelfTest(sock, selfJid, me);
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
