import { BadRequestError, NotFoundError } from '../http-errors.js';

/**
 * Handler route Shared Live Inbox & kunci chat atomik antar-admin (claim, release, transfer, takeover, reply).
 */
export async function handleInboxRoutes(ctx) {
  const {
    req,
    res,
    urlObj,
    pathname,
    currentUser,
    adminStore,
    botController,
    chatLogger,
    inboxStore,
    readJsonBody,
    sendJson,
    log,
  } = ctx;

  if (req.method === 'GET' && pathname === '/api/inbox') {
    if (!inboxStore) {
      sendJson(res, 200, { threads: [], activeAdmins: [], accounts: [] });
      return true;
    }
    const statusFilter = urlObj.searchParams.get('status') || '';
    const accountFilter = urlObj.searchParams.get('accountId') || '';
    const assignedFilter = urlObj.searchParams.get('assignedTo') || '';
    const searchFilter = urlObj.searchParams.get('search') || '';

    const [threads, allThreads, allAdmins] = await Promise.all([
      inboxStore.listThreads({
        status: statusFilter,
        accountId: accountFilter,
        assignedToId: assignedFilter === 'me' ? currentUser.id : assignedFilter,
        search: searchFilter,
      }),
      inboxStore.listThreads({ accountId: accountFilter }),
      adminStore.listAdmins(),
    ]);
    const activeAdmins = allAdmins
      .filter((a) => a.active)
      .map((a) => ({ id: a.id, username: a.username, name: a.name, role: a.role }));
    const accounts =
      typeof botController.listAccounts === 'function' ? botController.listAccounts() : [];
    sendJson(res, 200, { threads, totalCount: allThreads.length, activeAdmins, accounts });
    return true;
  }

  const inboxMessagesMatch = /^\/api\/inbox\/([^/]+)\/messages$/.exec(pathname);
  if (inboxMessagesMatch && req.method === 'GET') {
    if (!inboxStore) throw new NotFoundError('Inbox belum aktif.');
    const threadId = decodeURIComponent(inboxMessagesMatch[1]);
    const thread = await inboxStore.getThread(threadId);
    if (!thread) throw new NotFoundError('Percakapan tidak ditemukan.');

    let messages = [];
    if (chatLogger?.enabled && typeof chatLogger.queryThreadMessages === 'function') {
      messages = await chatLogger.queryThreadMessages(thread.contactKey, thread.accountId, 120);
    }
    const localMsgs = inboxStore.getLocalMessages(threadId);
    if (messages.length === 0) {
      messages = localMsgs;
    } else if (localMsgs.length > 0) {
      const seenIds = new Set(messages.map((m) => m.waMessageId || m.id).filter(Boolean));
      for (const lm of localMsgs) {
        const key = lm.waMessageId || lm.id;
        if (!seenIds.has(key)) messages.push(lm);
      }
      messages.sort((a, b) =>
        String(a.createdAtIso || '').localeCompare(String(b.createdAtIso || ''))
      );
    }

    sendJson(res, 200, { thread, messages });
    return true;
  }

  const inboxActionMatch =
    /^\/api\/inbox\/([^/]+)\/(claim|release|transfer|takeover|reply)$/.exec(pathname);
  if (inboxActionMatch && req.method === 'POST') {
    if (!inboxStore) throw new NotFoundError('Inbox belum aktif.');
    const threadId = decodeURIComponent(inboxActionMatch[1]);
    const action = inboxActionMatch[2];
    const body = await readJsonBody(req);

    if (action === 'claim') {
      const thread = await inboxStore.claimThread(threadId, currentUser);
      log(`[INBOX] ${currentUser.username} mengklaim & mengunci chat ${threadId}.`);
      sendJson(res, 200, { ok: true, thread });
      return true;
    }

    if (action === 'release') {
      const thread = await inboxStore.releaseThread(threadId, currentUser);
      log(`[INBOX] ${currentUser.username} melepas kunci chat ${threadId}.`);
      sendJson(res, 200, { ok: true, thread });
      return true;
    }

    if (action === 'transfer') {
      const target = await adminStore.getAdminById(String(body.targetAdminId || ''));
      if (!target || target.active === false) {
        throw new BadRequestError('Admin tujuan transfer tidak ditemukan atau nonaktif.');
      }
      const thread = await inboxStore.transferThread(threadId, currentUser, target);
      log(`[INBOX] ${currentUser.username} mentransfer chat ${threadId} ke ${target.username}.`);
      sendJson(res, 200, { ok: true, thread });
      return true;
    }

    if (action === 'takeover') {
      const thread = await inboxStore.takeoverThread(threadId, currentUser);
      log(`[INBOX] Super Admin ${currentUser.username} mengambil alih (takeover) chat ${threadId}.`);
      sendJson(res, 200, { ok: true, thread });
      return true;
    }

    if (action === 'reply') {
      const text = String(body.text || '').trim();
      if (!text) throw new BadRequestError('Pesan balasan tidak boleh kosong.');

      // Cek & kunci atomik: jika dikunci admin lain -> lempar 409 LockConflictError
      const { thread: lockedThread, wasNewlyClaimed } = await inboxStore.assertAndLockForReply(
        threadId,
        currentUser
      );
      let sent;
      try {
        sent = await botController.sendDashboardAdminReply(lockedThread.accountId, {
          contactKey: lockedThread.contactKey,
          replyJid: lockedThread.replyJid,
          phoneNumber: lockedThread.phoneNumber,
          displayName: lockedThread.displayName,
          text,
          actingUser: currentUser,
        });
      } catch (sendErr) {
        // Rollback kunci bila baru diklaim pada request ini tetapi pengiriman WA gagal
        if (wasNewlyClaimed) {
          await inboxStore.releaseThread(threadId, currentUser).catch(() => {});
        }
        throw sendErr;
      }
      const updatedThread = await inboxStore.getThread(threadId);
      sendJson(res, 200, { ok: true, sent, thread: updatedThread || lockedThread });
      return true;
    }
  }

  return false;
}
