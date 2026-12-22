import fs from 'node:fs';
import { cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getZonedParts } from './schedule.js';
import { MENU_OPTION_ID } from './constants.js';
import { isRfqFormSubmission } from './menu.js';

function loadServiceAccount(config, log) {
  if (config.firebaseServiceAccountJson) {
    try {
      return JSON.parse(config.firebaseServiceAccountJson);
    } catch (err) {
      log(`[FIREBASE] FIREBASE_SERVICE_ACCOUNT_JSON tidak valid: ${err.message}`);
      return null;
    }
  }

  const keyPath = config.firebaseServiceAccountPath;
  if (!keyPath || !fs.existsSync(keyPath)) {
    log(
      `[FIREBASE] File service account belum ditemukan di "${keyPath}". Bot tetap jalan normal tanpa simpan ke Firestore.`
    );
    return null;
  }

  try {
    return JSON.parse(fs.readFileSync(keyPath, 'utf8'));
  } catch (err) {
    log(`[FIREBASE] Gagal membaca file service account (${err.message}).`);
    return null;
  }
}

export function createNoopChatLogger() {
  return {
    enabled: false,
    db: null,
    collectionName: '',
    async logChat() {},
    async queryChatLogs() {
      return { logs: [], stats: { total: 0, customer: 0, bot: 0, admin: 0, rfq: 0, uniqueContacts: 0 } };
    },
    async queryThreadMessages() {
      return [];
    },
  };
}

function normalizeLogDoc(doc) {
  const data = doc.data();
  const createdAtIso =
    data.createdAtIso ||
    (typeof data.createdAt?.toDate === 'function'
      ? data.createdAt.toDate().toISOString()
      : '');
  return {
    id: doc.id,
    accountId: data.meta?.accountId || 'default',
    accountLabel: data.meta?.accountLabel || 'WA Utama',
    adminName: data.meta?.adminName || '',
    adminUsername: data.meta?.adminUsername || '',
    contactKey: data.contactKey || '',
    phoneNumber: data.phoneNumber || '',
    displayName: data.displayName || '',
    direction: data.direction || '',
    senderRole: data.senderRole || '',
    messageType: data.messageType || '',
    eventType: data.eventType || '',
    text: data.text || '',
    waMessageId: data.waMessageId || '',
    dateKey: data.dateKey || '',
    createdAtIso,
    meta: data.meta || null,
  };
}

function isRfqLogEntry(item) {
  return (
    item.eventType === 'rfq_confirmation' ||
    item.meta?.optionId === MENU_OPTION_ID.RFQ ||
    isRfqFormSubmission(item.text)
  );
}

/**
 * Membuat logger chat dari instance Firestore `db` yang sudah ada (dipakai oleh createFirebaseChatLogger dan unit test offline).
 */
export function createFirestoreChatLoggerFromDb(db, config, { log = console.log } = {}) {
  const collectionName = config.firebaseChatCollection || 'wa_chat_logs';

  return {
    enabled: true,
    db,
    collectionName,
    async logChat(entry) {
      try {
        const now = entry.timestamp instanceof Date ? entry.timestamp : new Date();
        const { dateKey } = getZonedParts(now, config.timezone);
        const doc = {
          contactKey: entry.contactKey || '',
          phoneNumber: entry.phoneNumber || '',
          displayName: entry.displayName || '',
          direction: entry.direction || 'incoming',
          senderRole: entry.senderRole || 'customer',
          messageType: entry.messageType || 'text',
          eventType: entry.eventType || '',
          text: String(entry.text || '').slice(0, 4000),
          waMessageId: entry.waMessageId || '',
          dateKey,
          createdAt: FieldValue.serverTimestamp(),
          createdAtIso: now.toISOString(),
          ...(entry.meta ? { meta: entry.meta } : {}),
        };

        await db.collection(collectionName).add(doc);
      } catch (err) {
        log(`[FIREBASE] Gagal menyimpan log chat ke Firestore: ${err?.message || err}`);
      }
    },
    async queryChatLogs({
      limit = 200,
      role = '',
      direction = '',
      eventType = '',
      dateKey = '',
      accountId = '',
      adminUsername = '',
      search = '',
    } = {}) {
      const cappedLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
      const colRef = db.collection(collectionName);
      let snap;
      // Gunakan query where('dateKey') bila filter tanggal diisi agar log historis tidak terpotong batas global
      if (dateKey && typeof colRef.where === 'function') {
        snap = await colRef.where('dateKey', '==', dateKey).get();
      } else {
        snap = await colRef.orderBy('createdAt', 'desc').limit(cappedLimit).get();
      }

      const allDocs = snap.docs
        .map(normalizeLogDoc)
        .sort((a, b) => String(b.createdAtIso || '').localeCompare(String(a.createdAtIso || '')))
        .slice(0, cappedLimit);

      const searchLower = String(search || '').trim().toLowerCase();
      const adminFilterLower = String(adminUsername || '').trim().toLowerCase();
      const filtered = allDocs.filter((item) => {
        if (role && item.senderRole !== role) return false;
        if (direction && item.direction !== direction) return false;
        if (accountId && item.accountId !== accountId) return false;
        if (adminFilterLower) {
          const matchedAdmin =
            item.adminUsername.toLowerCase() === adminFilterLower ||
            item.adminName.toLowerCase().includes(adminFilterLower);
          if (!matchedAdmin) return false;
        }
        if (eventType === 'rfq_only') {
          if (!isRfqLogEntry(item)) return false;
        } else if (eventType && item.eventType !== eventType) {
          return false;
        }
        if (dateKey && item.dateKey !== dateKey) return false;
        if (searchLower) {
          const haystack = `${item.phoneNumber} ${item.displayName} ${item.contactKey} ${item.accountLabel} ${item.adminName} ${item.adminUsername} ${item.text} ${item.eventType}`.toLowerCase();
          if (!haystack.includes(searchLower)) return false;
        }
        return true;
      });

      const uniqueContacts = new Set(
        filtered.map((i) => i.phoneNumber || i.contactKey).filter(Boolean)
      );
      const stats = {
        total: filtered.length,
        customer: filtered.filter((i) => i.senderRole === 'customer').length,
        bot: filtered.filter((i) => i.senderRole === 'bot').length,
        admin: filtered.filter((i) => i.senderRole === 'admin').length,
        rfq: filtered.filter(isRfqLogEntry).length,
        uniqueContacts: uniqueContacts.size,
      };

      return { logs: filtered, stats };
    },
    async queryThreadMessages(contactKey, accountId = '', limit = 100) {
      if (!contactKey) return [];
      const colRef = db.collection(collectionName);
      let snap;
      // Query langsung per contactKey (indeks single-field otomatis di Firestore) agar riwayat thread lama tetap ditemukan
      if (typeof colRef.where === 'function') {
        snap = await colRef.where('contactKey', '==', contactKey).get();
      } else {
        snap = await colRef.orderBy('createdAt', 'desc').limit(400).get();
      }

      const matched = [];
      for (const doc of snap.docs) {
        const item = normalizeLogDoc(doc);
        if (item.contactKey !== contactKey) continue;
        if (accountId && item.accountId !== accountId) continue;
        matched.push(item);
      }
      matched.sort((a, b) =>
        String(a.createdAtIso || '').localeCompare(String(b.createdAtIso || ''))
      );
      return matched.slice(-limit);
    },
  };
}

/**
 * Membuat logger chat ke Firebase Cloud Firestore (non-blocking & fault-tolerant).
 * Setiap pesan masuk pelanggan, balasan bot, dan balasan manual admin dicatat ke collection Firestore.
 */
export function createFirebaseChatLogger(config, { log = console.log, db: injectedDb = null } = {}) {
  if (injectedDb) {
    return createFirestoreChatLoggerFromDb(injectedDb, config, { log });
  }

  if (!config.firebaseEnabled) {
    return createNoopChatLogger();
  }

  const serviceAccount = loadServiceAccount(config, log);
  if (!serviceAccount) {
    return createNoopChatLogger();
  }

  try {
    const app =
      getApps().length > 0
        ? getApp()
        : initializeApp({
            credential: cert(serviceAccount),
          });
    const db = getFirestore(app);
    const collectionName = config.firebaseChatCollection || 'wa_chat_logs';

    log(
      `[FIREBASE] Terhubung ke project "${serviceAccount.project_id || 'default'}" (collection: ${collectionName}).`
    );

    return createFirestoreChatLoggerFromDb(db, config, { log });
  } catch (err) {
    log(`[FIREBASE] Gagal inisialisasi Firebase Admin SDK: ${err?.message || err}`);
    return createNoopChatLogger();
  }
}
