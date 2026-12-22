import { BadRequestError } from '../http-errors.js';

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

/**
 * Handler route status bot, multi-nomor WhatsApp, kontrol kontak harian, pengaturan bot, dan log Firestore + CSV.
 */
export async function handleBotRoutes(ctx) {
  const {
    req,
    res,
    urlObj,
    pathname,
    currentUser,
    botController,
    chatLogger,
    readJsonBody,
    sendJson,
    requireSuperAdmin,
    log,
  } = ctx;

  if (req.method === 'GET' && pathname === '/api/bot/status') {
    sendJson(res, 200, botController.getStatus());
    return true;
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
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/bot/reconnect') {
    const body = await readJsonBody(req);
    const accountId = body.accountId || 'default';
    log(`[API] ${currentUser.username} meminta reconnect WhatsApp (${accountId}).`);
    await botController.reconnect(accountId);
    sendJson(res, 200, { ok: true, status: botController.getStatus() });
    return true;
  }

  // --- Multi-Nomor WhatsApp Accounts ---
  if (req.method === 'GET' && pathname === '/api/wa-accounts') {
    const accounts =
      typeof botController.listAccounts === 'function' ? botController.listAccounts() : [];
    sendJson(res, 200, { accounts });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/wa-accounts') {
    requireSuperAdmin(currentUser);
    const body = await readJsonBody(req);
    const created = await botController.addAccount(body.label);
    log(`[API] ${currentUser.username} menambah nomor WA baru "${created.label}" (${created.id}).`);
    sendJson(res, 201, { account: created, accounts: botController.listAccounts() });
    return true;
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
    return true;
  }

  const waDeleteMatch = /^\/api\/wa-accounts\/([^/]+)$/.exec(pathname);
  if (waDeleteMatch && req.method === 'DELETE') {
    requireSuperAdmin(currentUser);
    const accountId = decodeURIComponent(waDeleteMatch[1]);
    await botController.removeAccount(accountId);
    log(`[API] ${currentUser.username} menghapus akun WA (${accountId}).`);
    sendJson(res, 200, { ok: true, accounts: botController.listAccounts() });
    return true;
  }

  // --- Contacts Control ---
  if (req.method === 'GET' && pathname === '/api/contacts') {
    sendJson(res, 200, { contacts: botController.listContacts() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/contacts/reset') {
    const body = await readJsonBody(req);
    if (!body.contactKey) throw new BadRequestError('contactKey wajib diisi.');
    const deleted = botController.resetContact(String(body.contactKey), body.accountId || 'default');
    sendJson(res, 200, { ok: true, deleted, contacts: botController.listContacts() });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/contacts/pause') {
    const body = await readJsonBody(req);
    if (!body.contactKey) throw new BadRequestError('contactKey wajib diisi.');
    botController.pauseContact(String(body.contactKey), body.accountId || 'default');
    sendJson(res, 200, { ok: true, contacts: botController.listContacts() });
    return true;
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
    return true;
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
    return true;
  }

  // --- Bot Settings ---
  if (req.method === 'GET' && pathname === '/api/settings') {
    sendJson(res, 200, { settings: botController.getSettings() });
    return true;
  }

  if (req.method === 'PUT' && pathname === '/api/settings') {
    requireSuperAdmin(currentUser);
    const body = await readJsonBody(req);
    const updated = botController.updateSettings(body);
    log(`[API] ${currentUser.username} memperbarui pengaturan bot.`);
    sendJson(res, 200, { ok: true, settings: updated });
    return true;
  }

  return false;
}
