import {
  BadRequestError,
  ForbiddenError,
  LockConflictError,
  NotFoundError,
} from './http-errors.js';

export { ForbiddenError, LockConflictError };

export function makeThreadId(accountId, contactKey) {
  return `${accountId || 'default'}__${contactKey}`;
}

function buildNextThreadRecord(prev, incoming) {
  return {
    threadId: incoming.threadId,
    accountId: incoming.accountId,
    accountLabel: incoming.accountLabel || prev?.accountLabel || 'WA Utama',
    contactKey: incoming.contactKey,
    replyJid: incoming.replyJid || prev?.replyJid || incoming.contactKey,
    phoneNumber: incoming.phoneNumber || prev?.phoneNumber || '',
    displayName: incoming.displayName || prev?.displayName || '',
    lastMessageText: incoming.preview || prev?.lastMessageText || '',
    lastMessageAt: incoming.timestampIso,
    lastMessageRole: incoming.senderRole,
    unreadCount:
      incoming.senderRole === 'customer'
        ? (prev?.unreadCount || 0) + 1
        : incoming.senderRole === 'admin'
          ? 0
          : prev?.unreadCount || 0,
    lockStatus: prev?.assignedTo ? 'claimed' : 'open',
    assignedTo: prev?.assignedTo || null,
    updatedAt: incoming.timestampIso,
  };
}

/**
 * Mengelola daftar percakapan (Shared Live Inbox) & kunci akses balas antar-admin di Firebase Cloud Firestore.
 * Menggunakan Firestore transaction agar 2 admin tidak bisa mengklaim chat yang sama secara bersamaan.
 */
export function createInboxStore({
  db,
  collectionName = 'wa_chat_threads',
  log = console.log,
} = {}) {
  if (!db) {
    throw new Error('Firebase Firestore (db) wajib aktif untuk Shared Live Inbox.');
  }

  const recentMessagesByThread = new Map();

  function appendRecentMessage(threadId, entry) {
    const list = recentMessagesByThread.get(threadId) || [];
    list.push(entry);
    if (list.length > 100) list.shift();
    recentMessagesByThread.set(threadId, list);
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

    appendRecentMessage(threadId, {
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
      meta: adminUsername
        ? { adminName, adminUsername, accountId, accountLabel }
        : { accountId, accountLabel },
    });

    const preview = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 180);
    const incoming = {
      threadId,
      accountId,
      accountLabel,
      contactKey,
      replyJid,
      phoneNumber,
      displayName,
      preview,
      timestampIso,
      senderRole,
    };

    try {
      const ref = db.collection(collectionName).doc(threadId);
      return await db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        const prev = snap.exists ? snap.data() : null;
        const next = buildNextThreadRecord(prev, incoming);
        tx.set(ref, next, { merge: true });
        return next;
      });
    } catch (err) {
      log(`[INBOX] Gagal memperbarui thread ${threadId}: ${err?.message || err}`);
      return null;
    }
  }

  async function listThreads({ status = '', accountId = '', assignedToId = '', search = '' } = {}) {
    const snap = await db.collection(collectionName).get();
    const items = snap.docs.map((d) => ({ threadId: d.id, ...d.data() }));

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
    const snap = await db.collection(collectionName).doc(threadId).get();
    return snap.exists ? { threadId: snap.id, ...snap.data() } : null;
  }

  function getLocalMessages(threadId) {
    return recentMessagesByThread.get(threadId) || [];
  }

  async function mutateThreadAtomically(threadId, mutator) {
    const ref = db.collection(collectionName).doc(threadId);
    return await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) {
        throw new NotFoundError('Percakapan tidak ditemukan.');
      }
      const current = { threadId: snap.id, ...snap.data() };
      const updated = mutator(current);
      tx.set(ref, updated, { merge: true });
      return updated;
    });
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
      throw new BadRequestError('Admin tujuan transfer tidak ditemukan.');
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

  async function assertAndLockForReply(threadId, user) {
    return await claimThread(threadId, user);
  }

  return {
    storageMode: 'firestore',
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
