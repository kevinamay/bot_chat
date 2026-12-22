import ExcelJS from 'exceljs';
import { BadRequestError } from '../http-errors.js';

const LOG_EXPORT_COLUMNS = [
  { key: 'createdAtIso', header: 'Waktu (ISO)', width: 24 },
  { key: 'dateKey', header: 'Tanggal', width: 13 },
  { key: 'accountLabel', header: 'Jalur WA', width: 16 },
  { key: 'phoneNumber', header: 'Nomor Kontak', width: 18 },
  { key: 'displayName', header: 'Nama Kontak', width: 20 },
  { key: 'direction', header: 'Arah', width: 11 },
  { key: 'senderRole', header: 'Pengirim', width: 12 },
  { key: 'adminName', header: 'Nama Admin', width: 18 },
  { key: 'messageType', header: 'Tipe', width: 14 },
  { key: 'eventType', header: 'Event', width: 18 },
  { key: 'text', header: 'Isi Pesan', width: 52 },
  { key: 'waMessageId', header: 'WA Message ID', width: 22 },
];

function neutralizeSpreadsheetFormula(value) {
  const str = String(value ?? '');
  // Cegah Excel menafsirkan teks berawalan =, +, -, @ (mis. form RFQ "- Nama") sebagai rumus
  return /^[=+\-@]/.test(str) ? `'${str}` : str;
}

function escapeCsvCell(value) {
  const str = neutralizeSpreadsheetFormula(String(value ?? '').replace(/\r?\n/g, ' '));
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function normalizeExportRow(item) {
  const adminLabel =
    item.adminName ||
    item.meta?.adminName ||
    item.adminUsername ||
    item.meta?.adminUsername ||
    '';
  return {
    createdAtIso: item.createdAtIso || '',
    dateKey: item.dateKey || '',
    accountLabel: item.accountLabel || item.meta?.accountLabel || 'WA Utama',
    phoneNumber: item.phoneNumber || '',
    displayName: item.displayName || '',
    direction: item.direction || '',
    senderRole: item.senderRole || '',
    adminName: adminLabel,
    messageType: item.messageType || '',
    eventType: item.eventType || '',
    text: item.text || '',
    waMessageId: item.waMessageId || '',
  };
}

export function formatLogsAsCsv(logs) {
  const header = LOG_EXPORT_COLUMNS.map((c) => c.key);
  const rows = [header.join(',')];
  for (const rawItem of logs) {
    const item = normalizeExportRow(rawItem);
    rows.push(header.map((key) => escapeCsvCell(item[key])).join(','));
  }
  // Prefix UTF-8 BOM agar Excel langsung membaca karakter Indonesia & emoji dengan benar
  return `\uFEFF${rows.join('\r\n')}`;
}

export async function formatLogsAsXlsxBuffer(logs) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'CV. Asia Plastik WA Bot';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Riwayat Chat', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  sheet.columns = LOG_EXPORT_COLUMNS.map((col) => ({
    header: col.header,
    key: col.key,
    width: col.width,
  }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF0F766E' },
  };

  for (const rawItem of logs) {
    const row = normalizeExportRow(rawItem);
    sheet.addRow({
      ...row,
      text: neutralizeSpreadsheetFormula(row.text),
      displayName: neutralizeSpreadsheetFormula(row.displayName),
      adminName: neutralizeSpreadsheetFormula(row.adminName),
    });
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  return Buffer.from(arrayBuffer);
}

function readLogQueryParams(urlObj, defaultLimit = 200) {
  return {
    limit: urlObj.searchParams.get('limit') || defaultLimit,
    role: urlObj.searchParams.get('role') || '',
    direction: urlObj.searchParams.get('direction') || '',
    eventType: urlObj.searchParams.get('eventType') || '',
    dateKey: urlObj.searchParams.get('dateKey') || '',
    accountId: urlObj.searchParams.get('accountId') || '',
    adminUsername: urlObj.searchParams.get('adminUsername') || '',
    search: urlObj.searchParams.get('search') || '',
  };
}

/**
 * Handler route status bot, multi-nomor WhatsApp, kontrol kontak harian, pengaturan bot, dan log Firestore + CSV/Excel.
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

  // --- Firestore Chat Logs & CSV/Excel Export ---
  if (req.method === 'GET' && pathname === '/api/logs') {
    const result = await chatLogger.queryChatLogs(readLogQueryParams(urlObj, 200));
    const accounts =
      typeof botController.listAccounts === 'function' ? botController.listAccounts() : [];
    sendJson(res, 200, {
      firebaseEnabled: Boolean(chatLogger.enabled),
      collectionName: chatLogger.collectionName || '',
      accounts,
      ...result,
    });
    return true;
  }

  if (req.method === 'GET' && pathname === '/api/logs/export.csv') {
    const result = await chatLogger.queryChatLogs(readLogQueryParams(urlObj, 500));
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

  if (req.method === 'GET' && pathname === '/api/logs/export.xlsx') {
    const result = await chatLogger.queryChatLogs(readLogQueryParams(urlObj, 500));
    const xlsxBuffer = await formatLogsAsXlsxBuffer(result.logs);
    const filename = `wa-chat-logs-${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.writeHead(200, {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'no-store',
    });
    res.end(xlsxBuffer);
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
