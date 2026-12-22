import { getInteractiveResponse } from '@whiskeysockets/baileys';
import { getReplyForNow, getZonedParts } from './schedule.js';
import {
  buildInputCategoryPromptPayload,
  buildOptionReplyPayload,
  buildProductsMenuPayload,
  buildReturnHomeButtonPayload,
  buildRfqSubmittedPayload,
  buildWelcomeMenuPayload,
  extractDisplayName,
  isRfqFormSubmission,
  matchMenuSelection,
  sendWithFallback,
} from './menu.js';
import {
  fetchProductImageBuffer,
  formatProductPhotoCaption,
} from './catalog.js';
import { CONTACT_STATUS, MENU_OPTION_ID, MENU_STAGE } from './constants.js';
import { createNoopChatLogger } from './firebase-logger.js';
import {
  extractContactInfo,
  isPrivateChatJid,
  isSelfChat,
  isStaleMessage,
  isUserChatMessage,
} from './filter.js';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function randomDelayMs(minMs, maxMs) {
  if (maxMs <= minMs) return minMs;
  return Math.floor(Math.random() * (maxMs - minMs + 1)) + minMs;
}

export function logInfo(config, message) {
  const { dateKey, formattedTime } = getZonedParts(new Date(), config.timezone);
  console.log(`[${dateKey} ${formattedTime}] ${message}`);
}

export function extractMessageText(msg) {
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

function extractIncomingSummary(msg, plainText) {
  const interactiveRes = getInteractiveResponse(msg);
  if (interactiveRes) {
    const label = interactiveRes.text || interactiveRes.title || interactiveRes.id || '[Tombol]';
    return {
      messageType: 'button_click',
      text: label,
      meta: interactiveRes.id ? { buttonId: interactiveRes.id } : undefined,
    };
  }
  if (plainText) {
    return { messageType: 'text', text: plainText };
  }
  return { messageType: 'media', text: '[Media]' };
}

function extractPayloadBodyText(payloads) {
  return (
    payloads?.interactivePayload?.interactive?.body ||
    payloads?.fallbackTextPayload?.text ||
    ''
  );
}

/**
 * Membuat handler orkestrasi pesan masuk/keluar, timer menu tertunda, katalog foto, dan self-test.
 * @param {object} params
 * @param {object} params.config Konfigurasi bot dari loadConfig()
 * @param {object} params.stateStore Instance DailyStateStore
 * @param {object} [params.runtime] State runtime bersama (ownIds, Maps, getSocket, rememberBotMessage)
 * @param {object} [params.deps] Dependensi injectable untuk testing (log, nowFn, sleepFn, fetchImageFn, timer, chatLogger)
 */
export function createMessageHandler({
  config,
  stateStore,
  runtime = {},
  deps = {},
}) {
  const ownIds = runtime.ownIds || new Set();
  const botSentMessageIds = runtime.botSentMessageIds || new Map();
  const inProgressContacts = runtime.inProgressContacts || new Set();
  const pendingMenuTimers = runtime.pendingMenuTimers || new Map();
  const getSocket = runtime.getSocket;
  const accountId = runtime.accountId || 'default';
  const accountLabel = runtime.accountLabel || 'WA Utama';

  const log = deps.log || ((message) => logInfo(config, message));
  const nowFn = deps.nowFn || (() => new Date());
  const sleepFn = deps.sleepFn || sleep;
  const fetchImageFn = deps.fetchImageFn || fetchProductImageBuffer;
  const setTimeoutFn = deps.setTimeoutFn || setTimeout;
  const clearTimeoutFn = deps.clearTimeoutFn || clearTimeout;
  const chatLogger = deps.chatLogger || createNoopChatLogger();
  const onChatActivity = typeof deps.onChatActivity === 'function' ? deps.onChatActivity : null;

  let selfMenuStage = null;

  function recordChat(entry, replyJid = '') {
    const now = nowFn();
    const mergedMeta =
      accountId !== 'default' || entry.meta
        ? { accountId, accountLabel, ...(entry.meta || {}) }
        : undefined;
    Promise.resolve(
      chatLogger.logChat({
        ...entry,
        ...(mergedMeta ? { meta: mergedMeta } : {}),
        timestamp: now,
      })
    ).catch(() => {});

    if (onChatActivity) {
      Promise.resolve(
        onChatActivity({
          ...entry,
          replyJid: replyJid || entry.contactKey,
          timestampIso: now.toISOString(),
        })
      ).catch(() => {});
    }
  }

  const trackBotMessage =
    runtime.rememberBotMessage ||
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

  function isAdminPaused(contactKey) {
    return stateStore.getRecord(contactKey, nowFn())?.status === CONTACT_STATUS.ADMIN_PAUSED;
  }

  async function sendInteractiveMenu(ctx) {
    const payloads = buildWelcomeMenuPayload(config.menu, {
      inWorkHours: ctx.reply.inWorkHours,
      displayName: ctx.displayName,
      config,
    });
    const sent = await sendWithFallback(ctx.sock, ctx.contact.replyJid, payloads, {
      contextLabel: ctx.reply.mode,
      log,
    });
    return { sent, text: extractPayloadBodyText(payloads) };
  }

  function scheduleMenuFollowUp(fallbackSock, contact, displayName, delayMsOverride) {
    if (!config.menu) return;
    if (pendingMenuTimers.has(contact.contactKey)) return;

    const delayMs =
      typeof delayMsOverride === 'number'
        ? Math.max(0, delayMsOverride)
        : (config.menuDelayMs ?? 120_000);
    const timer = setTimeoutFn(async () => {
      pendingMenuTimers.delete(contact.contactKey);
      try {
        const current = stateStore.getRecord(contact.contactKey, nowFn());
        if (!current || current.status === CONTACT_STATUS.ADMIN_PAUSED || current.menuSent) {
          return;
        }

        const sock = (typeof getSocket === 'function' ? getSocket() : null) || fallbackSock;
        if (!sock) return;

        await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
        await sleepFn(Math.min(randomDelayMs(config.replyDelayMinMs, config.replyDelayMaxMs), 1500));

        // Cek ulang setelah jeda mengetik — batalkan jika admin baru saja membalas
        const latest = stateStore.getRecord(contact.contactKey, nowFn());
        if (!latest || latest.status === CONTACT_STATUS.ADMIN_PAUSED || latest.menuSent) {
          await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
          return;
        }

        const reply = getReplyForNow(config, nowFn());
        const { sent, text } = await sendInteractiveMenu({ sock, contact, displayName, reply });
        trackBotMessage(sent?.key?.id);
        stateStore.markMenuSent(contact.contactKey, nowFn(), MENU_STAGE.MAIN);
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});

        recordChat({
          contactKey: contact.contactKey,
          phoneNumber: contact.phoneNumber,
          displayName,
          direction: 'outgoing',
          senderRole: 'bot',
          messageType: 'interactive',
          eventType: 'auto_menu',
          text,
          waMessageId: sent?.key?.id || '',
          meta: { mode: reply.mode },
        });

        log(
          `[AUTO-MENU | ${reply.mode}] Admin belum membalas setelah ${config.menuDelaySeconds}d -> menu interaktif terkirim ke ${contact.phoneNumber || contact.contactKey}`
        );
      } catch (err) {
        log(
          `[AUTO-MENU] Gagal mengirim menu lanjutan ke ${contact.phoneNumber || contact.contactKey}: ${err?.message || err}`
        );
      }
    }, delayMs);

    pendingMenuTimers.set(contact.contactKey, timer);
  }

  function restorePendingMenuTimers(sock) {
    if (!config.menu) return 0;
    const now = nowFn();
    const pendingList = stateStore.getPendingMenuContacts(now);
    let restoredCount = 0;

    for (const item of pendingList) {
      if (pendingMenuTimers.has(item.contactKey)) continue;
      const dueMs = Date.parse(item.menuDueAt);
      const remainingMs = Number.isFinite(dueMs) ? Math.max(0, dueMs - now.getTime()) : 0;
      const contact = {
        contactKey: item.contactKey,
        replyJid: item.replyJid || item.contactKey,
        phoneNumber: item.phoneNumber || '',
      };

      scheduleMenuFollowUp(sock, contact, item.displayName || '', remainingMs);
      restoredCount++;
      log(
        `[AUTO-MENU RESTORE] Memulihkan timer menu untuk ${contact.phoneNumber || contact.contactKey} (sisa ${Math.ceil(remainingMs / 1000)}d)`
      );
    }

    return restoredCount;
  }

  async function sendCategoryProductsWithPhotos(
    sock,
    contact,
    category,
    { checkAdminPause = true, displayName = '', logToDb = true } = {}
  ) {
    const maxPhotos =
      config.maxPhotosPerCategory > 0
        ? config.maxPhotosPerCategory
        : category.products.length;

    const productsToPhoto = category.products.slice(0, maxPhotos);
    let sentPhotoCount = 0;

    for (let i = 0; i < productsToPhoto.length; i++) {
      if (checkAdminPause && isAdminPaused(contact.contactKey)) {
        return { sentPhotoCount, abortedByAdmin: true };
      }

      const product = productsToPhoto[i];
      if (!product.imageUrl) continue;

      try {
        const buffer = await fetchImageFn(product.imageUrl);
        if (!buffer) continue;

        if (checkAdminPause && isAdminPaused(contact.contactKey)) {
          return { sentPhotoCount, abortedByAdmin: true };
        }

        const caption = formatProductPhotoCaption(category, product, i, productsToPhoto.length);
        const imgSent = await sock.sendMessage(contact.replyJid, {
          image: buffer,
          caption,
        });
        trackBotMessage(imgSent?.key?.id);
        sentPhotoCount++;

        if (logToDb) {
          recordChat({
            contactKey: contact.contactKey,
            phoneNumber: contact.phoneNumber,
            displayName,
            direction: 'outgoing',
            senderRole: 'bot',
            messageType: 'image',
            eventType: 'product_photo',
            text: caption,
            waMessageId: imgSent?.key?.id || '',
            meta: {
              categoryNumber: category.number,
              categoryName: category.name,
              productTitle: product.title,
              imageUrl: product.imageUrl,
            },
          });
        }

        if (i < productsToPhoto.length - 1) {
          await sleepFn(600);
        }
      } catch (err) {
        log(`[FOTO PRODUK] Gagal kirim foto "${product.title}": ${err?.message || err}`);
      }
    }

    if (productsToPhoto.length > 0 && sentPhotoCount === 0) {
      if (checkAdminPause && isAdminPaused(contact.contactKey)) {
        return { sentPhotoCount, abortedByAdmin: true };
      }
      const fallbackText = `⚠️ Maaf, foto produk untuk kategori *${category.name}* sedang gagal dimuat. Kamu bisa melihat fotonya langsung di katalog web: ${config.catalog.baseUrl}/products`;
      const fallbackNote = await sock.sendMessage(contact.replyJid, {
        text: fallbackText,
      });
      trackBotMessage(fallbackNote?.key?.id);
      if (logToDb) {
        recordChat({
          contactKey: contact.contactKey,
          phoneNumber: contact.phoneNumber,
          displayName,
          direction: 'outgoing',
          senderRole: 'bot',
          messageType: 'text',
          eventType: 'product_photo_fallback',
          text: fallbackText,
          waMessageId: fallbackNote?.key?.id || '',
          meta: { categoryNumber: category.number, categoryName: category.name },
        });
      }
    }

    if (sentPhotoCount > 0 && config.menu) {
      if (checkAdminPause && isAdminPaused(contact.contactKey)) {
        return { sentPhotoCount, abortedByAdmin: true };
      }
      const homePayloads = buildReturnHomeButtonPayload(config.menu);
      const homeSent = await sendWithFallback(sock, contact.replyJid, homePayloads, {
        contextLabel: `after_photo_${category.id}`,
        log,
      });
      trackBotMessage(homeSent?.key?.id);
    }

    return { sentPhotoCount, abortedByAdmin: false };
  }

  async function sendMenuSelectionReply(ctx, match, { isSelf = false } = {}) {
    function logBotReply(eventType, text, sent, meta) {
      if (isSelf) return;
      recordChat({
        contactKey: ctx.contact.contactKey,
        phoneNumber: ctx.contact.phoneNumber,
        displayName: ctx.displayName,
        direction: 'outgoing',
        senderRole: 'bot',
        messageType: 'interactive',
        eventType,
        text,
        waMessageId: sent?.key?.id || '',
        meta,
      });
    }

    if (match.type === 'home') {
      const { sent, text } = await sendInteractiveMenu(ctx);
      trackBotMessage(sent?.key?.id);
      logBotReply('menu_reply', text, sent, { label: 'Menu Utama' });
      return { nextStage: MENU_STAGE.MAIN, label: 'Menu Utama' };
    }
    if (match.type === 'input_category') {
      const payloads = buildInputCategoryPromptPayload(config.menu, config.catalog);
      const sent = await sendWithFallback(ctx.sock, ctx.contact.replyJid, payloads, {
        contextLabel: 'input_category',
        log,
      });
      trackBotMessage(sent?.key?.id);
      logBotReply('menu_reply', extractPayloadBodyText(payloads), sent, {
        label: 'Input Kategori',
      });
      return { nextStage: MENU_STAGE.PRODUCTS, label: 'Input Kategori' };
    }
    if (match.type === 'rfq_submitted') {
      const payloads = buildRfqSubmittedPayload(config.menu, match.option);
      const sent = await sendWithFallback(ctx.sock, ctx.contact.replyJid, payloads, {
        contextLabel: 'rfq_submitted',
        log,
      });
      trackBotMessage(sent?.key?.id);
      logBotReply('rfq_confirmation', extractPayloadBodyText(payloads), sent, {
        label: 'Konfirmasi Form RFQ',
      });
      return { nextStage: MENU_STAGE.MAIN, label: 'Konfirmasi Form RFQ' };
    }
    if (match.type === 'category') {
      const { sentPhotoCount } = await sendCategoryProductsWithPhotos(
        ctx.sock,
        ctx.contact,
        match.category,
        { checkAdminPause: !isSelf, displayName: ctx.displayName, logToDb: !isSelf }
      );
      return {
        nextStage: MENU_STAGE.PRODUCTS,
        label: `Kategori ${match.category.number}: ${match.category.name} (${sentPhotoCount} foto)`,
      };
    }
    if (match.option.entersStage === MENU_STAGE.PRODUCTS && config.catalog) {
      const payloads = buildProductsMenuPayload(config.menu, match.option, config.catalog);
      const sent = await sendWithFallback(ctx.sock, ctx.contact.replyJid, payloads, {
        contextLabel: match.option.id,
        log,
      });
      trackBotMessage(sent?.key?.id);
      logBotReply('menu_reply', extractPayloadBodyText(payloads), sent, {
        optionId: match.option.id,
        label: match.option.text,
      });
      return {
        nextStage: MENU_STAGE.PRODUCTS,
        label: match.option.text,
      };
    }

    const payloads = buildOptionReplyPayload(config.menu, match.option, config);
    const sent = await sendWithFallback(ctx.sock, ctx.contact.replyJid, payloads, {
      contextLabel: match.option.id,
      log,
    });
    trackBotMessage(sent?.key?.id);
    logBotReply('menu_reply', extractPayloadBodyText(payloads), sent, {
      optionId: match.option.id,
      label: match.option.text,
    });

    if (payloads.needsSeparateHomeButton && config.menu) {
      await sleepFn(300);
      // Prioritas mutlak admin_paused: batalkan bubble tombol jika admin keburu membalas selama jeda 300ms
      if (!isSelf && isAdminPaused(ctx.contact.contactKey)) {
        return {
          nextStage: match.option.entersStage || MENU_STAGE.MAIN,
          label: match.option.text,
        };
      }
      const homePayloads = buildReturnHomeButtonPayload(config.menu);
      const homeSent = await sendWithFallback(ctx.sock, ctx.contact.replyJid, homePayloads, {
        contextLabel: `after_${match.option.id}`,
        log,
      });
      trackBotMessage(homeSent?.key?.id);
    }

    return {
      nextStage: match.option.entersStage || MENU_STAGE.MAIN,
      label: match.option.text,
    };
  }

  async function runSelfTestSequence(sock, contact, displayName, { initialDelayMs = 0, menuDelayMs = 5000 } = {}) {
    if (initialDelayMs > 0) {
      await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
      await sleepFn(initialDelayMs);
    }

    const reply = getReplyForNow(config, nowFn());
    const firstSent = await sock.sendMessage(contact.replyJid, {
      text: config.menu ? reply.text : `[TEST BOT | ${reply.mode}]\n${reply.text}`,
    });
    trackBotMessage(firstSent?.key?.id);
    await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
    log(`[SELF-TEST | ${reply.mode}] Pesan awal terkirim ke diri sendiri.`);

    if (config.menu) {
      // Pada uji coba mandiri, tampilkan menu lanjutan setelah jeda singkat lalu aktifkan selfMenuStage
      if (menuDelayMs > 0) await sleepFn(menuDelayMs);
      const { sent: menuSent } = await sendInteractiveMenu({ sock, contact, displayName, reply });
      trackBotMessage(menuSent?.key?.id);
      selfMenuStage = MENU_STAGE.MAIN;
      log(`[SELF-TEST | ${reply.mode}] Menu interaktif lanjutan terkirim ke diri sendiri.`);
    }
  }

  async function runSelfTestReply(sock, contact, msg) {
    const delayMs = randomDelayMs(config.replyDelayMinMs, config.replyDelayMaxMs);
    await runSelfTestSequence(sock, contact, extractDisplayName(msg), {
      initialDelayMs: delayMs,
      menuDelayMs: 5000,
    });
  }

  async function runStartupSelfTest(sock, selfJid, me) {
    try {
      await sleepFn(2000);
      const contact = { contactKey: selfJid, replyJid: selfJid, phoneNumber: me };
      await runSelfTestSequence(sock, contact, sock.user?.name || '', {
        initialDelayMs: 0,
        menuDelayMs: 3000,
      });
    } catch (err) {
      log(`[SELF-TEST] Gagal mengirim pesan tes koneksi: ${err?.message || err}`);
    }
  }

  async function handleSelfChatMessage(sock, contact, msg) {
    const msgId = msg.key.id;
    if (msgId && botSentMessageIds.has(msgId)) return;
    if (isStaleMessage(msg, config.maxMessageAgeSeconds, nowFn().getTime())) return;

    const text = extractMessageText(msg).trim();
    if (text.toLowerCase() === '!testbot') {
      await runSelfTestReply(sock, contact, msg);
      return;
    }

    if (!config.menu) return;

    // Di chat diri sendiri: klik tombol selalu diterima; ketikan angka (1-3 / 1-15 / 0) diterima saat mode uji coba aktif
    const activeSelfStage = selfMenuStage || MENU_STAGE.MAIN;
    const selfMatch = matchMenuSelection(
      config.menu,
      msg,
      selfMenuStage ? text : '',
      { stage: activeSelfStage, catalog: config.catalog }
    );
    if (selfMatch && (selfMatch.fromButton || Boolean(selfMenuStage))) {
      const reply = getReplyForNow(config, nowFn());
      const ctx = { sock, contact, displayName: extractDisplayName(msg), reply };
      const { nextStage, label } = await sendMenuSelectionReply(ctx, selfMatch, { isSelf: true });
      selfMenuStage = nextStage;
      log(`[SELF-TEST MENU] Respons "${label}" terkirim.`);
    }
  }

  function handleAdminOutgoingMessage(contact, msg) {
    const msgId = msg.key.id;
    // Abaikan echo dari pesan yang dikirim oleh bot sendiri
    if (msgId && botSentMessageIds.has(msgId)) return;
    // Abaikan event protokol sistem yang bukan balasan manual admin
    if (!isUserChatMessage(msg)) return;

    const adminText = extractMessageText(msg);
    recordChat(
      {
        contactKey: contact.contactKey,
        phoneNumber: contact.phoneNumber,
        displayName: '',
        direction: 'outgoing',
        senderRole: 'admin',
        messageType: adminText ? 'text' : 'media',
        eventType: 'admin_reply',
        text: adminText || '[Media]',
        waMessageId: msgId || '',
      },
      contact.replyJid
    );

    const existing = stateStore.getRecord(contact.contactKey, nowFn());
    const canceledTimer = cancelPendingMenuTimer(contact.contactKey);
    if (!existing || existing.status !== CONTACT_STATUS.ADMIN_PAUSED) {
      stateStore.markAdminPaused(contact.contactKey, nowFn());
      log(
        `[AUTO-PAUSE] Admin membalas manual ke ${contact.phoneNumber || contact.contactKey}${canceledTimer ? ' (timer menu dibatalkan)' : ''} -> bot diam untuk nomor ini sampai jam 00:00.`
      );
    }
  }

  async function handleSingleMessage(sock, msg) {
    const rawJid = msg?.key?.remoteJid;
    if (!isPrivateChatJid(rawJid)) return;

    const contact = extractContactInfo(msg);
    if (!contact.contactKey) return;

    // Abaikan chat ke diri sendiri ("Message Yourself"), kecuali perintah !testbot atau interaksi menu uji coba
    if (isSelfChat(contact, ownIds)) {
      await handleSelfChatMessage(sock, contact, msg);
      return;
    }

    // 1) Jika pesan dikirim oleh akun sendiri (fromMe = true)
    if (msg.key.fromMe) {
      handleAdminOutgoingMessage(contact, msg);
      return;
    }

    // 2) Pesan masuk dari pengirim lain
    if (!isUserChatMessage(msg)) return;
    if (isStaleMessage(msg, config.maxMessageAgeSeconds, nowFn().getTime())) return;

    // Cek daftar nomor pengecualian (jika diisi di .env)
    if (contact.phoneNumber && config.ignoreNumbers.has(contact.phoneNumber)) {
      return;
    }

    const plainText = extractMessageText(msg);
    const displayName = extractDisplayName(msg);
    const incoming = extractIncomingSummary(msg, plainText);
    // Catat seluruh pesan masuk pelanggan ke database (termasuk pesan lanjutan saat admin sudah membalas)
    recordChat(
      {
        contactKey: contact.contactKey,
        phoneNumber: contact.phoneNumber,
        displayName,
        direction: 'incoming',
        senderRole: 'customer',
        messageType: incoming.messageType,
        eventType: 'customer_message',
        text: incoming.text,
        waMessageId: msg.key.id || '',
        ...(incoming.meta ? { meta: incoming.meta } : {}),
      },
      contact.replyJid
    );

    if (inProgressContacts.has(contact.contactKey)) {
      return;
    }

    const existingRecord = stateStore.getRecord(contact.contactKey, nowFn());
    // Jika admin asli sudah membalas manual hari ini -> bot diam total sampai 00:00
    if (existingRecord?.status === CONTACT_STATUS.ADMIN_PAUSED) {
      return;
    }

    const currentStage = existingRecord?.menuStage || MENU_STAGE.MAIN;
    // Deteksi pengiriman form RFQ berlaku kapan saja (termasuk setelah reset 00:00 atau sebelum menu 2 menit terkirim)
    const directRfqOption =
      config.menu && isRfqFormSubmission(plainText)
        ? config.menu.options.find((opt) => opt.id === MENU_OPTION_ID.RFQ)
        : null;
    const directRfqMatch = directRfqOption
      ? { type: 'rfq_submitted', option: directRfqOption, fromButton: false }
      : null;

    // Untuk interaksi menu/tombol lainnya, hanya terima jika menu interaktif sudah dikirim ke kontak ini
    const menuMatch =
      directRfqMatch ||
      (config.menu && existingRecord?.menuSent
        ? matchMenuSelection(config.menu, msg, plainText, {
            stage: currentStage,
            catalog: config.catalog,
          })
        : null);

    // Jika sudah dibalas bot hari ini: hanya proses bila ada kecocokan menu/RFQ
    if (existingRecord && !menuMatch) {
      return;
    }

    // Kunci sementara agar chat beruntun dalam 1 detik tidak memicu balasan ganda
    inProgressContacts.add(contact.contactKey);
    try {
      const delayMs =
        existingRecord || menuMatch
          ? Math.min(randomDelayMs(config.replyDelayMinMs, config.replyDelayMaxMs), 1200)
          : randomDelayMs(config.replyDelayMinMs, config.replyDelayMaxMs);

      // Tampilkan status "sedang mengetik..." agar terasa natural
      await sock.sendPresenceUpdate('composing', contact.replyJid).catch(() => {});
      await sleepFn(delayMs);

      // Cek ulang: jangan kirim jika ternyata admin sudah keburu membalas selama jeda!
      const latestRecord = stateStore.getRecord(contact.contactKey, nowFn());
      if (latestRecord?.status === CONTACT_STATUS.ADMIN_PAUSED) {
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
        return;
      }
      if (!existingRecord && !menuMatch && latestRecord) {
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});
        return;
      }

      const reply = getReplyForNow(config, nowFn());
      const ctx = { sock, contact, displayName, reply };

      if (menuMatch) {
        if (menuMatch.type === 'rfq_submitted') {
          cancelPendingMenuTimer(contact.contactKey);
        }
        const { nextStage, label } = await sendMenuSelectionReply(ctx, menuMatch);
        if (!existingRecord) {
          stateStore.markBotReplied(contact.contactKey, reply.mode, nowFn(), {
            menuStage: nextStage,
            menuSent: true,
            menuDueAt: null,
            replyJid: contact.replyJid,
            displayName,
            phoneNumber: contact.phoneNumber,
          });
        } else {
          stateStore.markMenuSent(contact.contactKey, nowFn(), nextStage);
        }
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});

        log(
          `[MENU REPLY | ${label}] Terkirim ke ${contact.phoneNumber || contact.contactKey} (jeda ${delayMs}ms)`
        );
      } else {
        // Tahap 1: Kirim pesan sambutan awal dulu ("Halo! Terima kasih sudah menghubungi kami...")
        const sent = await sock.sendMessage(contact.replyJid, { text: reply.text });
        trackBotMessage(sent?.key?.id);
        const repliedAt = nowFn();
        const menuDueAt = config.menu
          ? new Date(repliedAt.getTime() + (config.menuDelayMs ?? 120_000)).toISOString()
          : null;
        stateStore.markBotReplied(contact.contactKey, reply.mode, repliedAt, {
          menuStage: MENU_STAGE.PENDING_MENU,
          menuSent: false,
          menuDueAt,
          replyJid: contact.replyJid,
          displayName,
          phoneNumber: contact.phoneNumber,
        });
        await sock.sendPresenceUpdate('paused', contact.replyJid).catch(() => {});

        recordChat({
          contactKey: contact.contactKey,
          phoneNumber: contact.phoneNumber,
          displayName,
          direction: 'outgoing',
          senderRole: 'bot',
          messageType: 'text',
          eventType: 'welcome_reply',
          text: reply.text,
          waMessageId: sent?.key?.id || '',
          meta: { mode: reply.mode },
        });

        log(
          `[AUTO-REPLY | ${reply.mode}] Pesan awal terkirim ke ${contact.phoneNumber || contact.contactKey} (jeda ${delayMs}ms)${config.menu ? ` -> menu dijadwalkan ${config.menuDelaySeconds} detik lagi jika admin belum balas` : ''}`
        );

        // Tahap 2: Jadwalkan menu interaktif otomatis jika admin belum membalas dalam X detik
        if (config.menu && !isAdminPaused(contact.contactKey)) {
          scheduleMenuFollowUp(sock, contact, displayName);
        }
      }
    } finally {
      inProgressContacts.delete(contact.contactKey);
    }
  }

  handleSingleMessage.restorePendingMenuTimers = restorePendingMenuTimers;
  handleSingleMessage.runStartupSelfTest = runStartupSelfTest;
  return handleSingleMessage;
}
