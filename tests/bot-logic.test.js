import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import ExcelJS from 'exceljs';
import { loadConfig, serializeBotSettings, updateBotSettings } from '../src/config.js';
import { formatWorkSchedule, getReplyForNow, isWithinWorkHours } from '../src/schedule.js';
import { buildOptionReplyPayload, buildWelcomeMenuPayload } from '../src/menu.js';
import { DailyStateStore } from '../src/state.js';
import { createMessageHandler } from '../src/message-handler.js';
import {
  createFirebaseChatLogger,
  createFirestoreChatLoggerFromDb,
} from '../src/firebase-logger.js';
import { createAdminStore } from '../src/admin-auth.js';
import { createInboxStore, makeThreadId } from '../src/inbox-store.js';
import { createWaAccountManager } from '../src/wa-manager.js';
import { createApiServer, formatLogsAsCsv, formatLogsAsXlsxBuffer } from '../src/api-server.js';
import { CONTACT_STATUS, MENU_OPTION_ID, MENU_STAGE } from '../src/constants.js';
import {
  extractContactInfo,
  isPrivateChatJid,
  isSelfChat,
  isStaleMessage,
  isUserChatMessage,
} from '../src/filter.js';

const baseConfig = loadConfig({
  TIMEZONE: 'Asia/Jakarta',
  WORK_DAYS: '1,2,3,4,5,6',
  WORK_START: '08:00',
  WORK_END: '16:30',
  WORK_HOURS_MESSAGE: 'Pesan jam kerja',
  AFTER_HOURS_MESSAGE: 'Pesan luar jam kerja',
  MENU_ENABLED: 'false',
});

test('jadwal jam kerja: Senin-Sabtu 08:00-16:30 WIB, Minggu libur', () => {
  // 2026-12-14 adalah hari Senin
  assert.equal(isWithinWorkHours(baseConfig, new Date('2026-12-14T07:59:00+07:00')), false);
  assert.equal(isWithinWorkHours(baseConfig, new Date('2026-12-14T08:00:00+07:00')), true);
  assert.equal(isWithinWorkHours(baseConfig, new Date('2026-12-14T16:29:00+07:00')), true);
  assert.equal(isWithinWorkHours(baseConfig, new Date('2026-12-14T16:30:00+07:00')), false);

  // 2026-12-19 adalah hari Sabtu
  assert.equal(isWithinWorkHours(baseConfig, new Date('2026-12-19T16:29:00+07:00')), true);
  assert.equal(isWithinWorkHours(baseConfig, new Date('2026-12-19T16:30:00+07:00')), false);

  // 2026-12-20 adalah hari Minggu (dianggap di luar jam kerja)
  assert.equal(isWithinWorkHours(baseConfig, new Date('2026-12-20T10:00:00+07:00')), false);

  const workReply = getReplyForNow(baseConfig, new Date('2026-12-14T09:00:00+07:00'));
  assert.equal(workReply.mode, 'JAM_KERJA');
  assert.equal(workReply.text, 'Pesan jam kerja');

  const afterReply = getReplyForNow(baseConfig, new Date('2026-12-20T10:00:00+07:00'));
  assert.equal(afterReply.mode, 'LUAR_JAM_KERJA');
  assert.equal(afterReply.text, 'Pesan luar jam kerja');
});

test('DailyStateStore: persist saat restart & otomatis reset jam 00:00 WIB', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-bot-test-'));
  const statePath = path.join(tmpDir, 'daily-state.json');

  try {
    const day1 = new Date('2026-12-14T14:00:00+07:00');
    const day1Late = new Date('2026-12-14T23:59:59+07:00');
    const day2Midnight = new Date('2026-12-15T00:00:01+07:00');

    const store1 = new DailyStateStore(statePath, 'Asia/Jakarta');
    assert.equal(store1.isHandledToday('628111@s.whatsapp.net', day1), false);

    store1.markBotReplied('628111@s.whatsapp.net', 'JAM_KERJA', day1);
    store1.markAdminPaused('628222@s.whatsapp.net', day1);

    // Simulasi restart bot di hari yang sama -> status harus tetap tersimpan
    const store2 = new DailyStateStore(statePath, 'Asia/Jakarta');
    assert.equal(store2.isHandledToday('628111@s.whatsapp.net', day1Late), true);
    assert.equal(store2.isHandledToday('628222@s.whatsapp.net', day1Late), true);
    assert.equal(store2.getRecord('628222@s.whatsapp.net', day1Late)?.status, 'admin_paused');

    // Ganti hari 00:00 WIB -> otomatis reset
    assert.equal(store2.isHandledToday('628111@s.whatsapp.net', day2Midnight), false);
    assert.equal(store2.isHandledToday('628222@s.whatsapp.net', day2Midnight), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('filter JID: hanya chat pribadi, abaikan grup/status/channel', () => {
  assert.equal(isPrivateChatJid('6281234567890@s.whatsapp.net'), true);
  assert.equal(isPrivateChatJid('123456789@lid'), true);
  assert.equal(isPrivateChatJid('120363012345@g.us'), false);
  assert.equal(isPrivateChatJid('status@broadcast'), false);
  assert.equal(isPrivateChatJid('120363012345@newsletter'), false);
  assert.equal(isPrivateChatJid(''), false);
});

test('filter pesan: terima chat asli, abaikan reaksi/protocol/self-chat/stale', () => {
  assert.equal(isUserChatMessage({ message: { conversation: 'Halo' } }), true);
  assert.equal(
    isUserChatMessage({ message: { ephemeralMessage: { message: { conversation: 'Halo' } } } }),
    true
  );
  assert.equal(isUserChatMessage({ message: { reactionMessage: { text: '👍' } } }), false);
  assert.equal(isUserChatMessage({ message: { protocolMessage: { type: 0 } } }), false);
  assert.equal(isUserChatMessage({ messageStubType: 2, message: { conversation: 'x' } }), false);

  const info = extractContactInfo({
    key: { remoteJid: '6281234567890:12@s.whatsapp.net' },
  });
  assert.equal(info.contactKey, '6281234567890@s.whatsapp.net');
  assert.equal(info.phoneNumber, '6281234567890');
  assert.equal(isSelfChat(info, new Set(['6281234567890'])), true);
  assert.equal(isSelfChat(info, new Set(['6289999999999'])), false);

  const nowMs = Date.UTC(2026, 11, 14, 8, 0, 0);
  const freshTs = Math.floor((nowMs - 30_000) / 1000);
  const oldTs = Math.floor((nowMs - 600_000) / 1000);
  assert.equal(isStaleMessage({ messageTimestamp: freshTs }, 300, nowMs), false);
  assert.equal(isStaleMessage({ messageTimestamp: oldTs }, 300, nowMs), true);
});

test('end-to-end handler: auto-reply 1x/hari, auto-pause admin, dan self-test !testbot', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-e2e-test-'));
  const statePath = path.join(tmpDir, 'daily-state.json');

  try {
    const fixedNow = new Date('2026-12-14T15:30:00+07:00');
    const fixedTs = Math.floor(fixedNow.getTime() / 1000);
    const stateStore = new DailyStateStore(statePath, 'Asia/Jakarta');
    const ownIds = new Set(['6281111111111@s.whatsapp.net', '6281111111111']);
    const sentMessages = [];
    const presences = [];

    const mockSock = {
      async sendPresenceUpdate(type, jid) {
        presences.push({ type, jid });
      },
      async sendMessage(jid, content) {
        const id = `BOT-${sentMessages.length + 1}`;
        sentMessages.push({ id, jid, text: content.text });
        return { key: { id } };
      },
    };

    const handler = createMessageHandler({
      config: { ...baseConfig, replyDelayMinMs: 0, replyDelayMaxMs: 0 },
      stateStore,
      runtime: { ownIds },
      deps: {
        log: () => { },
        nowFn: () => fixedNow,
        sleepFn: async () => { },
      },
    });

    // 1) Pelanggan A chat ke admin -> bot balas 1x
    await handler(mockSock, {
      key: { id: 'M1', remoteJid: '6281234567890@s.whatsapp.net', fromMe: false },
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo admin' },
    });
    assert.equal(sentMessages.length, 1);
    assert.equal(sentMessages[0].jid, '6281234567890@s.whatsapp.net');
    assert.equal(sentMessages[0].text, 'Pesan jam kerja');
    assert.equal(presences[0].type, 'composing');
    assert.equal(presences[1].type, 'paused');

    // 2) Pelanggan A chat kedua kali hari ini -> bot diam
    await handler(mockSock, {
      key: { id: 'M2', remoteJid: '6281234567890@s.whatsapp.net', fromMe: false },
      messageTimestamp: fixedTs,
      message: { conversation: 'P' },
    });
    assert.equal(sentMessages.length, 1);

    // 3) Admin membalas manual ke Pelanggan B -> auto-pause, lalu Pelanggan B chat -> bot diam
    await handler(mockSock, {
      key: { id: 'M3', remoteJid: '6289876543210@s.whatsapp.net', fromMe: true },
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo, ada yang bisa dibantu?' },
    });
    await handler(mockSock, {
      key: { id: 'M4', remoteJid: '6289876543210@s.whatsapp.net', fromMe: false },
      messageTimestamp: fixedTs,
      message: { conversation: 'Saya mau tanya harga' },
    });
    assert.equal(sentMessages.length, 1);
    assert.equal(
      stateStore.getRecord('6289876543210@s.whatsapp.net', fixedNow)?.status,
      'admin_paused'
    );

    // 4) Admin kirim !testbot ke diri sendiri (Message Yourself) -> bot balas pesan uji coba
    await handler(mockSock, {
      key: { id: 'M5', remoteJid: '6281111111111@s.whatsapp.net', fromMe: true },
      messageTimestamp: fixedTs,
      message: { conversation: '!testbot' },
    });
    assert.equal(sentMessages.length, 2);
    assert.equal(sentMessages[1].jid, '6281111111111@s.whatsapp.net');
    assert.match(sentMessages[1].text, /TEST BOT \| JAM_KERJA/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

function createMenuTestHarness(envOverrides = {}, extraDeps = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-menu-test-'));
  const statePath = path.join(tmpDir, 'daily-state.json');
  const fixedNow = new Date('2026-12-17T09:00:00+07:00');
  const fixedTs = Math.floor(fixedNow.getTime() / 1000);
  const stateStore = new DailyStateStore(statePath, 'Asia/Jakarta');

  const menuConfig = loadConfig({
    TIMEZONE: 'Asia/Jakarta',
    WORK_DAYS: '1,2,3,4,5,6',
    WORK_START: '08:00',
    WORK_END: '16:30',
    WORK_HOURS_MESSAGE:
      'Halo! Terima kasih sudah menghubungi kami.\\nMohon tunggu sesaat lagi, admin akan membalas secepatnya 🙏',
    MENU_ENABLED: 'true',
    MENU_DELAY_SECONDS: '120',
    REPLY_DELAY_MIN_MS: '0',
    REPLY_DELAY_MAX_MS: '0',
    ...envOverrides,
  });

  const ownIds = new Set(['6281111111111@s.whatsapp.net', '6281111111111']);
  const sentPayloads = [];
  const scheduled = [];

  const mockSock = {
    async sendPresenceUpdate() { },
    async sendMessage(jid, content) {
      const id = `BOT-${sentPayloads.length + 1}`;
      sentPayloads.push({ id, jid, content });
      return { key: { id } };
    },
  };

  const handler = createMessageHandler({
    config: menuConfig,
    stateStore,
    runtime: { ownIds },
    deps: {
      log: () => { },
      nowFn: () => fixedNow,
      sleepFn: async () => { },
      fetchImageFn: async () => Buffer.from('fake-jpeg-bytes'),
      setTimeoutFn: (fn, ms) => {
        const entry = { fn, ms, cleared: false };
        scheduled.push(entry);
        return entry;
      },
      clearTimeoutFn: (entry) => {
        if (entry) entry.cleared = true;
      },
      ...extraDeps,
    },
  });

  return {
    fixedNow,
    fixedTs,
    stateStore,
    menuConfig,
    sentPayloads,
    scheduled,
    mockSock,
    handler,
    cleanup: () => fs.rmSync(tmpDir, { recursive: true, force: true }),
  };
}

test('interactive menu tertunda: pesan sambutan awal dulu -> menu otomatis jika admin belum balas -> katalog + foto -> auto-pause', async () => {
  const {
    fixedNow,
    fixedTs,
    stateStore,
    menuConfig,
    sentPayloads,
    scheduled,
    mockSock,
    handler,
    cleanup,
  } = createMenuTestHarness();

  try {
    assert.ok(menuConfig.menu, 'menu.json harus berhasil dimuat');

    // 1) Pelanggan "Sarah" chat pertama kali -> keluar pesan sambutan singkat dulu (BELUM menu!)
    await handler(mockSock, {
      key: { id: 'U1', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo kak' },
    });
    assert.equal(sentPayloads.length, 1);
    assert.match(sentPayloads[0].content.text, /Halo! Terima kasih sudah menghubungi kami/);
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].ms, 120_000);

    // 2) Sebelum timer habis, pelanggan chat lagi -> tidak kirim sambutan dobel & tidak memicu menu dulu
    await handler(mockSock, {
      key: { id: 'U2', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: { conversation: '1' },
    });
    assert.equal(sentPayloads.length, 1);

    // 3) Timer 120 detik jatuh tempo dan admin belum membalas -> menu interaktif otomatis keluar!
    await scheduled[0].fn();
    assert.equal(sentPayloads.length, 2);
    assert.match(sentPayloads[1].content.interactive.body, /Hai kak Sarah 👋/);
    assert.match(sentPayloads[1].content.interactive.body, /Asia Plastik/);
    assert.deepEqual(
      sentPayloads[1].content.interactive.nativeFlow.buttons.map((b) => b.text),
      ['Informasi Produk', 'Lokasi & Jam Buka', 'Minta Penawaran (RFQ)']
    );

    // 4) Pelanggan klik tombol "Informasi Produk" -> kirim 1 bubble ringkas dengan 2 tombol: Input Kategori + Menu Utama
    await handler(mockSock, {
      key: { id: 'U3', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: {
        interactiveResponseMessage: {
          body: { text: 'Informasi Produk' },
          nativeFlowResponseMessage: {
            name: 'quick_reply',
            paramsJson: JSON.stringify({ id: 'menu_produk' }),
          },
        },
      },
    });
    assert.equal(sentPayloads.length, 3);
    assert.match(sentPayloads[2].content.interactive.body, /Informasi Produk — CV\. ASIA PLASTIK/);
    assert.deepEqual(
      sentPayloads[2].content.interactive.nativeFlow.buttons.map((b) => ({ id: b.id, text: b.text })),
      [
        { id: 'menu_input_kategori', text: 'Input Kategori' },
        { id: 'menu_home', text: 'Menu Utama' },
      ]
    );
    assert.equal(
      stateStore.getRecord('6282222222222@s.whatsapp.net', fixedNow)?.menuStage,
      MENU_STAGE.PRODUCTS
    );

    // 4a) Klik tombol "Input Kategori" -> bot kirim prompt input + tombol "Menu Utama"
    await handler(mockSock, {
      key: { id: 'U3b', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: {
        interactiveResponseMessage: {
          body: { text: 'Input Kategori' },
          nativeFlowResponseMessage: {
            name: 'quick_reply',
            paramsJson: JSON.stringify({ id: 'menu_input_kategori' }),
          },
        },
      },
    });
    assert.equal(sentPayloads.length, 4);
    assert.match(sentPayloads[3].content.interactive.body, /INPUT KATEGORI PRODUK/i);
    assert.deepEqual(
      sentPayloads[3].content.interactive.nativeFlow.buttons,
      [{ type: 'quick_reply', id: 'menu_home', text: 'Menu Utama' }]
    );

    // 4b) Substring parsial ("lipat") & alias ekstra ("harga", "cabang") tidak memicu menu/kategori
    for (const ignoredText of ['lipat', 'harga', 'cabang', 'layanan']) {
      await handler(mockSock, {
        key: { id: `IGN-${ignoredText}`, remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
        pushName: 'Sarah',
        messageTimestamp: fixedTs,
        message: { conversation: ignoredText },
      });
    }
    assert.equal(sentPayloads.length, 4);

    // 5) Pelanggan ketik angka "3" (Box Lipat) -> langsung kirim 2 foto produk + bubble tombol "Menu Utama" (tanpa teks daftar di atas foto)
    await handler(mockSock, {
      key: { id: 'U4', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: { conversation: '3' },
    });
    // 4 sebelumnya + 2 foto produk + 1 tombol Menu Utama = 7
    assert.equal(sentPayloads.length, 7);
    assert.ok(Buffer.isBuffer(sentPayloads[4].content.image));
    assert.match(sentPayloads[4].content.caption, /BOX LIPAT/i);
    assert.ok(Buffer.isBuffer(sentPayloads[5].content.image));
    assert.deepEqual(
      sentPayloads[6].content.interactive.nativeFlow.buttons,
      [{ type: 'quick_reply', id: 'menu_home', text: 'Menu Utama' }]
    );

    // 6) Pelanggan ketik "0" -> kembali ke Menu Utama, lalu "2" -> Lokasi & Maps, lalu "3" -> Minta Penawaran (RFQ)
    await handler(mockSock, {
      key: { id: 'U5', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: { conversation: '0' },
    });
    assert.equal(sentPayloads.length, 8);

    await handler(mockSock, {
      key: { id: 'U6', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: { conversation: '2' },
    });
    assert.equal(sentPayloads.length, 9);
    assert.match(sentPayloads[8].content.interactive.body, /Rungkut Industri III\/27A/);
    assert.match(sentPayloads[8].content.interactive.body, /maps\.app\.goo\.gl\/TUfEKgp7Mpuw8ntN8/);
    assert.match(sentPayloads[8].content.interactive.body, /maps\.app\.goo\.gl\/Fmfe9x2CxzNP7FJTA/);
    assert.deepEqual(
      sentPayloads[8].content.interactive.nativeFlow.buttons,
      [{ type: 'quick_reply', id: 'menu_home', text: 'Menu Utama' }]
    );

    await handler(mockSock, {
      key: { id: 'U6b', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: { conversation: '3' },
    });
    // 9 sebelumnya + 1 bubble RFQ (cta_copy) + 1 bubble tombol Menu Utama = 11
    assert.equal(sentPayloads.length, 11);
    assert.match(sentPayloads[9].content.interactive.body, /Nama & Nama Perusahaan:/);
    assert.match(sentPayloads[9].content.interactive.body, /Estimasi Jumlah Pesanan \(Qty\):/);
    const copyBtn = sentPayloads[9].content.interactive.nativeFlow.buttons[0];
    assert.equal(copyBtn.type, 'cta_copy');
    assert.equal(copyBtn.text, 'Salin Form RFQ');
    assert.match(copyBtn.code, /- Nama & Nama Perusahaan:/);
    assert.deepEqual(
      sentPayloads[10].content.interactive.nativeFlow.buttons,
      [{ type: 'quick_reply', id: 'menu_home', text: 'Menu Utama' }]
    );

    // 6c) Pelanggan mengisi dan mengirim form RFQ -> bot membalas konfirmasi terima kasih + tombol Menu Utama
    await handler(mockSock, {
      key: { id: 'U6c', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: {
        conversation:
          '• Nama & Nama Perusahaan: Sarah / PT Maju\n' +
          '• Email: sarah@maju.co.id\n' +
          '• Alamat Lengkap: Surabaya\n' +
          '• Produk / Jenis Kemasan: Pallet Industri\n' +
          '• Ukuran / Kapasitas & Warna: Biru\n' +
          '• Estimasi Jumlah Pesanan (Qty): 50 pcs\n' +
          '• Kebutuhan Tambahan: Polos',
      },
    });
    assert.equal(sentPayloads.length, 12);
    assert.match(sentPayloads[11].content.interactive.body, /Terima kasih.*RFQ.*sudah kami terima/i);
    assert.deepEqual(
      sentPayloads[11].content.interactive.nativeFlow.buttons,
      [{ type: 'quick_reply', id: 'menu_home', text: 'Menu Utama' }]
    );

    // 7) Admin asli membalas manual -> auto-pause, pelanggan ketik "1" pun bot diam total
    await handler(mockSock, {
      key: { id: 'A1', remoteJid: '6282222222222@s.whatsapp.net', fromMe: true },
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo kak Sarah, dengan admin di sini' },
    });
    assert.equal(
      stateStore.getRecord('6282222222222@s.whatsapp.net', fixedNow)?.status,
      CONTACT_STATUS.ADMIN_PAUSED
    );
    await handler(mockSock, {
      key: { id: 'U7', remoteJid: '6282222222222@s.whatsapp.net', fromMe: false },
      pushName: 'Sarah',
      messageTimestamp: fixedTs,
      message: { conversation: '1' },
    });
    assert.equal(sentPayloads.length, 12);
  } finally {
    cleanup();
  }
});

test('timer menu batal otomatis jika admin keburu membalas sebelum jeda habis', async () => {
  const { fixedTs, sentPayloads, scheduled, mockSock, handler, cleanup } =
    createMenuTestHarness();

  try {
    // 1) Pelanggan chat -> pesan awal terkirim & timer menu terjadwal
    await handler(mockSock, {
      key: { id: 'C1', remoteJid: '6283333333333@s.whatsapp.net', fromMe: false },
      pushName: 'Budi',
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo admin' },
    });
    assert.equal(sentPayloads.length, 1);
    assert.equal(scheduled.length, 1);
    assert.equal(scheduled[0].cleared, false);

    // 2) Admin langsung membalas sebelum 120 detik habis -> timer dibatalkan!
    await handler(mockSock, {
      key: { id: 'ADM1', remoteJid: '6283333333333@s.whatsapp.net', fromMe: true },
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo pak Budi, ada yang bisa dibantu?' },
    });
    assert.equal(scheduled[0].cleared, true);

    // 3) Kalaupun callback timer tetap dipanggil -> menu tetap TIDAK dikirim
    await scheduled[0].fn();
    assert.equal(sentPayloads.length, 1);
  } finally {
    cleanup();
  }
});

test('ketahanan restart: timer menu tertunda dipulihkan dari daily-state.json sesuai sisa waktu', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-restart-menu-test-'));
  const statePath = path.join(tmpDir, 'daily-state.json');

  try {
    const startTime = new Date('2026-12-17T09:00:00+07:00');
    const startTs = Math.floor(startTime.getTime() / 1000);
    const restartTime = new Date('2026-12-17T09:00:50+07:00'); // 50 detik kemudian -> sisa 70 detik
    const overdueTime = new Date('2026-12-17T09:05:00+07:00'); // lewat jadwal -> sisa 0 ms

    const menuConfig = loadConfig({
      TIMEZONE: 'Asia/Jakarta',
      WORK_DAYS: '1,2,3,4,5,6',
      WORK_START: '08:00',
      WORK_END: '17:00',
      MENU_ENABLED: 'true',
      MENU_DELAY_SECONDS: '120',
      REPLY_DELAY_MIN_MS: '0',
      REPLY_DELAY_MAX_MS: '0',
    });

    const ownIds = new Set(['6281111111111@s.whatsapp.net', '6281111111111']);
    const sentBeforeRestart = [];
    const mockSock1 = {
      async sendPresenceUpdate() { },
      async sendMessage(jid, content) {
        const id = `B1-${sentBeforeRestart.length + 1}`;
        sentBeforeRestart.push({ id, jid, content });
        return { key: { id } };
      },
    };

    // --- Instance Bot #1 (sebelum restart) ---
    const store1 = new DailyStateStore(statePath, 'Asia/Jakarta');
    const handler1 = createMessageHandler({
      config: menuConfig,
      stateStore: store1,
      runtime: { ownIds },
      deps: {
        log: () => { },
        nowFn: () => startTime,
        sleepFn: async () => { },
        setTimeoutFn: (fn, ms) => ({ fn, ms }),
        clearTimeoutFn: () => { },
      },
    });

    // Pelanggan Dina & Eka chat di 09:00:00; admin keburu balas Eka sebelum bot restart
    await handler1(mockSock1, {
      key: { id: 'D1', remoteJid: '6284444444444@s.whatsapp.net', fromMe: false },
      pushName: 'Dina',
      messageTimestamp: startTs,
      message: { conversation: 'Halo kak' },
    });
    await handler1(mockSock1, {
      key: { id: 'E1', remoteJid: '6285555555555@s.whatsapp.net', fromMe: false },
      pushName: 'Eka',
      messageTimestamp: startTs,
      message: { conversation: 'Halo' },
    });
    await handler1(mockSock1, {
      key: { id: 'EA1', remoteJid: '6285555555555@s.whatsapp.net', fromMe: true },
      messageTimestamp: startTs,
      message: { conversation: 'Halo Eka, ada yang bisa dibantu?' },
    });
    assert.equal(sentBeforeRestart.length, 2);

    // --- Simulasi Restart Bot #2 pada 09:00:50 (memori kosong, baca ulang daily-state.json) ---
    const store2 = new DailyStateStore(statePath, 'Asia/Jakarta');
    const sentAfterRestart = [];
    const restoredTimers = [];
    const mockSock2 = {
      async sendPresenceUpdate() { },
      async sendMessage(jid, content) {
        const id = `B2-${sentAfterRestart.length + 1}`;
        sentAfterRestart.push({ id, jid, content });
        return { key: { id } };
      },
    };

    const handler2 = createMessageHandler({
      config: menuConfig,
      stateStore: store2,
      runtime: { ownIds },
      deps: {
        log: () => { },
        nowFn: () => restartTime,
        sleepFn: async () => { },
        setTimeoutFn: (fn, ms) => {
          const entry = { fn, ms };
          restoredTimers.push(entry);
          return entry;
        },
        clearTimeoutFn: () => { },
      },
    });

    // Hanya Dina yang dipulihkan (Eka sudah admin_paused), dengan sisa tepat 70 detik (70_000 ms)
    const count1 = handler2.restorePendingMenuTimers(mockSock2);
    assert.equal(count1, 1);
    assert.equal(restoredTimers.length, 1);
    assert.equal(restoredTimers[0].ms, 70_000);

    // Panggilan ulang (misal saat reconnect) harus idempotent -> tidak gandakan timer
    const count2 = handler2.restorePendingMenuTimers(mockSock2);
    assert.equal(count2, 0);
    assert.equal(restoredTimers.length, 1);

    // Simulasi jika restart terjadi LEWAT jadwal (09:05:00) -> sisa waktu jadi 0 ms (langsung kirim)
    const store3 = new DailyStateStore(statePath, 'Asia/Jakarta');
    const overdueTimers = [];
    const handler3 = createMessageHandler({
      config: menuConfig,
      stateStore: store3,
      runtime: { ownIds },
      deps: {
        log: () => { },
        nowFn: () => overdueTime,
        sleepFn: async () => { },
        setTimeoutFn: (fn, ms) => {
          const entry = { fn, ms };
          overdueTimers.push(entry);
          return entry;
        },
        clearTimeoutFn: () => { },
      },
    });
    assert.equal(handler3.restorePendingMenuTimers(mockSock2), 1);
    assert.equal(overdueTimers[0].ms, 0);

    // Jalankan callback timer yang dipulihkan -> menu interaktif terkirim ke Dina & state jadi menuSent: true
    await restoredTimers[0].fn();
    assert.equal(sentAfterRestart.length, 1);
    assert.equal(sentAfterRestart[0].jid, '6284444444444@s.whatsapp.net');
    assert.match(sentAfterRestart[0].content.interactive.body, /Hai kak Dina 👋/);

    const finalRecord = store2.getRecord('6284444444444@s.whatsapp.net', restartTime);
    assert.equal(finalRecord?.menuSent, true);
    assert.equal(finalRecord?.menuDueAt, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('default MAX_PHOTOS_PER_CATEGORY=0 mengirim semua foto pada kategori besar (>6 produk)', async () => {
  const { fixedTs, menuConfig, sentPayloads, scheduled, mockSock, handler, cleanup } =
    createMenuTestHarness();

  try {
    assert.equal(menuConfig.maxPhotosPerCategory, 0);

    // Tahap 1 -> Tahap 2 (menu) -> Informasi Produk -> Kategori 7 (Botol Minyak Goreng, 7 produk)
    await handler(mockSock, {
      key: { id: 'K1', remoteJid: '6286666666666@s.whatsapp.net', fromMe: false },
      pushName: 'Rina',
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo' },
    });
    await scheduled[0].fn();
    await handler(mockSock, {
      key: { id: 'K2', remoteJid: '6286666666666@s.whatsapp.net', fromMe: false },
      pushName: 'Rina',
      messageTimestamp: fixedTs,
      message: { conversation: '1' },
    });

    const beforeCategoryCount = sentPayloads.length;
    await handler(mockSock, {
      key: { id: 'K3', remoteJid: '6286666666666@s.whatsapp.net', fromMe: false },
      pushName: 'Rina',
      messageTimestamp: fixedTs,
      message: { conversation: '7' },
    });

    const categoryPayloads = sentPayloads.slice(beforeCategoryCount);
    const photoPayloads = categoryPayloads.filter((p) => Buffer.isBuffer(p.content.image));
    assert.equal(photoPayloads.length, 7);
    assert.ok(Buffer.isBuffer(categoryPayloads[0].content.image));
  } finally {
    cleanup();
  }
});

test('edge-case: sinkronisasi nama kategori, race condition admin_paused, --self-test 2 tahap, dan fallback foto gagal', async () => {
  const { fixedNow, fixedTs, stateStore, menuConfig, sentPayloads, scheduled, mockSock, handler, cleanup } =
    createMenuTestHarness();

  try {
    // 1) Semua 15 nama kategori dari catalog.json muncul persis di menu.json
    const produkOption = menuConfig.menu.options.find((o) => o.id === 'menu_produk');
    for (const cat of menuConfig.catalog.categories) {
      assert.ok(
        produkOption.reply.includes(cat.name),
        `Nama kategori "${cat.name}" harus sinkron antara menu.json dan catalog.json`
      );
    }

    // 2) --self-test menjalankan Tahap 1 -> Tahap 2, mengaktifkan selfMenuStage, dan ketikan "1" bekerja
    await handler.runStartupSelfTest(mockSock, '6281111111111@s.whatsapp.net', '6281111111111');
    assert.equal(sentPayloads.length, 2);
    assert.match(sentPayloads[0].content.text, /Halo! Terima kasih sudah menghubungi kami/);
    assert.match(sentPayloads[1].content.interactive.body, /Asia Plastik/);

    await handler(mockSock, {
      key: { id: 'SELF-1', remoteJid: '6281111111111@s.whatsapp.net', fromMe: true },
      messageTimestamp: fixedTs,
      message: { conversation: '1' },
    });
    assert.equal(sentPayloads.length, 3);
    assert.match(sentPayloads[2].content.interactive.body, /Informasi Produk — CV\. ASIA PLASTIK/);

    // 3) Race condition: admin membalas saat sendMessage Tahap 1 sedang in-flight -> admin_paused tidak tertimpa & timer batal
    const raceCustomer = '6287777777777@s.whatsapp.net';
    const raceSock = {
      async sendPresenceUpdate() { },
      async sendMessage(jid, content) {
        // Simulasi admin membalas persis saat bot sedang mengirim pesan awal
        if (jid === raceCustomer) {
          await handler(raceSock, {
            key: { id: 'ADM-INFLIGHT', remoteJid: raceCustomer, fromMe: true },
            messageTimestamp: fixedTs,
            message: { conversation: 'Halo, admin sudah masuk' },
          });
        }
        return { key: { id: `RACE-${sentPayloads.length + 1}` } };
      },
    };
    const scheduledBeforeRace = scheduled.length;
    await handler(raceSock, {
      key: { id: 'RC-1', remoteJid: raceCustomer, fromMe: false },
      pushName: 'Tono',
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo' },
    });
    assert.equal(
      stateStore.getRecord(raceCustomer, fixedNow)?.status,
      CONTACT_STATUS.ADMIN_PAUSED
    );
    assert.equal(scheduled.length, scheduledBeforeRace);

    // 4) Jika semua foto produk gagal diunduh -> kirim pesan fallback gagal muat foto
    const failDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-fail-photo-'));
    try {
      const failStore = new DailyStateStore(path.join(failDir, 'state.json'), 'Asia/Jakarta');
      const failSent = [];
      const failSock = {
        async sendPresenceUpdate() { },
        async sendMessage(jid, content) {
          failSent.push({ jid, content });
          return { key: { id: `F-${failSent.length}` } };
        },
      };
      const failTimers = [];
      const failHandler = createMessageHandler({
        config: menuConfig,
        stateStore: failStore,
        runtime: { ownIds: new Set(['6281111111111@s.whatsapp.net']) },
        deps: {
          log: () => { },
          nowFn: () => fixedNow,
          sleepFn: async () => { },
          fetchImageFn: async () => {
            throw new Error('network error');
          },
          setTimeoutFn: (fn) => {
            failTimers.push(fn);
            return fn;
          },
          clearTimeoutFn: () => { },
        },
      });

      await failHandler(failSock, {
        key: { id: 'FP1', remoteJid: '6288888888888@s.whatsapp.net', fromMe: false },
        messageTimestamp: fixedTs,
        message: { conversation: 'Halo' },
      });
      await failTimers[0]();
      await failHandler(failSock, {
        key: { id: 'FP2', remoteJid: '6288888888888@s.whatsapp.net', fromMe: false },
        messageTimestamp: fixedTs,
        message: { conversation: '1' },
      });
      await failHandler(failSock, {
        key: { id: 'FP3', remoteJid: '6288888888888@s.whatsapp.net', fromMe: false },
        messageTimestamp: fixedTs,
        message: { conversation: 'Kosmetik' },
      });
      assert.match(failSent[failSent.length - 1].content.text, /foto produk.*gagal dimuat/i);
    } finally {
      fs.rmSync(failDir, { recursive: true, force: true });
    }
  } finally {
    cleanup();
  }
});

test('Firebase chat logger: catat seluruh chat masuk, balasan bot, balasan admin, dan aman saat nonaktif/file hilang', async () => {
  // 1) Verifikasi degradasi aman saat FIREBASE_ENABLED=false atau file service account tidak ditemukan
  const disabledLogger = createFirebaseChatLogger(
    loadConfig({ FIREBASE_ENABLED: 'false' }),
    { log: () => { } }
  );
  assert.equal(disabledLogger.enabled, false);

  const missingKeyLogs = [];
  const missingKeyLogger = createFirebaseChatLogger(
    loadConfig({
      FIREBASE_ENABLED: 'true',
      FIREBASE_SERVICE_ACCOUNT_PATH: './tidak-ada-service-account.json',
    }),
    { log: (msg) => missingKeyLogs.push(msg) }
  );
  assert.equal(missingKeyLogger.enabled, false);
  assert.ok(missingKeyLogs.some((m) => /belum ditemukan/i.test(m)));

  // 2) Verifikasi pencatatan lengkap end-to-end dengan mock chatLogger (tanpa menyentuh jaringan)
  const loggedChats = [];
  const mockChatLogger = {
    enabled: true,
    async logChat(entry) {
      loggedChats.push(entry);
    },
  };

  const { fixedTs, scheduled, mockSock, handler, cleanup } = createMenuTestHarness(
    {},
    { chatLogger: mockChatLogger }
  );

  try {
    const customerJid = '6281299998888@s.whatsapp.net';

    // Pelanggan menyapa -> log incoming + bot welcome_reply
    await handler(mockSock, {
      key: { id: 'DB-1', remoteJid: customerJid, fromMe: false },
      pushName: 'Nadia',
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo Asia Plastik' },
    });

    // Timer jatuh tempo -> log bot auto_menu
    await scheduled[0].fn();

    // Pelanggan klik tombol "Minta Penawaran (RFQ)" -> log incoming button_click + bot menu_reply
    await handler(mockSock, {
      key: { id: 'DB-2', remoteJid: customerJid, fromMe: false },
      pushName: 'Nadia',
      messageTimestamp: fixedTs,
      message: {
        interactiveResponseMessage: {
          body: { text: 'Minta Penawaran (RFQ)' },
          nativeFlowResponseMessage: {
            name: 'quick_reply',
            paramsJson: JSON.stringify({ id: 'menu_rfq' }),
          },
        },
      },
    });

    // Pelanggan kirim form RFQ -> log incoming + bot rfq_confirmation
    await handler(mockSock, {
      key: { id: 'DB-3', remoteJid: customerJid, fromMe: false },
      pushName: 'Nadia',
      messageTimestamp: fixedTs,
      message: {
        conversation:
          '- Nama & Nama Perusahaan: Nadia / PT Sejahtera\n- Email: nadia@sejahtera.co.id',
      },
    });

    // Admin membalas manual -> log outgoing admin_reply
    await handler(mockSock, {
      key: { id: 'DB-ADM-1', remoteJid: customerJid, fromMe: true },
      messageTimestamp: fixedTs,
      message: { conversation: 'Halo bu Nadia, penawaran sedang kami siapkan ya' },
    });

    // Pelanggan balas lagi saat status admin_paused -> tetap tercatat di database meski bot diam!
    await handler(mockSock, {
      key: { id: 'DB-4', remoteJid: customerJid, fromMe: false },
      pushName: 'Nadia',
      messageTimestamp: fixedTs,
      message: { conversation: 'Baik terima kasih admin' },
    });

    // Self-test !testbot tidak boleh mengotori log chat pelanggan
    await handler(mockSock, {
      key: { id: 'DB-SELF', remoteJid: '6281111111111@s.whatsapp.net', fromMe: true },
      messageTimestamp: fixedTs,
      message: { conversation: '!testbot' },
    });

    assert.deepEqual(
      loggedChats.map((c) => `${c.direction}:${c.senderRole}:${c.eventType}`),
      [
        'incoming:customer:customer_message',
        'outgoing:bot:welcome_reply',
        'outgoing:bot:auto_menu',
        'incoming:customer:customer_message',
        'outgoing:bot:menu_reply',
        'incoming:customer:customer_message',
        'outgoing:bot:rfq_confirmation',
        'outgoing:admin:admin_reply',
        'incoming:customer:customer_message',
      ]
    );
    assert.equal(loggedChats[0].phoneNumber, '6281299998888');
    assert.equal(loggedChats[0].displayName, 'Nadia');
    assert.equal(loggedChats[0].text, 'Halo Asia Plastik');
    assert.equal(loggedChats[3].messageType, 'button_click');
    assert.equal(loggedChats[3].text, 'Minta Penawaran (RFQ)');
    assert.equal(loggedChats[7].senderRole, 'admin');
    assert.equal(loggedChats[7].text, 'Halo bu Nadia, penawaran sedang kami siapkan ya');
    assert.equal(loggedChats[8].text, 'Baik terima kasih admin');
  } finally {
    cleanup();
  }
});

function createInMemoryFirestoreDb() {
  const collections = new Map();
  function getCol(name) {
    if (!collections.has(name)) collections.set(name, new Map());
    return collections.get(name);
  }
  function makeDocRef(colName, id) {
    return {
      colName,
      id,
      async get() {
        const col = getCol(colName);
        if (!col.has(id)) return { exists: false, id, data: () => undefined };
        const value = structuredClone(col.get(id));
        return { exists: true, id, data: () => value };
      },
      async set(fields, options = {}) {
        const col = getCol(colName);
        const prev = options.merge && col.has(id) ? col.get(id) : {};
        col.set(id, structuredClone({ ...prev, ...fields }));
      },
      async delete() {
        getCol(colName).delete(id);
      },
    };
  }
  return {
    collection(colName) {
      return {
        doc(id) {
          return makeDocRef(colName, id);
        },
        async get() {
          const col = getCol(colName);
          return {
            docs: [...col.entries()].map(([id, val]) => ({
              id,
              data: () => structuredClone(val),
            })),
          };
        },
      };
    },
    async runTransaction(fn) {
      const tx = {
        get: (ref) => ref.get(),
        set: (ref, fields, options) => {
          const col = getCol(ref.colName);
          const prev = options?.merge && col.has(ref.id) ? col.get(ref.id) : {};
          col.set(ref.id, structuredClone({ ...prev, ...fields }));
        },
      };
      return await fn(tx);
    },
  };
}

test('Admin Dashboard API & Multi-Admin Auth: login, role guard, CRUD admin, kontak reset, switch WA, settings, dan export CSV', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-api-test-'));
  const statePath = path.join(tmpDir, 'daily-state.json');
  const envFile = path.join(tmpDir, '.env');
  fs.writeFileSync(envFile, 'WORK_START=08:00\nWORK_END=16:30\nMENU_DELAY_SECONDS=120\n', 'utf8');

  const cfg = {
    ...loadConfig({
      API_CORS_ORIGIN: 'http://localhost:5173',
      WORK_START: '08:00',
      WORK_END: '16:30',
      MENU_DELAY_SECONDS: '120',
    }),
    envFilePath: envFile,
  };

  const stateStore = new DailyStateStore(statePath, 'Asia/Jakarta');
  const fixedNow = new Date('2026-12-22T10:00:00+07:00');
  stateStore.markBotReplied('6281111111111@s.whatsapp.net', 'JAM_KERJA', fixedNow, {
    displayName: 'Budi',
    phoneNumber: '6281111111111',
  });
  stateStore.markAdminPaused('6281111111111@s.whatsapp.net', fixedNow);

  const memDb = createInMemoryFirestoreDb();
  const adminStore = createAdminStore({
    db: memDb,
    bootstrapUsername: 'superadmin',
    bootstrapPassword: 'PasswordKuat123!',
    log: () => { },
  });
  await adminStore.ensureBootstrapAdmin();

  let switchedCount = 0;
  const botController = {
    getStatus: () => ({
      state: switchedCount > 0 ? 'qr' : 'connected',
      connectedPhone: switchedCount > 0 ? '' : '6281000000000',
      qrDataUrl: switchedCount > 0 ? 'data:image/png;base64,FAKEQR' : '',
      workMode: 'JAM_KERJA',
      inWorkHours: true,
      firebaseEnabled: true,
      firebaseCollection: 'wa_chat_logs',
      settings: serializeBotSettings(cfg),
    }),
    listAccounts: () => [
      {
        id: 'default',
        label: 'WA Utama',
        isDefault: true,
        state: switchedCount > 0 ? 'qr' : 'connected',
        connectedPhone: switchedCount > 0 ? '' : '6281000000000',
        qrDataUrl: switchedCount > 0 ? 'data:image/png;base64,FAKEQR' : '',
      },
    ],
    async switchAccount() {
      switchedCount++;
    },
    async reconnect() { },
    listContacts: () => stateStore.listContacts(fixedNow),
    resetContact: (key) => stateStore.resetContact(key, fixedNow),
    getSettings: () => serializeBotSettings(cfg),
    updateSettings: (patch) => updateBotSettings(cfg, patch, { persistToEnv: true }),
  };

  const sampleLogs = [
    {
      id: 'L1',
      createdAtIso: '2026-12-22T03:00:00.000Z',
      dateKey: '2026-12-22',
      phoneNumber: '6281111111111',
      displayName: 'Budi',
      direction: 'incoming',
      senderRole: 'customer',
      messageType: 'text',
      eventType: 'customer_message',
      text: 'Halo, mau tanya "Pallet Industri"',
      waMessageId: 'W1',
    },
  ];
  const mockChatLogger = {
    enabled: true,
    collectionName: 'wa_chat_logs',
    async queryChatLogs() {
      return {
        logs: sampleLogs,
        stats: { total: 1, customer: 1, bot: 0, admin: 0, rfq: 0, uniqueContacts: 1 },
      };
    },
  };

  const server = createApiServer({
    config: cfg,
    adminStore,
    sessionSecret: 'test-session-secret-0123456789abcdef',
    botController,
    chatLogger: mockChatLogger,
    log: () => { },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1) Akses tanpa token ditolak 401
    const unauthRes = await fetch(`${baseUrl}/api/bot/status`);
    assert.equal(unauthRes.status, 401);

    // 2) Login Super Admin berhasil
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'superadmin', password: 'PasswordKuat123!' }),
    });
    assert.equal(loginRes.status, 200);
    const { token: superToken, user: superUser } = await loginRes.json();
    assert.equal(superUser.role, 'super_admin');

    // 3) Super Admin membuat akun Admin biasa ("cs_sinta")
    const createRes = await fetch(`${baseUrl}/api/admins`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superToken}`,
      },
      body: JSON.stringify({
        username: 'cs_sinta',
        name: 'Sinta CS',
        password: 'SintaPassword1!',
        role: 'admin',
      }),
    });
    assert.equal(createRes.status, 201);
    const { admin: createdAdmin } = await createRes.json();
    assert.equal(createdAdmin.username, 'cs_sinta');

    // 4) Admin biasa bisa login & lihat status/kontak, tapi DILARANG (403) mengelola akun admin lain
    const adminLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'cs_sinta', password: 'SintaPassword1!' }),
    });
    assert.equal(adminLoginRes.status, 200);
    const { token: adminToken } = await adminLoginRes.json();

    const forbiddenRes = await fetch(`${baseUrl}/api/admins`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(forbiddenRes.status, 403);

    // 5) Reset kontak admin_paused -> kontak dihapus agar bot bisa membalas lagi
    const contactsRes = await fetch(`${baseUrl}/api/contacts`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const contactsJson = await contactsRes.json();
    assert.equal(contactsJson.contacts.length, 1);
    assert.equal(contactsJson.contacts[0].status, CONTACT_STATUS.ADMIN_PAUSED);

    const resetRes = await fetch(`${baseUrl}/api/contacts/reset`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ contactKey: '6281111111111@s.whatsapp.net' }),
    });
    assert.equal(resetRes.status, 200);
    assert.equal((await resetRes.json()).contacts.length, 0);

    // 6) Ganti nomor WA khusus Super Admin (Admin biasa ditolak 403) -> memicu switchAccount & mengembalikan QR baru
    const switchForbidden = await fetch(`${baseUrl}/api/wa-accounts/default/switch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(switchForbidden.status, 403);

    const switchRes = await fetch(`${baseUrl}/api/wa-accounts/default/switch`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(switchRes.status, 200);
    const switchJson = await switchRes.json();
    assert.equal(switchJson.accounts[0].state, 'qr');
    assert.match(switchJson.accounts[0].qrDataUrl, /^data:image\/png;base64,/);

    // Endpoint scope-creep & legacy duplikat sudah dihapus (404)
    const removedPauseRes = await fetch(`${baseUrl}/api/contacts/pause`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ contactKey: '6281111111111@s.whatsapp.net' }),
    });
    assert.equal(removedPauseRes.status, 404);
    const removedLegacySwitch = await fetch(`${baseUrl}/api/bot/switch-account`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(removedLegacySwitch.status, 404);

    // 7) Super Admin update settings -> tersimpan ke .env dan langsung aktif
    const settingsRes = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${superToken}`,
      },
      body: JSON.stringify({ workEnd: '17:00', menuDelaySeconds: 90 }),
    });
    assert.equal(settingsRes.status, 200);
    assert.equal((await settingsRes.json()).settings.menuDelaySeconds, 90);
    assert.match(fs.readFileSync(envFile, 'utf8'), /WORK_END=17:00/);
    assert.match(fs.readFileSync(envFile, 'utf8'), /MENU_DELAY_SECONDS=90/);

    // 8) Export CSV wajib pakai header Authorization: Bearer (query ?token= ditolak 401), menyertakan UTF-8 BOM & escape kutip
    const queryTokenRejected = await fetch(
      `${baseUrl}/api/logs/export.csv?token=${encodeURIComponent(adminToken)}`
    );
    assert.equal(queryTokenRejected.status, 401);

    const csvRes = await fetch(`${baseUrl}/api/logs/export.csv`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(csvRes.status, 200);
    const csvBuf = Buffer.from(await csvRes.arrayBuffer());
    assert.deepEqual([...csvBuf.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    const csvText = csvBuf.subarray(3).toString('utf8');
    assert.ok(csvText.startsWith('createdAtIso,'));
    assert.match(csvText, /""Pallet Industri""/);
    assert.ok(formatLogsAsCsv(sampleLogs).startsWith('\uFEFFcreatedAtIso,'));

    // 9) Super Admin menghapus akun admin biasa, tetapi tidak boleh menghapus dirinya sendiri
    const selfDelRes = await fetch(`${baseUrl}/api/admins/${superUser.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(selfDelRes.status, 400);

    const delRes = await fetch(`${baseUrl}/api/admins/${createdAdmin.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${superToken}` },
    });
    assert.equal(delRes.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Shared Live Inbox & Multi-WA: kunci otomatis saat Admin B balas -> Admin A diblokir 409 -> transfer -> Super Admin takeover', async () => {
  const cfg = loadConfig({ API_CORS_ORIGIN: 'http://localhost:5173' });
  const memDb = createInMemoryFirestoreDb();
  const adminStore = createAdminStore({
    db: memDb,
    bootstrapUsername: 'superadmin',
    bootstrapPassword: 'SuperPassword1!',
    log: () => { },
  });
  await adminStore.ensureBootstrapAdmin();
  const adminA = await adminStore.createAdmin({
    username: 'admin_a',
    name: 'Admin A',
    password: 'PasswordA1!',
    role: 'admin',
  });
  const adminB = await adminStore.createAdmin({
    username: 'admin_b',
    name: 'Admin B',
    password: 'PasswordB1!',
    role: 'admin',
  });

  const inboxStore = createInboxStore({
    db: memDb,
    log: () => { },
  });

  // Simulasi chat masuk dari pelanggan ke nomor WA kedua ("wa_sales2")
  const customerJid = '6281333334444@s.whatsapp.net';
  await inboxStore.recordMessage({
    accountId: 'wa_sales2',
    accountLabel: 'WA Sales 2',
    contactKey: customerJid,
    replyJid: customerJid,
    phoneNumber: '6281333334444',
    displayName: 'Pak Hendra',
    direction: 'incoming',
    senderRole: 'customer',
    eventType: 'customer_message',
    text: 'Halo, mau pesan jerigen 20L',
    waMessageId: 'CUST-1',
  });
  const threadId = makeThreadId('wa_sales2', customerJid);

  const mockAccounts = [
    { id: 'default', label: 'WA Utama', isDefault: true, state: 'connected', connectedPhone: '6281000000001' },
    { id: 'wa_sales2', label: 'WA Sales 2', isDefault: false, state: 'connected', connectedPhone: '6281000000002' },
  ];
  const sentReplies = [];
  const botController = {
    getStatus: () => ({ ...mockAccounts[0], accounts: mockAccounts }),
    listAccounts: () => mockAccounts,
    async addAccount(label) {
      const created = { id: 'wa_cabang', label, isDefault: false, state: 'qr', connectedPhone: '' };
      mockAccounts.push(created);
      return created;
    },
    async switchAccount() { },
    async reconnect() { },
    async removeAccount(id) {
      const idx = mockAccounts.findIndex((a) => a.id === id);
      if (idx >= 0) mockAccounts.splice(idx, 1);
    },
    listContacts: () => [],
    resetContact: () => false,
    pauseContact: () => { },
    getSettings: () => serializeBotSettings(cfg),
    updateSettings: (p) => p,
    async sendDashboardAdminReply(accountId, payload) {
      sentReplies.push({ accountId, ...payload });
      await inboxStore.recordMessage({
        accountId,
        accountLabel: 'WA Sales 2',
        contactKey: payload.contactKey,
        replyJid: payload.replyJid,
        phoneNumber: payload.phoneNumber,
        displayName: payload.displayName,
        direction: 'outgoing',
        senderRole: 'admin',
        eventType: 'admin_reply',
        text: payload.text,
        waMessageId: `ADM-SEND-${sentReplies.length}`,
        adminName: payload.actingUser.name,
        adminUsername: payload.actingUser.username,
      });
      return { waMessageId: `ADM-SEND-${sentReplies.length}` };
    },
  };

  const server = createApiServer({
    config: cfg,
    adminStore,
    sessionSecret: 'test-inbox-secret-0123456789abcdef',
    botController,
    chatLogger: { enabled: false, async queryChatLogs() { return { logs: [], stats: {} }; } },
    inboxStore,
    log: () => { },
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  async function loginAs(username, password) {
    const res = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
    return (await res.json()).token;
  }

  try {
    const tokenSuper = await loginAs('superadmin', 'SuperPassword1!');
    const tokenA = await loginAs('admin_a', 'PasswordA1!');
    const tokenB = await loginAs('admin_b', 'PasswordB1!');

    // 1) Admin B membalas chat yang masih terbuka -> otomatis terkunci untuk Admin B!
    const replyB = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ text: 'Halo Pak Hendra, dengan Admin B di sini.' }),
    });
    assert.equal(replyB.status, 200);
    const replyBJson = await replyB.json();
    assert.equal(replyBJson.thread.assignedTo.adminId, adminB.id);
    assert.equal(sentReplies.length, 1);
    assert.equal(sentReplies[0].accountId, 'wa_sales2');

    // 2) Admin A mencoba membalas chat yang sudah dikunci Admin B -> DITOLAK 409 Conflict!
    const replyABlocked = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ text: 'Halo, ini Admin A' }),
    });
    assert.equal(replyABlocked.status, 409);
    assert.equal(sentReplies.length, 1);

    // 3) Admin A mencoba melepas kunci milik Admin B -> DITOLAK 403 Forbidden!
    const releaseABlocked = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/release`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(releaseABlocked.status, 403);

    // 4) Admin B mentransfer chat ke Admin A -> sekarang Admin A bisa membalas, Admin B diblokir!
    const transferRes = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/transfer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ targetAdminId: adminA.id }),
    });
    assert.equal(transferRes.status, 200);

    const replyAOk = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ text: 'Halo Pak, saya Admin A melanjutkan ya.' }),
    });
    assert.equal(replyAOk.status, 200);
    assert.equal(sentReplies.length, 2);

    const replyBBlocked = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ text: 'Coba masuk lagi' }),
    });
    assert.equal(replyBBlocked.status, 409);

    // 5) Super Admin melakukan Takeover lalu Release -> chat kembali terbuka
    const takeoverRes = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/takeover`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenSuper}` },
    });
    assert.equal(takeoverRes.status, 200);
    assert.equal((await takeoverRes.json()).thread.assignedTo.username, 'superadmin');

    const releaseSuper = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(threadId)}/release`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenSuper}` },
    });
    assert.equal(releaseSuper.status, 200);
    assert.equal((await releaseSuper.json()).thread.assignedTo, null);

    // 6) Multi-WA API: Super Admin bisa tambah & hapus jalur WA baru, Admin biasa ditolak 403
    const addForbidden = await fetch(`${baseUrl}/api/wa-accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ label: 'WA Cabang' }),
    });
    assert.equal(addForbidden.status, 403);

    const addOk = await fetch(`${baseUrl}/api/wa-accounts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenSuper}` },
      body: JSON.stringify({ label: 'WA Cabang' }),
    });
    assert.equal(addOk.status, 201);
    assert.equal((await addOk.json()).accounts.length, 3);

    const removeOk = await fetch(`${baseUrl}/api/wa-accounts/wa_cabang`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenSuper}` },
    });
    assert.equal(removeOk.status, 200);
    assert.equal((await removeOk.json()).accounts.length, 2);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('src/wa-manager.js: registry multi-WA, batas 10 akun, proteksi hapus default, dan sendDashboardAdminReply + admin_paused', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-manager-test-'));

  try {
    const cfg = {
      ...loadConfig({ MENU_ENABLED: 'false' }),
      rootDir: tmpDir,
      authDir: path.join(tmpDir, 'auth_info'),
      stateFile: path.join(tmpDir, 'data', 'daily-state.json'),
      qrImagePath: path.join(tmpDir, 'qr.png'),
    };

    const logged = [];
    const mockChatLogger = {
      enabled: true,
      async logChat(entry) {
        logged.push(entry);
      },
    };
    const inboxStore = createInboxStore({
      db: createInMemoryFirestoreDb(),
      log: () => { },
    });

    const socketsByAccount = new Map();
    const sentByAccount = new Map();

    function createFakeSocket({ account }) {
      const listeners = new Map();
      const sent = [];
      sentByAccount.set(account.id, sent);
      const sock = {
        user: { id: `62810000000${socketsByAccount.size}@s.whatsapp.net`, name: account.label },
        ev: {
          on(event, fn) {
            listeners.set(event, fn);
          },
        },
        async sendMessage(jid, content) {
          const id = `WA-${account.id}-${sent.length + 1}`;
          sent.push({ id, jid, content });
          return { key: { id } };
        },
        async logout() { },
        end() { },
        emitOpen() {
          const fn = listeners.get('connection.update');
          if (fn) return fn({ connection: 'open' });
        },
      };
      socketsByAccount.set(account.id, sock);
      return sock;
    }

    const manager = createWaAccountManager({
      config: cfg,
      chatLogger: mockChatLogger,
      inboxStore,
      log: () => { },
      createSocketFn: createFakeSocket,
    });

    await manager.startAll();
    assert.equal(manager.listAccounts().length, 1);
    assert.equal(manager.listAccounts()[0].id, 'default');

    // Proteksi hapus akun 'default'
    await assert.rejects(() => manager.removeAccount('default'), /tidak bisa dihapus/i);

    // Tambah akun hingga batas maksimal 10 akun (1 default + 9 tambahan)
    const addedIds = [];
    for (let i = 2; i <= 10; i++) {
      const acc = await manager.addAccount(`WA Sales ${i}`);
      addedIds.push(acc.id);
    }
    assert.equal(manager.listAccounts().length, 10);

    // Akun ke-11 harus ditolak
    await assert.rejects(() => manager.addAccount('WA Ke-11'), /Maksimal 10 nomor/i);

    // Hapus salah satu akun tambahan -> berhasil
    await manager.removeAccount(addedIds[addedIds.length - 1]);
    assert.equal(manager.listAccounts().length, 9);

    // Kirim balasan sebelum socket terhubung -> harus error
    const targetAccId = addedIds[0];
    const customerJid = '6281555556666@s.whatsapp.net';
    await assert.rejects(
      () =>
        manager.sendDashboardAdminReply(targetAccId, {
          contactKey: customerJid,
          replyJid: customerJid,
          phoneNumber: '6281555556666',
          displayName: 'Pak Dedi',
          text: 'Tes belum connect',
          actingUser: { id: 'adm-1', username: 'cs_rani', name: 'Rani' },
        }),
      /tidak terhubung/i
    );

    // Simulasi koneksi terbuka untuk targetAccId -> sendDashboardAdminReply harus sukses + admin_paused + log + inbox
    await socketsByAccount.get(targetAccId).emitOpen();
    const sentRes = await manager.sendDashboardAdminReply(targetAccId, {
      contactKey: customerJid,
      replyJid: customerJid,
      phoneNumber: '6281555556666',
      displayName: 'Pak Dedi',
      text: 'Halo Pak Dedi, pesanan sedang diproses.',
      actingUser: { id: 'adm-1', username: 'cs_rani', name: 'Rani' },
    });
    assert.match(sentRes.waMessageId, new RegExp(`^WA-${targetAccId}-1$`));
    assert.equal(sentByAccount.get(targetAccId).length, 1);

    // Pastikan status kontak di akun tersebut otomatis menjadi admin_paused
    const contacts = manager.listAllContacts();
    const pausedContact = contacts.find(
      (c) => c.accountId === targetAccId && c.contactKey === customerJid
    );
    assert.equal(pausedContact?.status, CONTACT_STATUS.ADMIN_PAUSED);

    // Pastikan tercatat di chatLogger & inboxStore
    assert.equal(logged.length, 1);
    assert.equal(logged[0].meta.adminUsername, 'cs_rani');
    const thread = await inboxStore.getThread(makeThreadId(targetAccId, customerJid));
    assert.equal(thread?.lastMessageRole, 'admin');

    await manager.shutdownAll();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('src/firebase-logger.js (queryChatLogs & queryThreadMessages) dan prioritas admin_paused saat jeda 300ms bubble terpisah', async () => {
  // 1) Uji queryChatLogs & queryThreadMessages dengan mock Firestore db (100% offline)
  const storedDocs = [
    {
      id: 'd1',
      data: {
        contactKey: '6281777778888@s.whatsapp.net',
        phoneNumber: '6281777778888',
        displayName: 'Siti',
        direction: 'incoming',
        senderRole: 'customer',
        messageType: 'text',
        eventType: 'customer_message',
        text: 'Halo Asia Plastik',
        waMessageId: 'M1',
        dateKey: '2026-12-22',
        createdAtIso: '2026-12-22T02:00:00.000Z',
        meta: { accountId: 'default', accountLabel: 'WA Utama' },
      },
    },
    {
      id: 'd2',
      data: {
        contactKey: '6281777778888@s.whatsapp.net',
        phoneNumber: '6281777778888',
        displayName: 'Siti',
        direction: 'outgoing',
        senderRole: 'bot',
        messageType: 'interactive',
        eventType: 'menu_reply',
        text: 'Siap Kak, silakan isi form penawaran...',
        waMessageId: 'M2',
        dateKey: '2026-12-22',
        createdAtIso: '2026-12-22T02:02:00.000Z',
        meta: { accountId: 'default', optionId: MENU_OPTION_ID.RFQ, label: 'Minta Penawaran (RFQ)' },
      },
    },
    {
      id: 'd3',
      data: {
        contactKey: '6281777778888@s.whatsapp.net',
        phoneNumber: '6281777778888',
        displayName: 'Siti',
        direction: 'incoming',
        senderRole: 'customer',
        messageType: 'text',
        eventType: 'customer_message',
        text: '- Nama & Nama Perusahaan: Siti / PT Jaya\n- Email: siti@jaya.co.id',
        waMessageId: 'M3',
        dateKey: '2026-12-22',
        createdAtIso: '2026-12-22T02:03:00.000Z',
        meta: { accountId: 'default', accountLabel: 'WA Utama' },
      },
    },
    {
      id: 'd4',
      data: {
        contactKey: '6281777778888@s.whatsapp.net',
        phoneNumber: '6281777778888',
        displayName: 'Siti',
        direction: 'incoming',
        senderRole: 'customer',
        messageType: 'text',
        eventType: 'customer_message',
        text: 'Chat di jalur kedua',
        waMessageId: 'M4',
        dateKey: '2026-12-21',
        createdAtIso: '2026-12-21T09:00:00.000Z',
        meta: { accountId: 'wa_sales2', accountLabel: 'WA Sales 2' },
      },
    },
  ];

  const mockDb = {
    collection() {
      return {
        async add(doc) {
          storedDocs.push({ id: `d${storedDocs.length + 1}`, data: doc });
        },
        orderBy() {
          return {
            limit(n) {
              return {
                async get() {
                  const sortedDesc = [...storedDocs]
                    .sort((a, b) =>
                      String(b.data.createdAtIso || '').localeCompare(String(a.data.createdAtIso || ''))
                    )
                    .slice(0, n);
                  return {
                    docs: sortedDesc.map((entry) => ({
                      id: entry.id,
                      data: () => entry.data,
                    })),
                  };
                },
              };
            },
          };
        },
      };
    },
  };

  const fsLogger = createFirestoreChatLoggerFromDb(mockDb, loadConfig({}), { log: () => { } });

  // Filter rfq_only dan stats.rfq harus konsisten (cocokkan optionId MENU_OPTION_ID.RFQ + isRfqFormSubmission)
  const rfqOnly = await fsLogger.queryChatLogs({ eventType: 'rfq_only' });
  assert.equal(rfqOnly.logs.length, 2);
  assert.equal(rfqOnly.stats.rfq, 2);

  // Filter tanggal + search
  const byDate = await fsLogger.queryChatLogs({ dateKey: '2026-12-21', search: 'jalur kedua' });
  assert.equal(byDate.logs.length, 1);
  assert.equal(byDate.logs[0].id, 'd4');

  // queryThreadMessages mengembalikan urutan kronologis (lama -> baru) & terisolasi per accountId
  const defaultMsgs = await fsLogger.queryThreadMessages('6281777778888@s.whatsapp.net', 'default');
  assert.deepEqual(
    defaultMsgs.map((m) => m.id),
    ['d1', 'd2', 'd3']
  );
  const sales2Msgs = await fsLogger.queryThreadMessages('6281777778888@s.whatsapp.net', 'wa_sales2');
  assert.deepEqual(
    sales2Msgs.map((m) => m.id),
    ['d4']
  );

  // 2) Prioritas mutlak admin_paused saat jeda 300ms sebelum bubble Menu Utama terpisah (needsSeparateHomeButton)
  let simulateAdminReplyOn300ms = false;
  let raceHandler;
  const raceJid = '6281666667777@s.whatsapp.net';

  const harness = createMenuTestHarness(
    {},
    {
      sleepFn: async (ms) => {
        if (simulateAdminReplyOn300ms && ms === 300) {
          simulateAdminReplyOn300ms = false;
          await raceHandler(harness.mockSock, {
            key: { id: 'ADM-300MS', remoteJid: raceJid, fromMe: true },
            messageTimestamp: harness.fixedTs,
            message: { conversation: 'Halo kak, admin sudah ambil alih ya!' },
          });
        }
      },
    }
  );
  raceHandler = harness.handler;

  try {
    // Tahap 1 -> Tahap 2 (menu)
    await harness.handler(harness.mockSock, {
      key: { id: 'R1', remoteJid: raceJid, fromMe: false },
      pushName: 'Tania',
      messageTimestamp: harness.fixedTs,
      message: { conversation: 'Halo' },
    });
    await harness.scheduled[0].fn();

    const sentBeforeRfq = harness.sentPayloads.length;
    simulateAdminReplyOn300ms = true;
    // Pelanggan pilih "3" (Minta Penawaran RFQ yang memiliki needsSeparateHomeButton + jeda 300ms)
    await harness.handler(harness.mockSock, {
      key: { id: 'R2', remoteJid: raceJid, fromMe: false },
      pushName: 'Tania',
      messageTimestamp: harness.fixedTs,
      message: { conversation: '3' },
    });

    // Hanya bubble RFQ pertama yang terkirim; bubble Menu Utama kedua HARUS DIBATALKAN karena admin keburu membalas!
    assert.equal(harness.sentPayloads.length, sentBeforeRfq + 1);
    assert.equal(
      harness.stateStore.getRecord(raceJid, harness.fixedNow)?.status,
      CONTACT_STATUS.ADMIN_PAUSED
    );
  } finally {
    harness.cleanup();
  }
});

test('sinkronisasi dinamis jadwal menu.json + filter jalur WA/admin & export Excel (.xlsx) + anti-formula CSV', async () => {
  // 1) Sinkronisasi jadwal kerja dinamis ke menu.json (afterHoursIntro & Lokasi & Jam Buka)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-sched-xlsx-test-'));
  const envFile = path.join(tmpDir, '.env');
  fs.writeFileSync(envFile, 'WORK_DAYS=1,2,3,4,5,6\nWORK_START=08:00\nWORK_END=16:30\n', 'utf8');

  try {
    const cfg = {
      ...loadConfig({
        TIMEZONE: 'Asia/Jakarta',
        WORK_DAYS: '1,2,3,4,5,6',
        WORK_START: '08:00',
        WORK_END: '16:30',
        MENU_ENABLED: 'true',
      }),
      envFilePath: envFile,
    };
    const lokasiOption = cfg.menu.options.find((o) => o.id === MENU_OPTION_ID.LOCATION);

    // Default: Senin-Sabtu 08.00-16.30 WIB
    const defaultAfter = buildWelcomeMenuPayload(cfg.menu, {
      inWorkHours: false,
      displayName: 'Budi',
      config: cfg,
    });
    assert.match(defaultAfter.interactivePayload.interactive.body, /Senin–Sabtu, 08\.00–16\.30 WIB/);
    const defaultLokasi = buildOptionReplyPayload(cfg.menu, lokasiOption, cfg);
    assert.match(defaultLokasi.interactivePayload.interactive.body, /Senin – Sabtu: 08\.00 – 16\.30 WIB/);
    assert.match(defaultLokasi.interactivePayload.interactive.body, /Minggu \/ Tanggal Merah: Tutup/);

    // Ubah jadwal lewat updateBotSettings -> menu.json langsung sinkron tanpa edit manual!
    updateBotSettings(cfg, { workDays: [1, 2, 3, 4, 5], workStart: '09:00', workEnd: '17:00' });
    assert.equal(formatWorkSchedule(cfg).fullSchedule, 'Senin–Jumat, 09.00–17.00 WIB');

    const updatedAfter = buildWelcomeMenuPayload(cfg.menu, {
      inWorkHours: false,
      displayName: 'Budi',
      config: cfg,
    });
    assert.match(updatedAfter.interactivePayload.interactive.body, /Senin–Jumat, 09\.00–17\.00 WIB/);
    const updatedLokasi = buildOptionReplyPayload(cfg.menu, lokasiOption, cfg);
    assert.match(updatedLokasi.interactivePayload.interactive.body, /Senin – Jumat: 09\.00 – 17\.00 WIB/);
    assert.match(updatedLokasi.interactivePayload.interactive.body, /Sabtu, Minggu \/ Tanggal Merah: Tutup/);

    // 2) Filter jalur WA & nama admin di queryChatLogs + anti formula injection CSV + export Excel .xlsx asli
    const sampleDocs = [
      {
        id: 'x1',
        data: {
          contactKey: '6281999990001@s.whatsapp.net',
          phoneNumber: '6281999990001',
          displayName: 'Riko',
          direction: 'incoming',
          senderRole: 'customer',
          messageType: 'text',
          eventType: 'customer_message',
          text: '- Nama & Nama Perusahaan: Riko / PT Maju\n- Email: riko@maju.id',
          waMessageId: 'XM1',
          dateKey: '2026-12-22',
          createdAtIso: '2026-12-22T02:00:00.000Z',
          meta: { accountId: 'wa_sales2', accountLabel: 'WA Sales 2' },
        },
      },
      {
        id: 'x2',
        data: {
          contactKey: '6281999990001@s.whatsapp.net',
          phoneNumber: '6281999990001',
          displayName: 'Riko',
          direction: 'outgoing',
          senderRole: 'admin',
          messageType: 'text',
          eventType: 'admin_reply',
          text: 'Siap Pak Riko, penawaran segera kami kirim.',
          waMessageId: 'XM2',
          dateKey: '2026-12-22',
          createdAtIso: '2026-12-22T02:05:00.000Z',
          meta: {
            accountId: 'wa_sales2',
            accountLabel: 'WA Sales 2',
            adminUsername: 'cs_rani',
            adminName: 'Rani CS',
          },
        },
      },
    ];

    const fakeDb = {
      collection: () => ({
        orderBy: () => ({
          limit: () => ({
            async get() {
              return { docs: sampleDocs.map((d) => ({ id: d.id, data: () => d.data })) };
            },
          }),
        }),
      }),
    };
    const fsLogger = createFirestoreChatLoggerFromDb(fakeDb, cfg, { log: () => { } });

    const byAccount = await fsLogger.queryChatLogs({ accountId: 'wa_sales2' });
    assert.equal(byAccount.logs.length, 2);
    assert.equal(byAccount.logs[0].accountLabel, 'WA Sales 2');

    const byAdmin = await fsLogger.queryChatLogs({ adminUsername: 'cs_rani' });
    assert.equal(byAdmin.logs.length, 1);
    assert.equal(byAdmin.logs[0].adminName, 'Rani CS');

    // CSV menyertakan accountLabel, adminName, dan menetralkan awalan "-" pada form RFQ
    const csv = formatLogsAsCsv(byAccount.logs);
    assert.match(csv, /accountLabel/);
    assert.match(csv, /adminName/);
    assert.match(csv, /WA Sales 2/);
    assert.match(csv, /Rani CS/);
    assert.match(csv, /'- Nama & Nama Perusahaan:/);

    // Export Excel (.xlsx) valid (ZIP header PK\x03\x04) dan bisa dibaca ulang oleh ExcelJS
    const xlsxBuf = await formatLogsAsXlsxBuffer(byAccount.logs);
    assert.equal(xlsxBuf[0], 0x50);
    assert.equal(xlsxBuf[1], 0x4b);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf);
    const sheet = wb.getWorksheet('Riwayat Chat');
    assert.ok(sheet);
    assert.equal(sheet.rowCount, 3); // 1 header + 2 data rows
    assert.equal(sheet.getRow(1).getCell(3).value, 'Jalur WA');
    assert.equal(sheet.getRow(1).getCell(8).value, 'Nama Admin');
    assert.equal(sheet.getRow(2).getCell(3).value, 'WA Sales 2');
    assert.equal(sheet.getRow(2).getCell(8).value, 'Rani CS');
    assert.match(String(sheet.getRow(3).getCell(11).value), /^'- Nama & Nama Perusahaan:/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Spec (c) edge-cases: kunci HP manual, rollback gagal kirim, auto-release saat admin dihapus, query where() Firestore, RFQ langsung, dan clear state saat switch WA', async () => {
  // 1) Kunci otomatis saat admin balas dari HP, rollback kunci saat gagal kirim WA, & auto-release saat admin dinonaktifkan/dihapus
  const memDb = createInMemoryFirestoreDb();
  const bootstrapLogs = [];
  const adminStore = createAdminStore({
    db: memDb,
    bootstrapUsername: 'superadmin',
    bootstrapPassword: '', // kosong -> harus generate password acak aman
    log: (m) => bootstrapLogs.push(m),
  });
  await adminStore.ensureBootstrapAdmin();
  assert.ok(bootstrapLogs.some((m) => /password acak sekali tampil:/i.test(m)));

  const superAdmin = (await adminStore.listAdmins())[0];
  const adminA = await adminStore.createAdmin({
    username: 'admin_a',
    name: 'Admin A',
    password: 'PasswordA1!',
    role: 'admin',
  });
  const inboxStore = createInboxStore({ db: memDb, log: () => {} });

  // Pelanggan chat lalu admin membalas langsung dari HP -> thread langsung terkunci (wa_phone_admin)
  const hpCustomer = '6281444445555@s.whatsapp.net';
  const hpThreadId = makeThreadId('default', hpCustomer);
  await inboxStore.recordMessage({
    accountId: 'default',
    contactKey: hpCustomer,
    senderRole: 'customer',
    text: 'Halo dari pelanggan',
  });
  await inboxStore.recordMessage({
    accountId: 'default',
    contactKey: hpCustomer,
    direction: 'outgoing',
    senderRole: 'admin',
    text: 'Halo, admin balas langsung dari HP',
  });
  const hpThread = await inboxStore.getThread(hpThreadId);
  assert.equal(hpThread.lockStatus, 'claimed');
  assert.equal(hpThread.assignedTo.adminId, 'wa_phone_admin');

  // Admin A di Dashboard ditolak (409) saat coba ambil/balas thread yang dibalas dari HP
  await assert.rejects(() => inboxStore.claimThread(hpThreadId, adminA), { statusCode: 409 });

  // Rollback kunci saat sendDashboardAdminReply gagal
  const failCustomer = '6281444446666@s.whatsapp.net';
  const failThreadId = makeThreadId('default', failCustomer);
  await inboxStore.recordMessage({
    accountId: 'default',
    contactKey: failCustomer,
    senderRole: 'customer',
    text: 'Halo',
  });

  const cfg = loadConfig({ API_CORS_ORIGIN: 'http://localhost:5173' });
  const server = createApiServer({
    config: cfg,
    adminStore,
    sessionSecret: 'test-spec-c-secret-0123456789abcdef',
    botController: {
      getStatus: () => ({ state: 'disconnected', accounts: [] }),
      listAccounts: () => [],
      listContacts: () => [],
      getSettings: () => serializeBotSettings(cfg),
      async sendDashboardAdminReply() {
        throw new Error('Nomor WhatsApp sedang tidak terhubung.');
      },
    },
    chatLogger: { enabled: false, async queryChatLogs() { return { logs: [], stats: {} }; } },
    inboxStore,
    log: () => {},
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // Login Admin A & Super Admin
    await adminStore.updateAdmin(superAdmin.id, { password: 'SuperPassword1!' });
    const tokenSuper = (
      await (
        await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'superadmin', password: 'SuperPassword1!' }),
        })
      ).json()
    ).token;
    const tokenA = (
      await (
        await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'admin_a', password: 'PasswordA1!' }),
        })
      ).json()
    ).token;

    // Kirim balasan gagal -> status 500 dan kunci HARUS di-rollback ke open!
    const failedReply = await fetch(`${baseUrl}/api/inbox/${encodeURIComponent(failThreadId)}/reply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ text: 'Tes gagal kirim' }),
    });
    assert.equal(failedReply.status, 500);
    const afterFailThread = await inboxStore.getThread(failThreadId);
    assert.equal(afterFailThread.assignedTo, null);
    assert.equal(afterFailThread.lockStatus, 'open');

    // Admin A klaim thread -> lalu Super Admin menonaktifkan Admin A -> kunci otomatis dilepas!
    await inboxStore.claimThread(failThreadId, adminA);
    assert.equal((await inboxStore.getThread(failThreadId)).assignedTo.adminId, adminA.id);

    const disableRes = await fetch(`${baseUrl}/api/admins/${adminA.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenSuper}` },
      body: JSON.stringify({ active: false }),
    });
    assert.equal(disableRes.status, 200);
    assert.equal((await inboxStore.getThread(failThreadId)).assignedTo, null);

    // GET /api/inbox mengembalikan totalCount tak terfilter saat filter status=open aktif
    const openOnlyRes = await fetch(`${baseUrl}/api/inbox?status=open`, {
      headers: { Authorization: `Bearer ${tokenSuper}` },
    });
    const openOnlyJson = await openOnlyRes.json();
    assert.equal(openOnlyJson.threads.length, 1); // hanya failThreadId yang open
    assert.equal(openOnlyJson.totalCount, 2); // total tetap 2 (hpThreadId + failThreadId)
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  // 2) Query Firestore memakai where('dateKey') & where('contactKey') agar riwayat lama ditemukan
  let whereCalls = [];
  const indexedDocs = [
    {
      id: 'old1',
      data: {
        contactKey: '6281000009999@s.whatsapp.net',
        dateKey: '2026-10-01',
        createdAtIso: '2026-10-01T01:00:00.000Z',
        senderRole: 'customer',
        text: 'Pesan lama',
        meta: { accountId: 'default' },
      },
    },
  ];
  const whereDb = {
    collection: () => ({
      where(field, op, val) {
        whereCalls.push({ field, op, val });
        return {
          async get() {
            const matched = indexedDocs.filter((d) => d.data[field] === val);
            return { docs: matched.map((d) => ({ id: d.id, data: () => d.data })) };
          },
        };
      },
    }),
  };
  const whereLogger = createFirestoreChatLoggerFromDb(whereDb, cfg, { log: () => {} });
  const histByDate = await whereLogger.queryChatLogs({ dateKey: '2026-10-01' });
  assert.equal(histByDate.logs.length, 1);
  const histThread = await whereLogger.queryThreadMessages('6281000009999@s.whatsapp.net', 'default');
  assert.equal(histThread.length, 1);
  assert.ok(whereCalls.some((c) => c.field === 'dateKey' && c.val === '2026-10-01'));
  assert.ok(whereCalls.some((c) => c.field === 'contactKey'));

  // 3) Deteksi form RFQ langsung tanpa harus menunggu menuSent: true (misal setelah reset 00:00)
  const rfqHarness = createMenuTestHarness();
  try {
    await rfqHarness.handler(rfqHarness.mockSock, {
      key: { id: 'RFQ-DIRECT', remoteJid: '6281999997777@s.whatsapp.net', fromMe: false },
      pushName: 'Andi',
      messageTimestamp: rfqHarness.fixedTs,
      message: {
        conversation: '- Nama & Nama Perusahaan: Andi / PT Sukses\n- Email: andi@sukses.co.id',
      },
    });
    assert.equal(rfqHarness.sentPayloads.length, 1);
    assert.match(rfqHarness.sentPayloads[0].content.interactive.body, /Terima kasih.*RFQ/i);
    assert.equal(rfqHarness.scheduled.length, 0); // tidak menjadwalkan timer menu 2 menit yang redundan
  } finally {
    rfqHarness.cleanup();
  }

  // 4) switchAccount membersihkan daily-state & thread lama milik akun tersebut
  const tmpSwitchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wa-switch-clean-'));
  try {
    const swDb = createInMemoryFirestoreDb();
    const swInbox = createInboxStore({ db: swDb, log: () => {} });
    const swCfg = {
      ...loadConfig({ MENU_ENABLED: 'false' }),
      rootDir: tmpSwitchDir,
      authDir: path.join(tmpSwitchDir, 'auth_info'),
      stateFile: path.join(tmpSwitchDir, 'data', 'daily-state.json'),
      qrImagePath: path.join(tmpSwitchDir, 'qr.png'),
    };
    const mgr = createWaAccountManager({
      config: swCfg,
      chatLogger: { enabled: false, async logChat() {} },
      inboxStore: swInbox,
      log: () => {},
      createSocketFn: () => ({
        user: { id: '6281000000000@s.whatsapp.net' },
        ev: { on() {} },
        async logout() {},
        end() {},
      }),
    });
    await mgr.startAll();
    await swInbox.recordMessage({
      accountId: 'default',
      contactKey: '6281111112222@s.whatsapp.net',
      senderRole: 'customer',
      text: 'Chat lama sebelum ganti nomor',
    });
    assert.equal((await swInbox.listThreads({ accountId: 'default' })).length, 1);

    await mgr.switchAccount('default');
    assert.equal((await swInbox.listThreads({ accountId: 'default' })).length, 0);
    assert.equal(mgr.listAllContacts().length, 0);
    await mgr.shutdownAll();
  } finally {
    fs.rmSync(tmpSwitchDir, { recursive: true, force: true });
  }
});
