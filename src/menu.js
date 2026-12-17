import fs from 'node:fs';
import { getInteractiveResponse } from '@whiskeysockets/baileys';
import { matchCategorySelection } from './catalog.js';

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

export function buildOptionReplyPayload(menuConfig, option) {
  const buttons = [];
  if (option.showBackButtons) {
    if (menuConfig.homeButton?.id && menuConfig.homeButton?.text) {
      buttons.push({
        type: 'quick_reply',
        id: menuConfig.homeButton.id,
        text: menuConfig.homeButton.text,
      });
    }
    const csOption = menuConfig.options.find(
      (opt) => opt.id === 'menu_cs' && opt.id !== option.id
    );
    if (csOption) {
      buttons.push({
        type: 'quick_reply',
        id: csOption.id,
        text: csOption.text,
      });
    }
  }

  if (buttons.length === 0) {
    return {
      interactivePayload: { text: option.reply },
      fallbackTextPayload: { text: option.reply },
    };
  }

  const interactivePayload = {
    interactive: {
      body: option.reply,
      footer:
        option.entersStage === 'products'
          ? 'Ketik angka 1–15 untuk lihat produk & foto • 0 untuk Menu Utama'
          : 'Ketuk tombol di bawah atau ketik 0 untuk Menu Utama',
      nativeFlow: {
        buttons,
      },
    },
  };

  const fallbackTextPayload = {
    text: `${option.reply}\n\n_(Ketik *0* untuk kembali ke Menu Utama)_`,
  };

  return { interactivePayload, fallbackTextPayload };
}

/**
 * Mencocokkan klik tombol interaktif atau balasan teks/angka (fallback) ke opsi menu / kategori produk.
 */
export function matchMenuSelection(menuConfig, msg, plainText = '', options = {}) {
  if (!menuConfig || !menuConfig.enabled) return null;
  const { stage = 'main', catalog = null } = options;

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
  }

  // 3) Jika sedang berada di stage "products" (daftar 15 kategori), angka 1-15 atau nama kategori memilih kategori produk!
  if (stage === 'products' && catalog && normalizedText) {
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
        stage === 'products' ? aliases.filter((a) => !/^\d+$/.test(a)) : aliases;
      if (normalizedText === optText || effectiveAliases.includes(normalizedText)) {
        return { type: 'option', option, fromButton: false };
      }
    }
  }

  return null;
}
