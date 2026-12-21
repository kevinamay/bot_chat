import fs from 'node:fs';
import { getInteractiveResponse } from '@whiskeysockets/baileys';
import { matchCategorySelection } from './catalog.js';
import { CATEGORY_BUTTON_PREFIX, MENU_OPTION_ID, MENU_STAGE } from './constants.js';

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

export function buildWelcomeMenuPayload(menuConfig, { inWorkHours, displayName = '' }) {
  const greeting = formatGreeting(menuConfig, displayName);
  const intro = inWorkHours
    ? menuConfig.workHoursIntro
    : menuConfig.afterHoursIntro || menuConfig.workHoursIntro;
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

export function buildOptionReplyPayload(option) {
  return { text: option.reply };
}

const CATEGORY_SHORT_LABELS = Object.freeze({
  'blok-lalu-lintas': 'Blok Lalu Lintas',
  'beragam-kemasan-pet': 'Kemasan PET',
  'jerigen-chemical-hdpe': 'Jerigen Chemical',
  'kaleng-pail-plastik': 'Kaleng & Pail',
  'perikanan-dan-kelautan': 'Perikanan & Kelautan',
});

function formatCategoryButtonText(category) {
  const shortName = CATEGORY_SHORT_LABELS[category.id] || category.name;
  return `${category.number}. ${shortName}`.slice(0, 25);
}

/**
 * Membangun pesan tombol quick_reply kategori produk (dipecah maks 8 tombol per bubble
 * agar mematuhi batas WhatsApp MAX_QUICK_REPLY_BUTTONS = 10).
 */
export function buildProductsMenuPayloads(menuConfig, option, catalog) {
  const categories = catalog?.categories || [];
  if (categories.length === 0) {
    return [{ interactivePayload: { text: option.reply }, fallbackTextPayload: { text: option.reply } }];
  }

  const maxPerBubble = 8;
  const chunks = [];
  for (let i = 0; i < categories.length; i += maxPerBubble) {
    chunks.push(categories.slice(i, i + maxPerBubble));
  }

  const homeId = menuConfig?.homeButton?.id || MENU_OPTION_ID.HOME;
  const homeText = menuConfig?.homeButton?.text || 'Menu Utama';

  return chunks.map((chunk, chunkIdx) => {
    const isFirst = chunkIdx === 0;
    const isLast = chunkIdx === chunks.length - 1;
    const firstNum = chunk[0].number;
    const lastNum = chunk[chunk.length - 1].number;

    const buttons = chunk.map((cat) => ({
      type: 'quick_reply',
      id: `${CATEGORY_BUTTON_PREFIX}${cat.id}`,
      text: formatCategoryButtonText(cat),
    }));

    if (isLast) {
      buttons.push({
        type: 'quick_reply',
        id: homeId,
        text: homeText,
      });
    }

    const body = isFirst
      ? option.reply
      : `📦 *Pilih Kategori Produk (${firstNum} – ${lastNum}):*`;
    const footer = isFirst && !isLast
      ? `Kategori ${firstNum}–${lastNum} (kategori lainnya di pesan bawah)`
      : `Ketuk tombol kategori atau ketik angka 1–${categories.length}`;

    return {
      interactivePayload: {
        interactive: {
          body,
          footer,
          nativeFlow: { buttons },
        },
      },
      fallbackTextPayload: isFirst
        ? {
            text: `${option.reply}\n\n_(Balas dengan angka *1–${categories.length}* atau ketik *0* untuk Menu Utama)_`,
          }
        : null,
    };
  });
}

/**
 * Mencocokkan klik tombol interaktif atau balasan teks/angka (fallback) ke opsi menu / kategori produk.
 */
export function matchMenuSelection(menuConfig, msg, plainText = '', options = {}) {
  if (!menuConfig || !menuConfig.enabled) return null;
  const { stage = MENU_STAGE.MAIN, catalog = null } = options;

  const interactiveRes = getInteractiveResponse(msg);
  const clickedId = (interactiveRes?.id || '').trim().toLowerCase();
  const clickedText = (interactiveRes?.text || '').trim().toLowerCase();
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
    for (const option of menuConfig.options) {
      const optId = (option.id || '').toLowerCase();
      const optText = (option.text || '').toLowerCase();
      if ((clickedId && clickedId === optId) || (clickedText && clickedText === optText)) {
        return { type: 'option', option, fromButton: true };
      }
    }

    // Cek klik tombol kategori produk (id: "cat_<category.id>")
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

  // 3) Jika sedang berada di stage "products", angka kategori atau nama kategori persis memilih kategori produk
  if (stage === MENU_STAGE.PRODUCTS && catalog && normalizedText) {
    const category = matchCategorySelection(catalog, normalizedText);
    if (category) {
      return { type: 'category', category, fromButton: false };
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
