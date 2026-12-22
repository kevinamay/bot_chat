import fs from 'node:fs';
import path from 'node:path';

export function makeThreadId(accountId, contactKey) {
  return `${accountId || 'default'}__${contactKey}`;
}

export class LockConflictError extends Error {
  constructor(message, assignedTo = null) {
    super(message);
    this.name = 'LockConflictError';
    this.statusCode = 409;
    this.assignedTo = assignedTo;
  }
}

export class ForbiddenError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ForbiddenError';
    this.statusCode = 403;
  }
}

/**
 * Mengelola daftar percakapan (Shared Live Inbox) & kunci akses balas antar admin (claim / lock / release / transfer / takeover).
 * Menggunakan Firestore transaction bila Firestore aktif agar 2 admin tidak bisa mengklaim chat yang sama di milidetik bersamaan,
 * dengan fallback file JSON lokal untuk mode offline & unit test.
 */
export function createInboxStore({
  db = null,
  collectionName = 'wa_chat_threads',
  fallbackFile = '',
  log = console.log,
} = {}) {
  // Buffer pesan lokal per thread agar tampilan chat tetap responsif saat Firestore nonaktif
  const localMessagesByThread = new Map();

  function readLocalThreads() {
    if (!fallbackFile || !fs.existsSync(fallbackFile)) return {};
    try {
      const parsed = JSON.parse(fs.readFileSync(fallbackFile, 'utf8'));
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeLocalThreads(mapObj) {
    if (!fallbackFile) return;
    const dir = path.dirname(fallbackFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${fallbackFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(mapObj, null, 2), 'utf8');
    fs.renameSync(tmp, fallbackFile);
  }

  function appendLocalMessage(threadId, entry) {
    const list = localMessagesByThread.get(threadId) || [];
    list.push(entry);
    if (list.length > 100) list.shift();
    localMessagesByThread.set(threadId, list);
  }

  async function recordMessage({
    accountId = 'default',
    accountLabel = 'WA Utama',
    contactKey,
    replyJid = '',
    phoneNumber = '',
    displayName = '',
    direction = 'incoming',
    senderRole = 'customer',
    eventType = '',
    text = '',
    waMessageId = '',
    timestampIso = new Date().toISOString(),
    adminName = '',
    adminUsername = '',
  }) {
    if (!contactKey) return null;
    const threadId = makeThreadId(accountId, contactKey);

    appendLocalMessage(threadId, {
      id: waMessageId || `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      accountId,
      accountLabel,
      contactKey,
      phoneNumber,
      displayName,
      direction,
      senderRole,
      eventType,
      text: String(text || '').slice(0, 4000),
      waMessageId,
      createdAtIso: timestampIso,
      meta: adminUsername ? { adminName, adminUsername, accountId, accountLabel } : { accountId, accountLabel },
    });

    const preview = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);

    try {
      if (db) {
        const ref = db.collection(collectionName).doc(threadId);
        return await db.runTransaction(async (tx) => {
          const snap = await tx.get(ref);
          const prev = snap.exists ? snap.data() : null;
          const next = {
            threadId,
            accountId,
            accountLabel: accountLabel || prev?.accountLabel || 'WA Utama',
            contactKey,
            replyJid: replyJid || prev?.replyJid || contactKey,
            phoneNumber: phoneNumber || prev?.phoneNumber || '',
            displayName: displayName || prev?.displayName || '',
            lastMessageText: preview || prev?.lastMessageText || '',
            lastMessageAt: timestampIso,
            lastMessageRole: senderRole,
            unreadCount:
              senderRole === 'customer'
                ? (prev?.unreadCount || 0) + 1
                : senderRole === 'admin'
                  ? 0
                  : prev?.unreadCount || 0,
            lockStatus: prev?.assignedTo ? 'claimed' : 'open',
            assignedTo: prev?.assignedTo || null,
            updatedAt: timestampIso,
          };
          tx.set(ref, next, { merge: true });
          return next;
        });
      }

      const mapObj = readLocalThreads();
      const prev = mapObj[threadId] || null;
      const next = {
        threadId,
        accountId,
        accountLabel: accountLabel || prev?.accountLabel || 'WA Utama',
        contactKey,
        replyJid: replyJid || prev?.replyJid || contactKey,
        phoneNumber: phoneNumber || prev?.phoneNumber || '',
        displayName: displayName || prev?.displayName || '',
        lastMessageText: preview || prev?.lastMessageText || '',
        lastMessageAt: timestampIso,
        lastMessageRole: senderRole,
        unreadCount:
          senderRole === 'customer'
            ? (prev?.unreadCount || 0) + 1
            : senderRole === 'admin'
              ? 0
              : prev?.unreadCount || 0,
        lockStatus: prev?.assignedTo ? 'claimed' : 'open',
        assignedTo: prev?.assignedTo || null,
        updatedAt: timestampIso,
      };
      mapObj[threadId] = next;
      writeLocalThreads(mapObj);
      return next;
    } catch (err) {
      log(`[INBOX] Gagal memperbarui thread ${threadId}: ${err?.message || err}`);
      return null;
    }
  }

  async function listThreads({ status = '', accountId = '', assignedToId = '', search = '' } = {}) {
    let items = [];
    if (db) {
      const snap = await db.collection(collectionName).get();
      items = snap.docs.map((d) => ({ threadId: d.id, ...d.data() }));
    } else {
      items = Object.values(readLocalThreads());
    }

    const q = String(search || '').trim().toLowerCase();
    return items
      .filter((t) => {
        if (accountId && t.accountId !== accountId) return false;
        if (status === 'open' && t.assignedTo) return false;
        if (status === 'claimed' && !t.assignedTo) return false;
        if (assignedToId && t.assignedTo?.adminId !== assignedToId) return false;
        if (q) {
          const hay = `${t.displayName} ${t.phoneNumber} ${t.contactKey} ${t.lastMessageText} ${t.accountLabel} ${t.assignedTo?.name || ''}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => String(b.lastMessageAt || '').localeCompare(String(a.lastMessageAt || '')));
  }

  async function getThread(threadId) {
    if (db) {
      const snap = await db.collection(collectionName).doc(threadId).get();
      return snap.exists ? { threadId: snap.id, ...snap.data() } : null;
    }
    return readLocalThreads()[threadId] || null;
  }

  function getLocalMessages(threadId) {
    return localMessagesByThread.get(threadId) || [];
  }

  async function mutateThreadAtomically(threadId, mutator) {
    if (db) {
      const ref = db.collection(collectionName).doc(threadId);
      return await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (!snap.exists) {
          throw new Error('Percakapan tidak ditemukan.');
        }
        const current = { threadId: snap.id, ...snap.data() };
        const updated = mutator(current);
        tx.set(ref, updated, { merge: true });
        return updated;
      });
    }

    const mapObj = readLocalThreads();
    const current = mapObj[threadId];
    if (!current) {
      throw new Error('Percakapan tidak ditemukan.');
    }
    const updated = mutator({ ...current });
    mapObj[threadId] = updated;
    writeLocalThreads(mapObj);
    return updated;
  }

  function buildAssigned(user) {
    return {
      adminId: user.id,
      username: user.username,
      name: user.name || user.username,
      claimedAt: new Date().toISOString(),
    };
  }

  async function claimThread(threadId, user) {
    return await mutateThreadAtomically(threadId, (current) => {
      if (current.assignedTo && current.assignedTo.adminId !== user.id) {
        throw new LockConflictError(
          `Chat ini sedang ditangani dan dikunci oleh ${current.assignedTo.name} (@${current.assignedTo.username}).`,
          current.assignedTo
        );
      }
      return {
        ...current,
        lockStatus: 'claimed',
        assignedTo: current.assignedTo || buildAssigned(user),
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async function releaseThread(threadId, user) {
    return await mutateThreadAtomically(threadId, (current) => {
      if (!current.assignedTo) {
        return { ...current, lockStatus: 'open' };
      }
      const isOwner = current.assignedTo.adminId === user.id;
      const isSuper = user.role === 'super_admin';
      if (!isOwner && !isSuper) {
        throw new ForbiddenError(
          `Hanya ${current.assignedTo.name} atau Super Admin yang dapat melepas kunci chat ini.`
        );
      }
      return {
        ...current,
        lockStatus: 'open',
        assignedTo: null,
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async function transferThread(threadId, user, targetAdmin) {
    if (!targetAdmin?.id) {
      throw new Error('Admin tujuan transfer tidak ditemukan.');
    }
    return await mutateThreadAtomically(threadId, (current) => {
      const isOwner = !current.assignedTo || current.assignedTo.adminId === user.id;
      const isSuper = user.role === 'super_admin';
      if (!isOwner && !isSuper) {
        throw new ForbiddenError(
          `Hanya ${current.assignedTo.name} atau Super Admin yang dapat mentransfer chat ini.`
        );
      }
      return {
        ...current,
        lockStatus: 'claimed',
        assignedTo: buildAssigned(targetAdmin),
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async function takeoverThread(threadId, user) {
    if (user.role !== 'super_admin') {
      throw new ForbiddenError('Hanya Super Admin yang dapat mengambil alih (takeover) chat.');
    }
    return await mutateThreadAtomically(threadId, (current) => ({
      ...current,
      lockStatus: 'claimed',
      assignedTo: buildAssigned(user),
      updatedAt: new Date().toISOString(),
    }));
  }

  /**
   * Memastikan admin berhak membalas thread ini. Jika thread masih terbuka, otomatis dikunci untuk admin ini.
   * Jika sedang dikunci admin lain, melempar LockConflictError (HTTP 409).
   */
  async function assertAndLockForReply(threadId, user) {
    return await claimThread(threadId, user);
  }

  return {
    storageMode: db ? 'firestore' : 'local',
    recordMessage,
    listThreads,
    getThread,
    getLocalMessages,
    claimThread,
    releaseThread,
    transferThread,
    takeoverThread,
    assertAndLockForReply,
  };
}
