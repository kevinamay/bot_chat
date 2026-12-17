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
  buildOptionReplyPayload,
  buildWelcomeMenuPayload,
  extractDisplayName,
  matchMenuSelection,
} from './menu.js';
import {
  buildAfterCategoryPayload,
  fetchProductImageBuffer,
  formatCategorySummaryMessage,
  formatProductPhotoCaption,
} from './catalog.js';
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
  pendingMenuTimers = new Map(),
  rememberBotMessage,
  getSocket,
  log = (message) => logInfo(config, message),
  nowFn = () => new Date(),
  sleepFn = sleep,
  fetchImageFn = fetchProductImageBuffer,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
}) {
  let selfMenuStage = null;
  const trackBotMessage =
    rememberBotMessage ||
    ((id) => {
      if (!id) return;
      botSentMessageIds.set(id, Date.now());
    });

  function cancelPendingMenuTimer(contactKey) {
    const existingTimer = pendingMenuTimers.get(contactKey);
    if (existingTimer) {
      clearTimeoutFn(existingTimer);
      pendingMenuTimers.delete(contactKey);
      return true;
    }
    return false;
  }

  async function sendWithFallback(sock, jid, { interactivePayload, fallbackTextPayload }, contextLabel) {
    try {
      return await sock.sendMessage(jid, interactivePayload);
    } catch (err) {
      if (interactivePayload !== fallbackTextPayload) {
        log(`[MENU FALLBACK | ${contextLabel}] Gagal kirim tombol (${err?.message || err}), beralih ke teks bernomor.`);
        return await sock.sendMessage(jid, fallbackTextPayload);
      }
      throw err;
    }
  }

  async function sendInteractiveMenu(sock, contact, displayName, reply) {
    const payloads = buildWelcomeMenuPayload(config.menu, {
      inWorkHours: reply.inWorkHours,
      displayName,
    });
    return await sendWithFallback(sock, contact.replyJid, payloads, reply.mode);
  }

  function scheduleMenuFollowUp(fallbackSock, contact, displayName) {
    if (!config.menu) return;
    if (pendingMenuTimers.has(contact.contactKey)) return;

    const delayMs = config.menuDelayMs ?? 120_000;
    const timer = setTimeoutFn(async () => {
      pendingMenuTimers.delete(contact.contactKey);
      try {
        const current = stateStore.getRecord(contact.contactKey, nowFn());
        if (!current || current.status === 'admin_paused' || current.menuSent) {
          return;
        }

        const sock = (typeof getSocket === 'function' ? getSocket() : null) || fallbackSock;
        if (!sock) return;

        await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
        await sleepFn(Math.min(randomDelayMs(config.replyDelayMinMs, config.replyDelayMaxMs), 1500));

        // Cek ulang setelah jeda mengetik — batalkan jika admin baru saja membalas
        const latest = stateStore.getRecord(contact.contactKey, nowFn());
        if (!latest || latest.status === 'admin_paused' || latest.menuSent) {
          await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
          return;
        }

        const reply = getReplyForNow(config, nowFn());
        const sent = await sendInteractiveMenu(sock, contact, displayName, reply);
        trackBotMessage(sent?.key?.id);
        stateStore.markMenuSent(contact.contactKey, nowFn(), 'main');
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});

        log(
          `[AUTO-MENU | ${reply.mode}] Admin belum membalas setelah ${config.menuDelaySeconds}d -> menu interaktif terkirim ke ${contact.phoneNumber || contact.contactKey}`
        );
      } catch (err) {
        log(`[AUTO-MENU] Gagal mengirim menu lanjutan ke ${contact.phoneNumber || contact.contactKey}: ${err?.message || err}`);
      }
    }, delayMs);

    pendingMenuTimers.set(contact.contactKey, timer);
  }

  async function sendCategoryProductsWithPhotos(sock, contact, category, { checkAdminPause = true } = {}) {
    const maxPhotos =
      config.maxPhotosPerCategory > 0
        ? config.maxPhotosPerCategory
        : category.products.length;
    const summaryText = formatCategorySummaryMessage(config.catalog, category, maxPhotos);
    const summarySent = await sock.sendMessage(contact.replyJid, { text: summaryText });
    trackBotMessage(summarySent?.key?.id);

    const productsToPhoto = category.products.slice(0, maxPhotos);
    let sentPhotoCount = 0;

    for (let i = 0; i < productsToPhoto.length; i++) {
      if (checkAdminPause && stateStore.getRecord(contact.contactKey, nowFn())?.status === 'admin_paused') {
        return { sentPhotoCount, abortedByAdmin: true };
      }

      const product = productsToPhoto[i];
      if (!product.imageUrl) continue;

      try {
        const buffer = await fetchImageFn(product.imageUrl);
        if (!buffer) continue;

        if (checkAdminPause && stateStore.getRecord(contact.contactKey, nowFn())?.status === 'admin_paused') {
          return { sentPhotoCount, abortedByAdmin: true };
        }

        const caption = formatProductPhotoCaption(category, product, i, productsToPhoto.length);
        const imgSent = await sock.sendMessage(contact.replyJid, {
          image: buffer,
          caption,
        });
        trackBotMessage(imgSent?.key?.id);
        sentPhotoCount++;

        if (i < productsToPhoto.length - 1) {
          await sleepFn(600);
        }
      } catch (err) {
        log(`[FOTO PRODUK] Gagal kirim foto "${product.title}": ${err?.message || err}`);
      }
    }

    if (checkAdminPause && stateStore.getRecord(contact.contactKey, nowFn())?.status === 'admin_paused') {
      return { sentPhotoCount, abortedByAdmin: true };
    }

    const afterPayloads = buildAfterCategoryPayload(config.menu, config.catalog);
    const afterSent = await sendWithFallback(sock, contact.replyJid, afterPayloads, `after_${category.id}`);
    trackBotMessage(afterSent?.key?.id);
    return { sentPhotoCount, abortedByAdmin: false };
  }

  async function sendMenuSelectionReply(sock, contact, displayName, match, reply, { isSelf = false } = {}) {
    if (match.type === 'home') {
      const sent = await sendInteractiveMenu(sock, contact, displayName, reply);
      trackBotMessage(sent?.key?.id);
      return { nextStage: 'main', label: 'Menu Utama' };
    }
    if (match.type === 'category') {
      const { sentPhotoCount } = await sendCategoryProductsWithPhotos(sock, contact, match.category, {
        checkAdminPause: !isSelf,
      });
      return {
        nextStage: 'products',
        label: `Kategori ${match.category.number}: ${match.category.name} (${sentPhotoCount} foto)`,
      };
    }
    const payloads = buildOptionReplyPayload(config.menu, match.option);
    const sent = await sendWithFallback(sock, contact.replyJid, payloads, match.option.id);
    trackBotMessage(sent?.key?.id);
    return {
      nextStage: match.option.entersStage || 'main',
      label: match.option.text,
    };
  }

  async function runSelfTestReply(sock, contact, msg) {
    const delayMs = randomDelayMs(
      config.replyDelayMinMs,
      config.replyDelayMaxMs
    );
    await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
    await sleepFn(delayMs);

    const reply = getReplyForNow(config, nowFn());
    const displayName = extractDisplayName(msg);
    const firstSent = await sock.sendMessage(contact.replyJid, {
      text: config.menu ? reply.text : `[TEST BOT | ${reply.mode}]\n${reply.text}`,
    });
    trackBotMessage(firstSent?.key?.id);
    await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
    log(`[SELF-TEST | ${reply.mode}] Pesan awal terkirim ke diri sendiri (jeda ${delayMs}ms)`);

    if (config.menu) {
      // Pada uji coba mandiri (!testbot), tampilkan menu lanjutan setelah jeda singkat 5 detik
      await sleepFn(5000);
      const menuSent = await sendInteractiveMenu(sock, contact, displayName, reply);
      trackBotMessage(menuSent?.key?.id);
      selfMenuStage = 'main';
      log(`[SELF-TEST | ${reply.mode}] Menu interaktif lanjutan terkirim ke diri sendiri.`);
    }
  }

  return async function handleSingleMessage(sock, msg) {
    const rawJid = msg?.key?.remoteJid;
    if (!isPrivateChatJid(rawJid)) return;

    const contact = extractContactInfo(msg);
    if (!contact.contactKey) return;

    // Abaikan chat ke diri sendiri ("Message Yourself"), kecuali perintah !testbot atau interaksi menu uji coba
    if (isSelfChat(contact, ownIds)) {
      const msgId = msg.key.id;
      if (msgId && botSentMessageIds.has(msgId)) return;
      if (isStaleMessage(msg, config.maxMessageAgeSeconds, nowFn().getTime())) return;
      const text = extractMessageText(msg).trim();
      if (text.toLowerCase() === '!testbot') {
        await runSelfTestReply(sock, contact, msg);
        return;
      }
      if (config.menu) {
        // Di chat diri sendiri: tombol selalu diterima; ketikan angka 1-15/0 diterima jika sedang di mode uji coba menu
        const activeSelfStage = selfMenuStage || 'main';
        const selfMatch = matchMenuSelection(
          config.menu,
          msg,
          selfMenuStage ? text : '',
          { stage: activeSelfStage, catalog: config.catalog }
        );
        if (selfMatch && (selfMatch.fromButton || selfMenuStage === 'products' || selfMatch.type === 'home')) {
          const reply = getReplyForNow(config, nowFn());
          const { nextStage, label } = await sendMenuSelectionReply(
            sock,
            contact,
            extractDisplayName(msg),
            selfMatch,
            reply,
            { isSelf: true }
          );
          selfMenuStage = nextStage;
          log(`[SELF-TEST MENU] Respons "${label}" terkirim.`);
        }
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
      const canceledTimer = cancelPendingMenuTimer(contact.contactKey);
      if (!existing || existing.status !== 'admin_paused') {
        stateStore.markAdminPaused(contact.contactKey, nowFn());
        log(
          `[AUTO-PAUSE] Admin membalas manual ke ${contact.phoneNumber || contact.contactKey}${canceledTimer ? ' (timer menu dibatalkan)' : ''} -> bot diam untuk nomor ini sampai jam 00:00.`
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

    if (inProgressContacts.has(contact.contactKey)) {
      return;
    }

    const existingRecord = stateStore.getRecord(contact.contactKey, nowFn());
    // Jika admin asli sudah membalas manual hari ini -> bot diam total sampai 00:00
    if (existingRecord?.status === 'admin_paused') {
      return;
    }

    const currentStage = existingRecord?.menuStage || 'main';
    const plainText = extractMessageText(msg);
    // Hanya terima interaksi menu jika menu interaktif memang sudah dikirim ke kontak ini
    const menuMatch =
      config.menu && existingRecord?.menuSent
        ? matchMenuSelection(config.menu, msg, plainText, {
            stage: currentStage,
            catalog: config.catalog,
          })
        : null;

    // Jika sudah dibalas bot hari ini: hanya proses bila menu sudah tampil & pelanggan memilih opsi/kategori
    if (existingRecord && !menuMatch) {
      return;
    }

    // Kunci sementara agar chat beruntun dalam 1 detik tidak memicu balasan ganda
    inProgressContacts.add(contact.contactKey);
    try {
      const delayMs = existingRecord
        ? Math.min(randomDelayMs(config.replyDelayMinMs, config.replyDelayMaxMs), 1200)
        : randomDelayMs(config.replyDelayMinMs, config.replyDelayMaxMs);

      // Tampilkan status "sedang mengetik..." agar terasa natural
      await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
      await sleepFn(delayMs);

      // Cek ulang: jangan kirim jika ternyata admin sudah keburu membalas selama jeda!
      const latestRecord = stateStore.getRecord(contact.contactKey, nowFn());
      if (latestRecord?.status === 'admin_paused') {
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
        return;
      }
      if (!existingRecord && latestRecord) {
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
        return;
      }

      const reply = getReplyForNow(config, nowFn());
      const displayName = extractDisplayName(msg);

      if (existingRecord && menuMatch) {
        const { nextStage, label } = await sendMenuSelectionReply(
          sock,
          contact,
          displayName,
          menuMatch,
          reply
        );
        stateStore.setMenuStage(contact.contactKey, nextStage, nowFn());
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});

        log(
          `[MENU REPLY | ${label}] Terkirim ke ${contact.phoneNumber || contact.contactKey} (jeda ${delayMs}ms)`
        );
      } else {
        // Tahap 1: Kirim pesan sambutan awal dulu ("Halo! Terima kasih sudah menghubungi kami...")
        const sent = await sock.sendMessage(contact.replyJid, { text: reply.text });
        trackBotMessage(sent?.key?.id);
        stateStore.markBotReplied(contact.contactKey, reply.mode, nowFn(), {
          menuStage: 'pending_menu',
          menuSent: false,
        });
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});

        log(
          `[AUTO-REPLY | ${reply.mode}] Pesan awal terkirim ke ${contact.phoneNumber || contact.contactKey} (jeda ${delayMs}ms)${config.menu ? ` -> menu dijadwalkan ${config.menuDelaySeconds} detik lagi jika admin belum balas` : ''}`
        );

        // Tahap 2: Jadwalkan menu interaktif otomatis jika admin belum membalas dalam X detik
        if (config.menu) {
          scheduleMenuFollowUp(sock, contact, displayName);
        }
      }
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
  const pendingMenuTimers = new Map();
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
    pendingMenuTimers,
    rememberBotMessage,
    getSocket: () => activeSocket,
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
            let sent;
            if (config.menu) {
              const { interactivePayload, fallbackTextPayload } = buildWelcomeMenuPayload(
                config.menu,
                { inWorkHours: reply.inWorkHours, displayName: sock.user?.name || '' }
              );
              try {
                sent = await sock.sendMessage(selfJid, interactivePayload);
              } catch (interactiveErr) {
                logInfo(
                  config,
                  `[SELF-TEST] Tombol interaktif gagal (${interactiveErr?.message || interactiveErr}), mengirim teks fallback...`
                );
                sent = await sock.sendMessage(selfJid, fallbackTextPayload);
              }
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
            logInfo(config, `[SELF-TEST] Pesan menu uji coba terkirim ke ${me} (chat diri sendiri).`);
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
    for (const timer of pendingMenuTimers.values()) {
      clearTimeout(timer);
    }
    pendingMenuTimers.clear();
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
