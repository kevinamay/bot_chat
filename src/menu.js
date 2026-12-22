import fs from 'node:fs';
import { getInteractiveResponse } from '@whiskeysockets/baileys';
import { matchCategorySelection } from './catalog.js';
import { CATEGORY_BUTTON_PREFIX, MENU_OPTION_ID, MENU_STAGE } from './constants.js';
import { formatWorkSchedule } from './schedule.js';

export function renderMenuScheduleText(text, config = null) {
  if (!text || !text.includes('{{')) return text || '';
  const sched = formatWorkSchedule(config);
  return text
    .replace(/\{\{workSchedule\}\}/g, sched.fullSchedule)
    .replace(/\{\{workDays\}\}/g, sched.workDaysLabel)
    .replace(/\{\{workDaysSpaced\}\}/g, sched.workDaysSpaced)
    .replace(/\{\{workHours\}\}/g, sched.workHoursLabel)
    .replace(/\{\{workHoursSpaced\}\}/g, sched.workHoursSpaced)
    .replace(/\{\{closedDaysLine\}\}/g, sched.closedDaysLine);
}

export function loadMenuConfig(menuFilePath) {
  if (!menuFilePath || !fs.existsSync(menuFilePath)) {
    return null;
  }
  try {
    const raw = fs.readFileSync(menuFilePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.options) || parsed.options.length === 0) {
      return null;
    }
    return parsed;
  } catch (err) {
    console.warn(`Gagal membaca menu.json (${err.message}), menggunakan pesan teks standar.`);
    return null;
  }
}

/**
 * Mengambil nama depan/panggilan dari pushName WhatsApp agar sapaan natural.
 */
export function extractDisplayName(msg) {
  const raw = (msg?.pushName || '').trim();
  if (!raw) return '';
  // Abaikan jika hanya angka/simbol (misal nomor telepon)
  if (!/[a-zA-Z]/.test(raw)) return '';
  return raw.slice(0, 32);
}

export function formatGreeting(menuConfig, displayName) {
  if (displayName && menuConfig.greetingWithName) {
    return menuConfig.greetingWithName.replace(/\{\{name\}\}/g, displayName);
  }
  return menuConfig.greetingFallback || 'Hai kak 👋';
}

/**
 * Mengirim payload tombol interaktif dengan fallback otomatis ke teks bernomor jika ditolak server.
 */
export async function sendWithFallback(
  sock,
  jid,
  { interactivePayload, fallbackTextPayload },
  { contextLabel = 'menu', log } = {}
) {
  try {
    return await sock.sendMessage(jid, interactivePayload);
  } catch (err) {
    if (interactivePayload !== fallbackTextPayload) {
      if (typeof log === 'function') {
        log(
          `[MENU FALLBACK | ${contextLabel}] Gagal kirim tombol (${err?.message || err}), beralih ke teks bernomor.`
        );
      }
      return await sock.sendMessage(jid, fallbackTextPayload);
    }
    throw err;
  }
}

export function buildWelcomeMenuPayload(menuConfig, { inWorkHours, displayName = '', config = null }) {
  const greeting = formatGreeting(menuConfig, displayName);
  const rawIntro = inWorkHours
    ? menuConfig.workHoursIntro
    : menuConfig.afterHoursIntro || menuConfig.workHoursIntro;
  const intro = renderMenuScheduleText(rawIntro, config);
  const body = `${greeting}\n\n${intro}`;
  const footer = inWorkHours
    ? menuConfig.footer || ''
    : menuConfig.afterHoursFooter || menuConfig.footer || '';

  const buttons = menuConfig.options.slice(0, 10).map((opt) => ({
    type: 'quick_reply',
    id: opt.id,
    text: opt.text,
  }));

  const interactivePayload = {
    interactive: {
      body,
      ...(footer ? { footer } : {}),
      nativeFlow: {
        buttons,
      },
    },
  };

  const numberedList = menuConfig.options
    .map((opt, idx) => `${idx + 1}. ${opt.text}`)
    .join('\n');
  const fallbackTextPayload = {
    text: `${body}\n\n${numberedList}\n\n_(Balas dengan angka 1–${menuConfig.options.length} atau tunggu balasan admin)_`,
  };

  return { interactivePayload, fallbackTextPayload };
}

function getHomeButtonSpec(menuConfig) {
  return {
    type: 'quick_reply',
    id: menuConfig?.homeButton?.id || MENU_OPTION_ID.HOME,
    text: menuConfig?.homeButton?.text || 'Menu Utama',
  };
}

export function buildOptionReplyPayload(menuConfig, option, config = null) {
  const homeButton = getHomeButtonSpec(menuConfig);
  const renderedReply = renderMenuScheduleText(option.reply, config);

  // Jika opsi memiliki copyButton (cta_copy), WhatsApp melarang mencampur CTA & quick_reply dalam 1 bubble,
  // sehingga bubble utama memakai cta_copy dan tombol Menu Utama dikirim di bubble terpisah di bawahnya.
  if (option.copyButton?.code) {
    return {
      interactivePayload: {
        interactive: {
          body: renderedReply,
          nativeFlow: {
            buttons: [
              {
                type: 'cta_copy',
                text: option.copyButton.text || 'Salin Form',
                code: option.copyButton.code,
              },
            ],
          },
        },
      },
      fallbackTextPayload: {
        text: `${renderedReply}\n\n_(Ketik *0* untuk kembali ke ${homeButton.text})_`,
      },
      needsSeparateHomeButton: true,
    };
  }

  return {
    interactivePayload: {
      interactive: {
        body: renderedReply,
        nativeFlow: { buttons: [homeButton] },
      },
    },
    fallbackTextPayload: {
      text: `${renderedReply}\n\n_(Ketik *0* untuk kembali ke ${homeButton.text})_`,
    },
    needsSeparateHomeButton: false,
  };
}

/**
 * Membangun 1 bubble Informasi Produk dengan 2 tombol ringkas:
 * "Input Kategori" + "Menu Utama" (aman tampil di HP maupun WA Desktop/PC).
 */
export function buildProductsMenuPayload(menuConfig, option, catalog) {
  const categoryCount = catalog?.categories?.length || 15;
  const homeButton = getHomeButtonSpec(menuConfig);

  const buttons = [
    {
      type: 'quick_reply',
      id: MENU_OPTION_ID.INPUT_CATEGORY,
      text: 'Input Kategori',
    },
    homeButton,
  ];

  return {
    interactivePayload: {
      interactive: {
        body: option.reply,
        nativeFlow: { buttons },
      },
    },
    fallbackTextPayload: {
      text: `${option.reply}\n\n_(Balas dengan angka *1–${categoryCount}* atau ketik *0* untuk ${homeButton.text})_`,
    },
  };
}

export function buildInputCategoryPromptPayload(menuConfig, catalog) {
  const categoryCount = catalog?.categories?.length || 15;
  const homeButton = getHomeButtonSpec(menuConfig);
  const body =
    `🔢 *INPUT KATEGORI PRODUK (1 – ${categoryCount})*\n\n` +
    `Silakan ketik *nomor kategori (1–${categoryCount})* pada kolom pesan di bawah ini lalu kirim 👇\n` +
    `_(Contoh: ketik *1* untuk Pallet Industri, atau *3* untuk Box Lipat)_`;

  return {
    interactivePayload: {
      interactive: {
        body,
        nativeFlow: { buttons: [homeButton] },
      },
    },
    fallbackTextPayload: {
      text: `${body}\n\n_(Ketik *0* untuk kembali ke ${homeButton.text})_`,
    },
  };
}

export function buildReturnHomeButtonPayload(menuConfig) {
  const homeButton = getHomeButtonSpec(menuConfig);
  const body = 'Ingin kembali ke menu utama?';
  return {
    interactivePayload: {
      interactive: {
        body,
        nativeFlow: { buttons: [homeButton] },
      },
    },
    fallbackTextPayload: {
      text: `_(Ketik *0* untuk kembali ke ${homeButton.text})_`,
    },
  };
}

export function buildRfqSubmittedPayload(menuConfig, rfqOption) {
  const homeButton = getHomeButtonSpec(menuConfig);
  const body =
    rfqOption?.submittedReply ||
    '✅ *Terima kasih Kak, form permintaan penawaran (RFQ) Anda sudah kami terima!* 🙏\n\nTim sales/admin CV. Asia Plastik akan segera memproses penawaran harga untuk Anda.';
  return {
    interactivePayload: {
      interactive: {
        body,
        nativeFlow: { buttons: [homeButton] },
      },
    },
    fallbackTextPayload: {
      text: `${body}\n\n_(Ketik *0* untuk kembali ke ${homeButton.text})_`,
    },
  };
}

const RFQ_FIELD_PATTERNS = [
  /nama\s*&\s*nama\s*perusahaan\s*:/i,
  /nama\s*perusahaan\s*:/i,
  /email\s*:/i,
  /alamat\s*lengkap\s*:/i,
  /produk\s*\/\s*jenis\s*kemasan\s*:/i,
  /ukuran\s*\/\s*kapasitas/i,
  /estimasi\s*jumlah\s*pesanan/i,
  /kebutuhan\s*tambahan\s*:/i,
];

/**
 * Mendeteksi apakah teks yang dikirim pelanggan adalah form RFQ yang sudah diisi
 * (minimal 2 field template cocok agar chat biasa tidak salah terdeteksi).
 */
export function isRfqFormSubmission(plainText = '') {
  if (!plainText || plainText.length < 20) return false;
  let matchedFields = 0;
  for (const pattern of RFQ_FIELD_PATTERNS) {
    if (pattern.test(plainText)) matchedFields++;
    if (matchedFields >= 2) return true;
  }
  return false;
}

/**
 * Mencocokkan klik tombol interaktif atau balasan teks/angka (fallback) ke opsi menu / kategori produk.
 */
export function matchMenuSelection(menuConfig, msg, plainText = '', options = {}) {
  if (!menuConfig || !menuConfig.enabled) return null;
  const { stage = MENU_STAGE.MAIN, catalog = null } = options;

  const interactiveRes = getInteractiveResponse(msg);
  const clickedId = (interactiveRes?.id || '').trim().toLowerCase();
  const clickedText = (interactiveRes?.text || interactiveRes?.title || '').trim().toLowerCase();
  const normalizedText = (plainText || '').trim().toLowerCase();

  // 1) Cek klik tombol / teks "Menu Utama" (berlaku di semua stage)
  if (menuConfig.homeButton) {
    const homeId = (menuConfig.homeButton.id || '').toLowerCase();
    const homeAliases = (menuConfig.homeButton.aliases || []).map((a) => a.toLowerCase());
    if (
      (clickedId && clickedId === homeId) ||
      (clickedText && clickedText === (menuConfig.homeButton.text || '').toLowerCase()) ||
      (normalizedText && homeAliases.includes(normalizedText))
    ) {
      return { type: 'home', fromButton: Boolean(interactiveRes) };
    }
  }

  // 2) Klik tombol interaktif selalu diprioritaskan di semua stage
  if (interactiveRes) {
    if (clickedId === MENU_OPTION_ID.INPUT_CATEGORY || clickedText === 'input kategori') {
      return { type: 'input_category', fromButton: true };
    }

    for (const option of menuConfig.options) {
      const optId = (option.id || '').toLowerCase();
      const optText = (option.text || '').toLowerCase();
      if ((clickedId && clickedId === optId) || (clickedText && clickedText === optText)) {
        return { type: 'option', option, fromButton: true };
      }
    }

    // Cek pilihan kategori produk (id: "cat_<category.id>")
    if (catalog && clickedId.startsWith(CATEGORY_BUTTON_PREFIX)) {
      const targetCatId = clickedId.slice(CATEGORY_BUTTON_PREFIX.length);
      const category = catalog.categories.find(
        (c) => (c.id || '').toLowerCase() === targetCatId
      );
      if (category) {
        return { type: 'category', category, fromButton: true };
      }
    }
  }

  // 2b) Teks "input kategori" juga membuka prompt input kategori
  if (normalizedText === 'input kategori') {
    return { type: 'input_category', fromButton: false };
  }

  // 3) Jika sedang berada di stage "products", angka kategori atau nama kategori persis memilih kategori produk
  if (stage === MENU_STAGE.PRODUCTS && catalog && normalizedText) {
    const category = matchCategorySelection(catalog, normalizedText);
    if (category) {
      return { type: 'category', category, fromButton: false };
    }
  }

  // 3b) Deteksi pengiriman form RFQ yang sudah diisi pelanggan
  if (plainText && isRfqFormSubmission(plainText)) {
    const rfqOption = menuConfig.options.find((opt) => opt.id === MENU_OPTION_ID.RFQ);
    if (rfqOption) {
      return { type: 'rfq_submitted', option: rfqOption, fromButton: false };
    }
  }

  // 4) Kecocokan teks / angka fallback untuk menu utama
  if (normalizedText) {
    for (const option of menuConfig.options) {
      const optText = (option.text || '').toLowerCase();
      const aliases = (option.aliases || []).map((a) => a.toLowerCase());
      // Jika sedang di stage "products", jangan sampai angka 1/2/3 bentrok dengan kategori produk
      const effectiveAliases =
        stage === MENU_STAGE.PRODUCTS ? aliases.filter((a) => !/^\d+$/.test(a)) : aliases;
      if (normalizedText === optText || effectiveAliases.includes(normalizedText)) {
        return { type: 'option', option, fromButton: false };
      }
    }
  }

  return null;
}
