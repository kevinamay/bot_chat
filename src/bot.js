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
import { getReplyForNow, getZonedParts } from './schedule.js';
import { DailyStateStore } from './state.js';
import {
  extractContactInfo,
  isPrivateChatJid,
  isSelfChat,
  isStaleMessage,
  isUserChatMessage,
  normalizeJid,
} from './filter.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomDelayMs(minMs, maxMs) {
  if (maxMs <= minMs) return minMs;
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

function logInfo(config, message) {
  const { dateKey, formattedTime } = getZonedParts(new Date(), config.timezone);
  console.log(`[${dateKey} ${formattedTime}] ${message}`);
}

function removeQrImageIfExists(qrPath) {
  try {
    if (fs.existsSync(qrPath)) {
      fs.unlinkSync(qrPath);
    }
  } catch {
    // abaikan jika file sedang dibuka
  }
}

function extractMessageText(msg) {
  const m = msg?.message;
  if (!m) return '';
  const unwrapped =
    m.ephemeralMessage?.message ||
    m.viewOnceMessage?.message ||
    m.viewOnceMessageV2?.message ||
    m.viewOnceMessageV2Extension?.message ||
    m.documentWithCaptionMessage?.message ||
    m;
  return (
    unwrapped?.conversation ||
    unwrapped?.extendedTextMessage?.text ||
    unwrapped?.imageMessage?.caption ||
    unwrapped?.videoMessage?.caption ||
    ''
  );
}

export function createMessageHandler({
  config,
  stateStore,
  ownIds,
  botSentMessageIds = new Map(),
  inProgressContacts = new Set(),
  rememberBotMessage,
  log = (message) => logInfo(config, message),
  nowFn = () => new Date(),
  sleepFn = sleep,
}) {
  const trackBotMessage =
    rememberBotMessage ||
    ((id) => {
      if (!id) return;
      botSentMessageIds.set(id, Date.now());
    });

  async function runSelfTestReply(sock, contact) {
    const delayMs = randomDelayMs(
      config.replyDelayMinMs,
      config.replyDelayMaxMs
    );
    await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
    await sleepFn(delayMs);

    const reply = getReplyForNow(config, nowFn());
    const sent = await sock.sendMessage(contact.replyJid, {
      text: `[TEST BOT | ${reply.mode}]\n${reply.text}`,
    });
    trackBotMessage(sent?.key?.id);
    await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
    log(`[SELF-TEST | ${reply.mode}] Balasan uji coba terkirim ke diri sendiri (jeda ${delayMs}ms)`);
  }

  return async function handleSingleMessage(sock, msg) {
    const rawJid = msg?.key?.remoteJid;
    if (!isPrivateChatJid(rawJid)) return;

    const contact = extractContactInfo(msg);
    if (!contact.contactKey) return;

    // Abaikan chat ke diri sendiri ("Message Yourself"), kecuali perintah !testbot
    if (isSelfChat(contact, ownIds)) {
      const msgId = msg.key.id;
      if (msgId && botSentMessageIds.has(msgId)) return;
      if (isStaleMessage(msg, config.maxMessageAgeSeconds, nowFn().getTime())) return;
      const text = extractMessageText(msg).trim().toLowerCase();
      if (text === '!testbot') {
        await runSelfTestReply(sock, contact);
      }
      return;
    }

    // 1) Jika pesan dikirim oleh akun sendiri (fromMe = true)
    if (msg.key.fromMe) {
      const msgId = msg.key.id;
      // Abaikan echo dari pesan yang dikirim oleh bot sendiri
      if (msgId && botSentMessageIds.has(msgId)) {
        return;
      }
      // Abaikan event protokol sistem yang bukan balasan manual admin
      if (!isUserChatMessage(msg)) return;

      const existing = stateStore.getRecord(contact.contactKey, nowFn());
      if (!existing || existing.status !== 'admin_paused') {
        stateStore.markAdminPaused(contact.contactKey, nowFn());
        log(
          `[AUTO-PAUSE] Admin membalas manual ke ${contact.phoneNumber || contact.contactKey} -> bot diam untuk nomor ini sampai jam 00:00.`
        );
      }
      return;
    }

    // 2) Pesan masuk dari pengirim lain
    if (!isUserChatMessage(msg)) return;
    if (isStaleMessage(msg, config.maxMessageAgeSeconds, nowFn().getTime())) return;

    // Cek daftar nomor pengecualian (jika diisi di .env)
    if (contact.phoneNumber && config.ignoreNumbers.has(contact.phoneNumber)) {
      return;
    }

    // Cek apakah sudah ditangani hari ini atau sedang dalam jeda mengetik
    if (
      inProgressContacts.has(contact.contactKey) ||
      stateStore.isHandledToday(contact.contactKey, nowFn())
    ) {
      return;
    }

    // Kunci sementara agar chat beruntun dalam 1 detik tidak memicu balasan ganda
    inProgressContacts.add(contact.contactKey);
    try {
      const delayMs = randomDelayMs(
        config.replyDelayMinMs,
        config.replyDelayMaxMs
      );

      // Tampilkan status "sedang mengetik..." agar terasa natural
      await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
      await sleepFn(delayMs);

      // Cek ulang: jangan kirim jika ternyata admin sudah keburu membalas selama jeda 2-3 detik!
      if (stateStore.isHandledToday(contact.contactKey, nowFn())) {
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
        return;
      }

      const reply = getReplyForNow(config, nowFn());
      const sent = await sock.sendMessage(contact.replyJid, {
        text: reply.text,
      });

      trackBotMessage(sent?.key?.id);
      stateStore.markBotReplied(contact.contactKey, reply.mode, nowFn());
      await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});

      log(
        `[AUTO-REPLY | ${reply.mode}] Terkirim ke ${contact.phoneNumber || contact.contactKey} (jeda ${delayMs}ms)`
      );
    } finally {
      inProgressContacts.delete(contact.contactKey);
    }
  };
}

export async function startBot(config, options = {}) {
  const { sendSelfTestOnConnect = false } = options;
  const stateStore = new DailyStateStore(config.stateFile, config.timezone);
  const botSentMessageIds = new Map();
  const inProgressContacts = new Set();
  const ownIds = new Set();

  let activeSocket = null;
  let isShuttingDown = false;
  let reconnectTimer = null;
  let didSendStartupSelfTest = false;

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
    ownIds,
    botSentMessageIds,
    inProgressContacts,
    rememberBotMessage,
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
          logInfo(
            config,
            `QR Code juga disimpan sebagai gambar di: ${config.qrImagePath}`
          );
        } catch (err) {
          logInfo(config, `Gagal menyimpan gambar qr.png: ${err.message}`);
        }
      }

      if (connection === 'open') {
        removeQrImageIfExists(config.qrImagePath);
        updateOwnIds(sock.user);
        const selfJid = sock.user?.id ? normalizeJid(sock.user.id) : '';
        const me = selfJid ? selfJid.split('@')[0] : 'terhubung';
        logInfo(config, `BOT AKTIF & TERHUBUNG ke WhatsApp (${me})!`);

        if (sendSelfTestOnConnect && !didSendStartupSelfTest && selfJid) {
          didSendStartupSelfTest = true;
          try {
            await sleep(2000);
            const reply = getReplyForNow(config, new Date());
            const testMsg =
              `✅ *TEST KONEKSI BOT BERHASIL*\n` +
              `Bot aktif di nomor *${me}*.\n` +
              `Mode saat ini: *${reply.mode}*\n\n` +
              `Contoh balasan otomatis yang akan terkirim ke pengirim baru:\n` +
              `"${reply.text}"\n\n` +
              `_(Tips: balas *!testbot* di chat ini kapan saja untuk mengetes respons bot tanpa perlu HP kedua.)_`;
            const sent = await sock.sendMessage(selfJid, { text: testMsg });
            rememberBotMessage(sent?.key?.id);
            logInfo(config, `[SELF-TEST] Pesan tes koneksi terkirim ke ${me} (chat diri sendiri).`);
          } catch (err) {
            logInfo(config, `[SELF-TEST] Gagal mengirim pesan tes koneksi: ${err?.message || err}`);
          }
        }
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const isLoggedOut = statusCode === DisconnectReason.loggedOut;
        const isRegistered = Boolean(state.creds?.registered);

        if (isShuttingDown) return;

        if (isLoggedOut) {
          removeQrImageIfExists(config.qrImagePath);
          logInfo(
            config,
            'Sesi WhatsApp terputus (logged out). Hapus folder "auth_info" lalu jalankan ulang "npm start" untuk scan QR baru.'
          );
          return;
        }

        // Jika belum pernah login (masih tahap scan QR) dan QR habis waktunya (kode 408)
        if (!isRegistered && statusCode === DisconnectReason.timedOut) {
          removeQrImageIfExists(config.qrImagePath);
          logInfo(
            config,
            'Waktu scan QR habis (belum di-scan). Jalankan ulang "npm start" saat kamu sudah siap scan QR.'
          );
          return;
        }

        logInfo(
          config,
          `Koneksi terputus (kode: ${statusCode ?? 'unknown'}). Menyambungkan ulang dalam 3 detik...`
        );
        if (reconnectTimer) clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(() => {
          connect().catch((err) => {
            logInfo(config, `Gagal menyambungkan ulang: ${err.message}`);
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
          logInfo(config, `Error memproses pesan: ${err.message}`);
        }
      }
    });
  }

  function shutdown() {
    if (isShuttingDown) return;
    isShuttingDown = true;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    removeQrImageIfExists(config.qrImagePath);
    logInfo(config, 'Menghentikan bot dengan aman...');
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
