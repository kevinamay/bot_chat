import http from 'node:http';
import { URL } from 'node:url';
import { createSessionToken, verifySessionToken } from './admin-auth.js';
import { ForbiddenError, LockConflictError } from './inbox-store.js';

const MAX_BODY_BYTES = 1024 * 1024;

function parseAllowedOrigins(rawOrigin) {
  const defaults = ['http://localhost:5173', 'http://127.0.0.1:5173'];
  const configured = String(rawOrigin || '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  return new Set([...defaults, ...configured]);
}

function setCorsHeaders(req, res, allowedOrigins) {
  const origin = req.headers.origin;
  if (origin && (allowedOrigins.has('*') || allowedOrigins.has(origin))) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function escapeCsvCell(value) {
  const str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatLogsAsCsv(logs) {
  const header = [
    'createdAtIso',
    'dateKey',
    'phoneNumber',
    'displayName',
    'direction',
    'senderRole',
    'messageType',
    'eventType',
    'text',
    'waMessageId',
  ];
  const rows = [header.join(',')];
  for (const item of logs) {
    rows.push(header.map((key) => escapeCsvCell(item[key])).join(','));
  }
  // Prefix UTF-8 BOM agar Excel langsung membaca karakter Indonesia & emoji dengan benar
  return `\uFEFF${rows.join('\r\n')}`;
}

async function readJsonBody(req) {
  return await new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error('Body terlalu besar (maks 1MB).'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(new Error('Format JSON tidak valid.'));
      }
    });
    req.on('error', reject);
  });
}

function extractBearerToken(req, urlObj) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) {
    return auth.slice(7).trim();
  }
  const queryToken = urlObj.searchParams.get('token');
  return queryToken ? queryToken.trim() : '';
}

/**
 * Membuat HTTP REST API server untuk Web Admin Dashboard terpisah.
 * Mendukung multi-admin auth, multi-nomor WA (QR & switcher), Shared Live Inbox dengan kunci atomik antar-admin,
 * kontrol kontak, pengaturan bot, dan log Firestore + Export CSV.
 */
export function createApiServer({
  config,
  adminStore,
  sessionSecret,
  botController,
  chatLogger,
  inboxStore = null,
  log = console.log,
}) {
  const allowedOrigins = parseAllowedOrigins(config.apiCorsOrigin);

  async function requireAuth(req, res, urlObj) {
    const token = extractBearerToken(req, urlObj);
    const payload = verifySessionToken(token, sessionSecret);
    if (!payload) {
      sendJson(res, 401, { error: 'Sesi login tidak valid atau telah berakhir.' });
      return null;
    }
    const freshUser = await adminStore.getAdminById(payload.sub);
    if (!freshUser || freshUser.active === false) {
      sendJson(res, 401, { error: 'Akun admin tidak aktif atau sudah dihapus.' });
      return null;
    }
    return freshUser;
  }

  function requireSuperAdmin(user, res) {
    if (user.role !== 'super_admin') {
      sendJson(res, 403, { error: 'Akses ditolak. Fitur ini khusus Super Admin.' });
      return false;
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    setCorsHeaders(req, res, allowedOrigins);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    try {
      // --- Public endpoints ---
      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          ok: true,
          service: 'wa-autoreply-bot-api',
          storageMode: adminStore.storageMode,
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const user = await adminStore.authenticate(body.username, body.password);
        if (!user) {
          sendJson(res, 401, { error: 'Username atau password salah (atau akun nonaktif).' });
          return;
        }
        const token = createSessionToken(user, sessionSecret);
        sendJson(res, 200, { token, user });
        return;
      }

      // --- Authenticated endpoints ---
      const currentUser = await requireAuth(req, res, urlObj);
      if (!currentUser) return;

      if (req.method === 'GET' && pathname === '/api/auth/me') {
        sendJson(res, 200, { user: currentUser });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/bot/status') {
        sendJson(res, 200, botController.getStatus());
        return;
      }

      if (req.method === 'POST' && pathname === '/api/bot/switch-account') {
        const body = await readJsonBody(req);
        const accountId = body.accountId || 'default';
        log(`[API] ${currentUser.username} meminta ganti / putuskan nomor WA (${accountId}).`);
        await botController.switchAccount(accountId);
        sendJson(res, 200, {
          ok: true,
          message: 'Sesi nomor lama dihapus. QR Code baru sedang disiapkan...',
          status: botController.getStatus(),
        });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/bot/reconnect') {
        const body = await readJsonBody(req);
        const accountId = body.accountId || 'default';
        log(`[API] ${currentUser.username} meminta reconnect WhatsApp (${accountId}).`);
        await botController.reconnect(accountId);
        sendJson(res, 200, { ok: true, status: botController.getStatus() });
        return;
      }

      // --- Multi-Nomor WhatsApp Accounts ---
      if (req.method === 'GET' && pathname === '/api/wa-accounts') {
        const accounts =
          typeof botController.listAccounts === 'function' ? botController.listAccounts() : [];
        sendJson(res, 200, { accounts });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/wa-accounts') {
        if (!requireSuperAdmin(currentUser, res)) return;
        const body = await readJsonBody(req);
        const created = await botController.addAccount(body.label);
        log(`[API] ${currentUser.username} menambah nomor WA baru "${created.label}" (${created.id}).`);
        sendJson(res, 201, { account: created, accounts: botController.listAccounts() });
        return;
      }

      const waActionMatch = /^\/api\/wa-accounts\/([^/]+)\/(switch|reconnect)$/.exec(pathname);
      if (waActionMatch && req.method === 'POST') {
        const accountId = decodeURIComponent(waActionMatch[1]);
        const action = waActionMatch[2];
        if (action === 'switch') {
          log(`[API] ${currentUser.username} mengganti nomor WA (${accountId}).`);
          await botController.switchAccount(accountId);
        } else {
          log(`[API] ${currentUser.username} menyambungkan ulang WA (${accountId}).`);
          await botController.reconnect(accountId);
        }
        sendJson(res, 200, { ok: true, accounts: botController.listAccounts() });
        return;
      }

      const waDeleteMatch = /^\/api\/wa-accounts\/([^/]+)$/.exec(pathname);
      if (waDeleteMatch && req.method === 'DELETE') {
        if (!requireSuperAdmin(currentUser, res)) return;
        const accountId = decodeURIComponent(waDeleteMatch[1]);
        await botController.removeAccount(accountId);
        log(`[API] ${currentUser.username} menghapus akun WA (${accountId}).`);
        sendJson(res, 200, { ok: true, accounts: botController.listAccounts() });
        return;
      }

      // --- Shared Live Inbox & Atomic Admin Lock ---
      if (req.method === 'GET' && pathname === '/api/inbox') {
        if (!inboxStore) {
          sendJson(res, 200, { threads: [], activeAdmins: [], accounts: [] });
          return;
        }
        const statusFilter = urlObj.searchParams.get('status') || '';
        const accountFilter = urlObj.searchParams.get('accountId') || '';
        const assignedFilter = urlObj.searchParams.get('assignedTo') || '';
        const searchFilter = urlObj.searchParams.get('search') || '';

        const [threads, allAdmins] = await Promise.all([
          inboxStore.listThreads({
            status: statusFilter,
            accountId: accountFilter,
            assignedToId: assignedFilter === 'me' ? currentUser.id : assignedFilter,
            search: searchFilter,
          }),
          adminStore.listAdmins(),
        ]);
        const activeAdmins = allAdmins
          .filter((a) => a.active)
          .map((a) => ({ id: a.id, username: a.username, name: a.name, role: a.role }));
        const accounts =
          typeof botController.listAccounts === 'function' ? botController.listAccounts() : [];
        sendJson(res, 200, { threads, activeAdmins, accounts });
        return;
      }

      const inboxMessagesMatch = /^\/api\/inbox\/([^/]+)\/messages$/.exec(pathname);
      if (inboxMessagesMatch && req.method === 'GET') {
        if (!inboxStore) {
          sendJson(res, 404, { error: 'Inbox belum aktif.' });
          return;
        }
        const threadId = decodeURIComponent(inboxMessagesMatch[1]);
        const thread = await inboxStore.getThread(threadId);
        if (!thread) {
          sendJson(res, 404, { error: 'Percakapan tidak ditemukan.' });
          return;
        }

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
          messages.sort((a, b) => String(a.createdAtIso || '').localeCompare(String(b.createdAtIso || '')));
        }

        sendJson(res, 200, { thread, messages });
        return;
      }

      const inboxActionMatch =
        /^\/api\/inbox\/([^/]+)\/(claim|release|transfer|takeover|reply)$/.exec(pathname);
      if (inboxActionMatch && req.method === 'POST') {
        if (!inboxStore) {
          sendJson(res, 404, { error: 'Inbox belum aktif.' });
          return;
        }
        const threadId = decodeURIComponent(inboxActionMatch[1]);
        const action = inboxActionMatch[2];
        const body = await readJsonBody(req);

        if (action === 'claim') {
          const thread = await inboxStore.claimThread(threadId, currentUser);
          log(`[INBOX] ${currentUser.username} mengklaim & mengunci chat ${threadId}.`);
          sendJson(res, 200, { ok: true, thread });
          return;
        }

        if (action === 'release') {
          const thread = await inboxStore.releaseThread(threadId, currentUser);
          log(`[INBOX] ${currentUser.username} melepas kunci chat ${threadId}.`);
          sendJson(res, 200, { ok: true, thread });
          return;
        }

        if (action === 'transfer') {
          const target = await adminStore.getAdminById(String(body.targetAdminId || ''));
          if (!target || target.active === false) {
            sendJson(res, 400, { error: 'Admin tujuan transfer tidak ditemukan atau nonaktif.' });
            return;
          }
          const thread = await inboxStore.transferThread(threadId, currentUser, target);
          log(`[INBOX] ${currentUser.username} mentransfer chat ${threadId} ke ${target.username}.`);
          sendJson(res, 200, { ok: true, thread });
          return;
        }

        if (action === 'takeover') {
          const thread = await inboxStore.takeoverThread(threadId, currentUser);
          log(`[INBOX] Super Admin ${currentUser.username} mengambil alih (takeover) chat ${threadId}.`);
          sendJson(res, 200, { ok: true, thread });
          return;
        }

        if (action === 'reply') {
          const text = String(body.text || '').trim();
          if (!text) {
            sendJson(res, 400, { error: 'Pesan balasan tidak boleh kosong.' });
            return;
          }
          // Cek & kunci atomik: jika dikunci admin lain -> lempar 409 LockConflictError
          const lockedThread = await inboxStore.assertAndLockForReply(threadId, currentUser);
          const sent = await botController.sendDashboardAdminReply(lockedThread.accountId, {
            contactKey: lockedThread.contactKey,
            replyJid: lockedThread.replyJid,
            phoneNumber: lockedThread.phoneNumber,
            displayName: lockedThread.displayName,
            text,
            actingUser: currentUser,
          });
          const updatedThread = await inboxStore.getThread(threadId);
          sendJson(res, 200, { ok: true, sent, thread: updatedThread || lockedThread });
          return;
        }
      }

      // --- Contacts Control ---
      if (req.method === 'GET' && pathname === '/api/contacts') {
        sendJson(res, 200, { contacts: botController.listContacts() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/contacts/reset') {
        const body = await readJsonBody(req);
        if (!body.contactKey) {
          sendJson(res, 400, { error: 'contactKey wajib diisi.' });
          return;
        }
        const deleted = botController.resetContact(String(body.contactKey), body.accountId || 'default');
        sendJson(res, 200, { ok: true, deleted, contacts: botController.listContacts() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/contacts/pause') {
        const body = await readJsonBody(req);
        if (!body.contactKey) {
          sendJson(res, 400, { error: 'contactKey wajib diisi.' });
          return;
        }
        botController.pauseContact(String(body.contactKey), body.accountId || 'default');
        sendJson(res, 200, { ok: true, contacts: botController.listContacts() });
        return;
      }

      // --- Firestore Chat Logs & CSV Export ---
      if (req.method === 'GET' && pathname === '/api/logs') {
        const result = await chatLogger.queryChatLogs({
          limit: urlObj.searchParams.get('limit') || 200,
          role: urlObj.searchParams.get('role') || '',
          direction: urlObj.searchParams.get('direction') || '',
          eventType: urlObj.searchParams.get('eventType') || '',
          dateKey: urlObj.searchParams.get('dateKey') || '',
          search: urlObj.searchParams.get('search') || '',
        });
        sendJson(res, 200, {
          firebaseEnabled: Boolean(chatLogger.enabled),
          collectionName: chatLogger.collectionName || '',
          ...result,
        });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/logs/export.csv') {
        const result = await chatLogger.queryChatLogs({
          limit: 500,
          role: urlObj.searchParams.get('role') || '',
          direction: urlObj.searchParams.get('direction') || '',
          eventType: urlObj.searchParams.get('eventType') || '',
          dateKey: urlObj.searchParams.get('dateKey') || '',
          search: urlObj.searchParams.get('search') || '',
        });
        const csv = formatLogsAsCsv(result.logs);
        const filename = `wa-chat-logs-${new Date().toISOString().slice(0, 10)}.csv`;
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Cache-Control': 'no-store',
        });
        res.end(csv);
        return;
      }

      // --- Bot Settings ---
      if (req.method === 'GET' && pathname === '/api/settings') {
        sendJson(res, 200, { settings: botController.getSettings() });
        return;
      }

      if (req.method === 'PUT' && pathname === '/api/settings') {
        if (!requireSuperAdmin(currentUser, res)) return;
        const body = await readJsonBody(req);
        const updated = botController.updateSettings(body);
        log(`[API] ${currentUser.username} memperbarui pengaturan bot.`);
        sendJson(res, 200, { ok: true, settings: updated });
        return;
      }

      // --- Multi-Admin Management (Super Admin only) ---
      if (pathname === '/api/admins' && req.method === 'GET') {
        if (!requireSuperAdmin(currentUser, res)) return;
        const admins = await adminStore.listAdmins();
        sendJson(res, 200, { storageMode: adminStore.storageMode, admins });
        return;
      }

      if (pathname === '/api/admins' && req.method === 'POST') {
        if (!requireSuperAdmin(currentUser, res)) return;
        const body = await readJsonBody(req);
        const created = await adminStore.createAdmin(body);
        log(`[API] ${currentUser.username} menambah akun admin "${created.username}" (${created.role}).`);
        sendJson(res, 201, { admin: created });
        return;
      }

      const adminIdMatch = /^\/api\/admins\/([^/]+)$/.exec(pathname);
      if (adminIdMatch) {
        if (!requireSuperAdmin(currentUser, res)) return;
        const targetId = decodeURIComponent(adminIdMatch[1]);

        if (req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const updated = await adminStore.updateAdmin(targetId, body);
          log(`[API] ${currentUser.username} memperbarui akun admin "${updated.username}".`);
          sendJson(res, 200, { admin: updated });
          return;
        }

        if (req.method === 'DELETE') {
          await adminStore.deleteAdmin(targetId, currentUser.id);
          log(`[API] ${currentUser.username} menghapus akun admin id=${targetId}.`);
          sendJson(res, 200, { ok: true });
          return;
        }
      }

      sendJson(res, 404, { error: 'Endpoint tidak ditemukan.' });
    } catch (err) {
      if (err instanceof LockConflictError) {
        sendJson(res, 409, { error: err.message, assignedTo: err.assignedTo });
        return;
      }
      if (err instanceof ForbiddenError) {
        sendJson(res, 403, { error: err.message });
        return;
      }
      const status =
        /tidak valid|minimal|sudah terdaftar|tidak ditemukan|Harus ada|Tidak dapat|Format jam|rentang|wajib diisi|tidak bisa dihapus|Maksimal|tidak terhubung/i.test(
          err?.message || ''
        )
          ? 400
          : 500;
      sendJson(res, status, { error: err?.message || 'Terjadi kesalahan server.' });
    }
  });

  return server;
}
