import fs from 'node:fs';
import { cert, getApp, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { getZonedParts } from './schedule.js';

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
    async logChat() {},
  };
}

/**
 * Membuat logger chat ke Firebase Cloud Firestore (non-blocking & fault-tolerant).
 * Setiap pesan masuk pelanggan, balasan bot, dan balasan manual admin dicatat ke collection Firestore.
 */
export function createFirebaseChatLogger(config, { log = console.log } = {}) {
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

    return {
      enabled: true,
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
    };
  } catch (err) {
    log(`[FIREBASE] Gagal inisialisasi Firebase Admin SDK: ${err?.message || err}`);
    return createNoopChatLogger();
  }
}
