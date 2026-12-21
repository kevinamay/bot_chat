import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMenuConfig } from './menu.js';
import { loadCatalog } from './catalog.js';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

function parseNewlines(text) {
  return (text || '').replace(/\\n/g, '\n').trim();
}

function parseDays(raw) {
  const days = (raw || '1,2,3,4,5,6')
    .split(',')
    .map((v) => Number.parseInt(v.trim(), 10))
    .filter((n) => Number.isInteger(n) && n >= 0 && n <= 6);
  return new Set(days.length > 0 ? days : [1, 2, 3, 4, 5, 6]);
}

function parseTimeToMinutes(raw, fallback) {
  const value = (raw || fallback).trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) {
    throw new Error(`Format jam tidak valid: "${value}". Gunakan HH:MM, contoh 08:00.`);
  }
  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    throw new Error(`Jam di luar rentang 00:00-23:59: "${value}".`);
  }
  return hours * 60 + minutes;
}

function parseIgnoreNumbers(raw) {
  if (!raw || !raw.trim()) return new Set();
  return new Set(
    raw
      .split(',')
      .map((item) => item.replace(/[^\d]/g, ''))
      .filter(Boolean)
  );
}

function parsePositiveInt(raw, fallback) {
  const n = Number.parseInt(raw ?? '', 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function parseBoolean(raw, fallback = true) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const val = String(raw).trim().toLowerCase();
  if (['false', '0', 'no', 'off'].includes(val)) return false;
  if (['true', '1', 'yes', 'on'].includes(val)) return true;
  return fallback;
}

export function loadConfig(env = process.env) {
  const replyDelayMinMs = parsePositiveInt(env.REPLY_DELAY_MIN_MS, 2000);
  const replyDelayMaxMs = Math.max(
    replyDelayMinMs,
    parsePositiveInt(env.REPLY_DELAY_MAX_MS, 3500)
  );
  const menuFile = env.MENU_FILE
    ? path.resolve(ROOT_DIR, env.MENU_FILE)
    : path.join(ROOT_DIR, 'menu.json');
  const catalogFile = env.CATALOG_FILE
    ? path.resolve(ROOT_DIR, env.CATALOG_FILE)
    : path.join(ROOT_DIR, 'catalog.json');
  const menuEnabled = parseBoolean(env.MENU_ENABLED, true);
  const loadedMenu = menuEnabled ? loadMenuConfig(menuFile) : null;
  const menu = loadedMenu && loadedMenu.enabled !== false ? loadedMenu : null;
  const catalog = menu ? loadCatalog(catalogFile) : null;
  const menuDelaySeconds = parsePositiveInt(env.MENU_DELAY_SECONDS, 120);
  const maxPhotosPerCategory = parsePositiveInt(env.MAX_PHOTOS_PER_CATEGORY, 0);
  const firebaseEnabled = parseBoolean(env.FIREBASE_ENABLED, false);
  const firebaseServiceAccountPath = env.FIREBASE_SERVICE_ACCOUNT_PATH
    ? path.resolve(ROOT_DIR, env.FIREBASE_SERVICE_ACCOUNT_PATH)
    : path.join(ROOT_DIR, 'firebase-service-account.json');
  const firebaseServiceAccountJson = (env.FIREBASE_SERVICE_ACCOUNT_JSON || '').trim();
  const firebaseChatCollection = (env.FIREBASE_CHAT_COLLECTION || 'wa_chat_logs').trim();

  return {
    rootDir: ROOT_DIR,
    authDir: path.join(ROOT_DIR, 'auth_info'),
    stateFile: path.join(ROOT_DIR, 'data', 'daily-state.json'),
    qrImagePath: path.join(ROOT_DIR, 'qr.png'),
    menuFile,
    menu,
    menuDelaySeconds,
    menuDelayMs: menuDelaySeconds * 1000,
    catalogFile,
    catalog,
    maxPhotosPerCategory,
    firebaseEnabled,
    firebaseServiceAccountPath,
    firebaseServiceAccountJson,
    firebaseChatCollection,
    timezone: (env.TIMEZONE || 'Asia/Jakarta').trim(),
    workDays: parseDays(env.WORK_DAYS),
    workStart: (env.WORK_START || '08:00').trim(),
    workEnd: (env.WORK_END || '16:30').trim(),
    workStartMinutes: parseTimeToMinutes(env.WORK_START, '08:00'),
    workEndMinutes: parseTimeToMinutes(env.WORK_END, '16:30'),
    replyDelayMinMs,
    replyDelayMaxMs,
    workHoursMessage:
      parseNewlines(env.WORK_HOURS_MESSAGE) ||
      'Halo! Terima kasih sudah menghubungi kami.\nMohon tunggu sesaat lagi, admin akan membalas secepatnya 🙏',
    afterHoursMessage:
      parseNewlines(env.AFTER_HOURS_MESSAGE) ||
      'Halo! Terima kasih sudah menghubungi kami.\nSaat ini kami sedang di luar jam operasional (Senin–Sabtu, 08.00–16.30 WIB).\nPesan kamu sudah masuk dan akan segera dibalas admin saat jam kerja ya 🙏',
    ignoreNumbers: parseIgnoreNumbers(env.IGNORE_NUMBERS),
    maxMessageAgeSeconds: 300,
  };
}
