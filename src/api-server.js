import http from 'node:http';
import { URL } from 'node:url';
import { createSessionToken, verifySessionToken } from './admin-auth.js';
import {
  BadRequestError,
  ForbiddenError,
  HttpError,
  NotFoundError,
  UnauthorizedError,
} from './http-errors.js';
import { handleAdminRoutes } from './routes/admin-routes.js';
import { handleInboxRoutes } from './routes/inbox-routes.js';
import { formatLogsAsCsv, formatLogsAsXlsxBuffer, handleBotRoutes } from './routes/bot-routes.js';

export { formatLogsAsCsv, formatLogsAsXlsxBuffer };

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

async function readJsonBody(req) {
  return await new Promise((resolve, reject) => {
    let total = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new BadRequestError('Body terlalu besar (maks 1MB).'));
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
        reject(new BadRequestError('Format JSON tidak valid.'));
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

function requireSuperAdmin(user) {
  if (user.role !== 'super_admin') {
    throw new ForbiddenError('Akses ditolak. Fitur ini khusus Super Admin.');
  }
}

/**
 * Membuat HTTP REST API server untuk Web Admin Dashboard terpisah.
 * Bertanggung jawab atas transport HTTP, CORS, autentikasi token sesi, pemetaan HttpError bertipe, dan delegasi ke route domain.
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
  const routeHandlers = [handleAdminRoutes, handleInboxRoutes, handleBotRoutes];

  async function requireAuth(req, urlObj) {
    const token = extractBearerToken(req, urlObj);
    const payload = verifySessionToken(token, sessionSecret);
    if (!payload) {
      throw new UnauthorizedError('Sesi login tidak valid atau telah berakhir.');
    }
    const freshUser = await adminStore.getAdminById(payload.sub);
    if (!freshUser || freshUser.active === false) {
      throw new UnauthorizedError('Akun admin tidak aktif atau sudah dihapus.');
    }
    return freshUser;
  }

  return http.createServer(async (req, res) => {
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
          throw new UnauthorizedError('Username atau password salah (atau akun nonaktif).');
        }
        const token = createSessionToken(user, sessionSecret);
        sendJson(res, 200, { token, user });
        return;
      }

      // --- Authenticated domain routes ---
      const currentUser = await requireAuth(req, urlObj);
      const ctx = {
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
        requireSuperAdmin,
        log,
      };

      for (const handler of routeHandlers) {
        if (await handler(ctx)) return;
      }

      throw new NotFoundError('Endpoint tidak ditemukan.');
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, {
          error: err.message,
          ...(err.assignedTo ? { assignedTo: err.assignedTo } : {}),
        });
        return;
      }
      sendJson(res, 500, { error: err?.message || 'Terjadi kesalahan server.' });
    }
  });
}
