import dotenv from 'dotenv';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadMenuConfig } from './menu.js';
import { loadCatalog } from './catalog.js';
import { DEFAULT_BOOTSTRAP_ADMIN } from './constants.js';
import { BadRequestError } from './http-errors.js';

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
    throw new BadRequestError(`Format jam tidak valid: "${value}". Gunakan HH:MM, contoh 08:00.`);
  }
  const hours = Number.parseInt(match[1], 10);
  const minutes = Number.parseInt(match[2], 10);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) {
    throw new BadRequestError(`Jam di luar rentang 00:00-23:59: "${value}".`);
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
  const apiEnabled = parseBoolean(env.API_ENABLED, true);
  const apiPort = parsePositiveInt(env.API_PORT, 3001) || 3001;
  const apiHost = (env.API_HOST || '127.0.0.1').trim();
  const apiCorsOrigin = (env.API_CORS_ORIGIN || 'http://localhost:5173').trim();
  const firebaseAdminCollection = (env.FIREBASE_ADMIN_COLLECTION || 'admin_users').trim();
  const firebaseThreadsCollection = (env.FIREBASE_THREADS_COLLECTION || 'wa_chat_threads').trim();
  const adminSessionSecret = (env.ADMIN_SESSION_SECRET || '').trim();
  const bootstrapAdminUsername = (env.ADMIN_USERNAME || DEFAULT_BOOTSTRAP_ADMIN.USERNAME).trim();
  const bootstrapAdminPassword = (env.ADMIN_PASSWORD || DEFAULT_BOOTSTRAP_ADMIN.PASSWORD).trim();

  return {
    rootDir: ROOT_DIR,
    envFilePath: path.join(ROOT_DIR, '.env'),
    authDir: path.join(ROOT_DIR, 'auth_info'),
    stateFile: path.join(ROOT_DIR, 'data', 'daily-state.json'),
    adminUsersFallbackFile: path.join(ROOT_DIR, 'data', 'admin-users.json'),
    inboxThreadsFallbackFile: path.join(ROOT_DIR, 'data', 'chat-threads.json'),
    sessionSecretFile: path.join(ROOT_DIR, 'data', '.session-secret'),
    qrImagePath: path.join(ROOT_DIR, 'qr.png'),
    menuFile,
    menu,
    menuEnabled,
    menuDelaySeconds,
    menuDelayMs: menuDelaySeconds * 1000,
    catalogFile,
    catalog,
    maxPhotosPerCategory,
    firebaseEnabled,
    firebaseServiceAccountPath,
    firebaseServiceAccountJson,
    firebaseChatCollection,
    firebaseAdminCollection,
    firebaseThreadsCollection,
    apiEnabled,
    apiPort,
    apiHost,
    apiCorsOrigin,
    adminSessionSecret,
    bootstrapAdminUsername,
    bootstrapAdminPassword,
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

function serializeEnvValue(value) {
  return String(value ?? '').replace(/\r?\n/g, '\\n');
}

function upsertEnvKeys(envFilePath, updates) {
  if (!envFilePath) return;
  let lines = [];
  if (fs.existsSync(envFilePath)) {
    lines = fs.readFileSync(envFilePath, 'utf8').split(/\r?\n/);
  }

  const remaining = new Map(Object.entries(updates));
  const nextLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || !trimmed.includes('=')) return line;
    const eqIdx = line.indexOf('=');
    const key = line.slice(0, eqIdx).trim();
    if (remaining.has(key)) {
      const val = remaining.get(key);
      remaining.delete(key);
      return `${key}=${serializeEnvValue(val)}`;
    }
    return line;
  });

  for (const [key, val] of remaining.entries()) {
    nextLines.push(`${key}=${serializeEnvValue(val)}`);
  }

  fs.writeFileSync(envFilePath, nextLines.join('\n'), 'utf8');
}

/**
 * Memperbarui konfigurasi runtime bot dari Dashboard Admin dan menyimpannya ke file .env.
 */
export function updateBotSettings(config, patch = {}, { persistToEnv = true } = {}) {
  const envUpdates = {};

  if (patch.workDays !== undefined) {
    const rawDays = Array.isArray(patch.workDays)
      ? patch.workDays.join(',')
      : String(patch.workDays);
    const parsedDays = parseDays(rawDays);
    config.workDays = parsedDays;
    envUpdates.WORK_DAYS = [...parsedDays].sort((a, b) => a - b).join(',');
  }

  if (patch.workStart !== undefined) {
    const val = String(patch.workStart).trim();
    config.workStartMinutes = parseTimeToMinutes(val, config.workStart);
    config.workStart = val;
    envUpdates.WORK_START = val;
  }

  if (patch.workEnd !== undefined) {
    const val = String(patch.workEnd).trim();
    config.workEndMinutes = parseTimeToMinutes(val, config.workEnd);
    config.workEnd = val;
    envUpdates.WORK_END = val;
  }

  if (patch.menuDelaySeconds !== undefined) {
    const sec = parsePositiveInt(String(patch.menuDelaySeconds), config.menuDelaySeconds);
    config.menuDelaySeconds = sec;
    config.menuDelayMs = sec * 1000;
    envUpdates.MENU_DELAY_SECONDS = String(sec);
  }

  if (patch.maxPhotosPerCategory !== undefined) {
    const maxPhotos = parsePositiveInt(
      String(patch.maxPhotosPerCategory),
      config.maxPhotosPerCategory
    );
    config.maxPhotosPerCategory = maxPhotos;
    envUpdates.MAX_PHOTOS_PER_CATEGORY = String(maxPhotos);
  }

  if (patch.menuEnabled !== undefined) {
    const enabled = Boolean(patch.menuEnabled);
    config.menuEnabled = enabled;
    if (enabled) {
      const loadedMenu = loadMenuConfig(config.menuFile);
      config.menu = loadedMenu && loadedMenu.enabled !== false ? loadedMenu : null;
      config.catalog = config.menu ? loadCatalog(config.catalogFile) : null;
    } else {
      config.menu = null;
      config.catalog = null;
    }
    envUpdates.MENU_ENABLED = enabled ? 'true' : 'false';
  }

  if (patch.workHoursMessage !== undefined) {
    const msg = String(patch.workHoursMessage).trim();
    if (msg) {
      config.workHoursMessage = msg;
      envUpdates.WORK_HOURS_MESSAGE = msg;
    }
  }

  if (patch.afterHoursMessage !== undefined) {
    const msg = String(patch.afterHoursMessage).trim();
    if (msg) {
      config.afterHoursMessage = msg;
      envUpdates.AFTER_HOURS_MESSAGE = msg;
    }
  }

  if (patch.ignoreNumbers !== undefined) {
    const rawIgnore = Array.isArray(patch.ignoreNumbers)
      ? patch.ignoreNumbers.join(',')
      : String(patch.ignoreNumbers);
    config.ignoreNumbers = parseIgnoreNumbers(rawIgnore);
    envUpdates.IGNORE_NUMBERS = [...config.ignoreNumbers].join(',');
  }

  if (persistToEnv && Object.keys(envUpdates).length > 0 && config.envFilePath) {
    upsertEnvKeys(config.envFilePath, envUpdates);
  }

  return serializeBotSettings(config);
}

export function serializeBotSettings(config) {
  return {
    timezone: config.timezone,
    workDays: [...config.workDays].sort((a, b) => a - b),
    workStart: config.workStart,
    workEnd: config.workEnd,
    menuEnabled: Boolean(config.menu),
    menuDelaySeconds: config.menuDelaySeconds,
    maxPhotosPerCategory: config.maxPhotosPerCategory,
    workHoursMessage: config.workHoursMessage,
    afterHoursMessage: config.afterHoursMessage,
    ignoreNumbers: [...config.ignoreNumbers],
  };
}
