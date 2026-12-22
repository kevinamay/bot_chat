import fs from 'node:fs';
import path from 'node:path';
import { getZonedParts } from './schedule.js';
import { CONTACT_STATUS, MENU_STAGE } from './constants.js';

/**
 * Menyimpan status harian (per YYYY-MM-DD sesuai timezone) secara persisten di JSON.
 * Otomatis reset saat hari berganti (00:00 WIB).
 */
export class DailyStateStore {
  constructor(filePath, timezone = 'Asia/Jakarta') {
    this.filePath = filePath;
    this.timezone = timezone;
    this.data = this._load();
  }

  _todayKey(date = new Date()) {
    return getZonedParts(date, this.timezone).dateKey;
  }

  _load() {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && parsed.contacts) {
          return parsed;
        }
      }
    } catch {
      // File korup atau belum ada -> mulai bersih
    }
    return { date: this._todayKey(), contacts: {} };
  }

  _save() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  _ensureToday(date = new Date()) {
    const today = this._todayKey(date);
    if (this.data.date !== today) {
      this.data = { date: today, contacts: {} };
      this._save();
    }
  }

  /**
   * Mengecek apakah kontak sudah ditangani hari ini (sudah dibalas bot atau sudah dibalas admin).
   */
  isHandledToday(contactKey, date = new Date()) {
    this._ensureToday(date);
    return Boolean(this.data.contacts[contactKey]);
  }

  getRecord(contactKey, date = new Date()) {
    this._ensureToday(date);
    return this.data.contacts[contactKey] || null;
  }

  markBotReplied(
    contactKey,
    mode,
    date = new Date(),
    {
      menuStage = MENU_STAGE.MAIN,
      menuSent = false,
      menuDueAt = null,
      replyJid = '',
      displayName = '',
      phoneNumber = '',
    } = {}
  ) {
    this._ensureToday(date);
    const existing = this.data.contacts[contactKey];
    // Jangan pernah menimpa status admin_paused jika admin keburu membalas in-flight
    if (existing?.status === CONTACT_STATUS.ADMIN_PAUSED) return;

    this.data.contacts[contactKey] = {
      status: CONTACT_STATUS.BOT_REPLIED,
      mode,
      menuStage,
      menuSent,
      menuDueAt,
      ...(replyJid ? { replyJid } : {}),
      ...(displayName ? { displayName } : {}),
      ...(phoneNumber ? { phoneNumber } : {}),
      updatedAt: date.toISOString(),
    };
    this._save();
  }

  markMenuSent(contactKey, date = new Date(), menuStage = MENU_STAGE.MAIN) {
    this._ensureToday(date);
    const existing = this.data.contacts[contactKey];
    if (!existing || existing.status === CONTACT_STATUS.ADMIN_PAUSED) return;
    existing.menuSent = true;
    existing.menuDueAt = null;
    existing.menuStage = menuStage;
    existing.updatedAt = date.toISOString();
    this._save();
  }

  getPendingMenuContacts(date = new Date()) {
    this._ensureToday(date);
    const pending = [];
    for (const [contactKey, record] of Object.entries(this.data.contacts)) {
      if (
        record &&
        record.status === CONTACT_STATUS.BOT_REPLIED &&
        !record.menuSent &&
        record.menuDueAt
      ) {
        pending.push({ contactKey, ...record });
      }
    }
    return pending;
  }

  setMenuStage(contactKey, menuStage, date = new Date()) {
    this._ensureToday(date);
    const existing = this.data.contacts[contactKey];
    if (!existing || existing.status === CONTACT_STATUS.ADMIN_PAUSED) return;
    existing.menuStage = menuStage;
    existing.updatedAt = date.toISOString();
    this._save();
  }

  markAdminPaused(contactKey, date = new Date()) {
    this._ensureToday(date);
    const prev = this.data.contacts[contactKey] || {};
    this.data.contacts[contactKey] = {
      ...(prev.replyJid ? { replyJid: prev.replyJid } : {}),
      ...(prev.displayName ? { displayName: prev.displayName } : {}),
      ...(prev.phoneNumber ? { phoneNumber: prev.phoneNumber } : {}),
      status: CONTACT_STATUS.ADMIN_PAUSED,
      menuDueAt: null,
      updatedAt: date.toISOString(),
    };
    this._save();
  }

  listContacts(date = new Date()) {
    this._ensureToday(date);
    return Object.entries(this.data.contacts)
      .map(([contactKey, record]) => ({ contactKey, ...record }))
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  }

  resetContact(contactKey, date = new Date()) {
    this._ensureToday(date);
    if (!this.data.contacts[contactKey]) return false;
    delete this.data.contacts[contactKey];
    this._save();
    return true;
  }
}
