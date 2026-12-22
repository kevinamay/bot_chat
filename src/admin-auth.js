import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_BOOTSTRAP_ADMIN } from './constants.js';

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const VALID_ROLES = new Set(['super_admin', 'admin']);

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(password), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const derived = crypto.scryptSync(String(password), salt, 64);
  const storedBuf = Buffer.from(keyHex, 'hex');
  if (derived.length !== storedBuf.length) return false;
  return crypto.timingSafeEqual(derived, storedBuf);
}

export function createSessionToken(user, secret, ttlMs = TOKEN_TTL_MS) {
  const payload = {
    sub: user.id,
    username: user.username,
    name: user.name,
    role: user.role,
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token, secret) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', secret).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload?.sub || !payload?.exp || Date.now() > payload.exp) return null;
    return payload;
  } catch {
    return null;
  }
}

export function resolveSessionSecret(configuredSecret, fallbackFile) {
  if (configuredSecret && configuredSecret.trim().length >= 16) {
    return configuredSecret.trim();
  }
  try {
    if (fallbackFile && fs.existsSync(fallbackFile)) {
      const existing = fs.readFileSync(fallbackFile, 'utf8').trim();
      if (existing.length >= 16) return existing;
    }
    const generated = crypto.randomBytes(32).toString('hex');
    if (fallbackFile) {
      const dir = path.dirname(fallbackFile);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(fallbackFile, generated, 'utf8');
    }
    return generated;
  } catch {
    return crypto.randomBytes(32).toString('hex');
  }
}

function sanitizeUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    username: user.username,
    name: user.name || user.username,
    role: user.role || 'admin',
    active: user.active !== false,
    createdAt: user.createdAt || null,
    updatedAt: user.updatedAt || null,
    lastLoginAt: user.lastLoginAt || null,
  };
}

function normalizeUsername(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._@-]/g, '');
}

/**
 * Penyimpanan multi-admin yang mendukung Firebase Firestore (collection `admin_users`)
 * dengan fallback otomatis ke file JSON lokal jika Firestore nonaktif.
 */
export function createAdminStore({
  db = null,
  collectionName = 'admin_users',
  fallbackFile = '',
  bootstrapUsername = DEFAULT_BOOTSTRAP_ADMIN.USERNAME,
  bootstrapPassword = DEFAULT_BOOTSTRAP_ADMIN.PASSWORD,
  log = console.log,
} = {}) {
  function readLocalUsers() {
    if (!fallbackFile || !fs.existsSync(fallbackFile)) return [];
    try {
      const raw = JSON.parse(fs.readFileSync(fallbackFile, 'utf8'));
      return Array.isArray(raw) ? raw : [];
    } catch {
      return [];
    }
  }

  function writeLocalUsers(users) {
    if (!fallbackFile) return;
    const dir = path.dirname(fallbackFile);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const tmp = `${fallbackFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(users, null, 2), 'utf8');
    fs.renameSync(tmp, fallbackFile);
  }

  async function getAllRaw() {
    if (db) {
      const snap = await db.collection(collectionName).get();
      return snap.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
    }
    return readLocalUsers();
  }

  async function saveUserRaw(user) {
    if (db) {
      const { id, ...fields } = user;
      await db.collection(collectionName).doc(id).set(fields, { merge: true });
      return;
    }
    const users = readLocalUsers();
    const idx = users.findIndex((u) => u.id === user.id);
    if (idx >= 0) {
      users[idx] = user;
    } else {
      users.push(user);
    }
    writeLocalUsers(users);
  }

  async function deleteUserRaw(id) {
    if (db) {
      await db.collection(collectionName).doc(id).delete();
      return;
    }
    const users = readLocalUsers().filter((u) => u.id !== id);
    writeLocalUsers(users);
  }

  async function ensureBootstrapAdmin() {
    const existing = await getAllRaw();
    if (existing.length > 0) return null;

    const username = normalizeUsername(bootstrapUsername) || DEFAULT_BOOTSTRAP_ADMIN.USERNAME;
    const password = String(bootstrapPassword || DEFAULT_BOOTSTRAP_ADMIN.PASSWORD);
    const nowIso = new Date().toISOString();
    const user = {
      id: crypto.randomUUID(),
      username,
      name: 'Super Admin',
      role: 'super_admin',
      active: true,
      passwordHash: hashPassword(password),
      createdAt: nowIso,
      updatedAt: nowIso,
      lastLoginAt: null,
    };
    await saveUserRaw(user);
    log(
      `[ADMIN AUTH] Akun Super Admin awal dibuat (${username}) di ${db ? `Firestore:${collectionName}` : 'file lokal'}.`
    );
    return sanitizeUser(user);
  }

  async function listAdmins() {
    const users = await getAllRaw();
    return users
      .map(sanitizeUser)
      .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));
  }

  async function getAdminById(id) {
    const users = await getAllRaw();
    const found = users.find((u) => u.id === id);
    return sanitizeUser(found);
  }

  async function authenticate(rawUsername, rawPassword) {
    const username = normalizeUsername(rawUsername);
    if (!username || !rawPassword) return null;

    const users = await getAllRaw();
    const found = users.find((u) => u.username === username);
    if (!found || found.active === false) return null;
    if (!verifyPassword(rawPassword, found.passwordHash)) return null;

    found.lastLoginAt = new Date().toISOString();
    await saveUserRaw(found);
    return sanitizeUser(found);
  }

  async function createAdmin({ username: rawUsername, name, password, role = 'admin' }) {
    const username = normalizeUsername(rawUsername);
    if (!username || username.length < 3) {
      throw new Error('Username minimal 3 karakter (huruf/angka/titik/underscore).');
    }
    if (!password || String(password).length < 6) {
      throw new Error('Password minimal 6 karakter.');
    }
    if (!VALID_ROLES.has(role)) {
      throw new Error('Role harus "super_admin" atau "admin".');
    }

    const users = await getAllRaw();
    if (users.some((u) => u.username === username)) {
      throw new Error(`Username "${username}" sudah terdaftar.`);
    }

    const nowIso = new Date().toISOString();
    const user = {
      id: crypto.randomUUID(),
      username,
      name: String(name || username).trim().slice(0, 64),
      role,
      active: true,
      passwordHash: hashPassword(password),
      createdAt: nowIso,
      updatedAt: nowIso,
      lastLoginAt: null,
    };
    await saveUserRaw(user);
    return sanitizeUser(user);
  }

  async function updateAdmin(id, patch = {}) {
    const users = await getAllRaw();
    const found = users.find((u) => u.id === id);
    if (!found) {
      throw new Error('Akun admin tidak ditemukan.');
    }

    const nextRole = patch.role !== undefined ? patch.role : found.role;
    const nextActive = patch.active !== undefined ? Boolean(patch.active) : found.active !== false;

    if (!VALID_ROLES.has(nextRole)) {
      throw new Error('Role harus "super_admin" atau "admin".');
    }

    // Lindungi agar selalu ada minimal 1 Super Admin yang aktif
    const remainingActiveSupers = users.filter((u) => {
      if (u.id === id) return nextRole === 'super_admin' && nextActive;
      return u.role === 'super_admin' && u.active !== false;
    });
    if (remainingActiveSupers.length === 0) {
      throw new Error('Harus ada minimal 1 akun Super Admin yang aktif.');
    }

    if (patch.name !== undefined) {
      found.name = String(patch.name).trim().slice(0, 64) || found.username;
    }
    found.role = nextRole;
    found.active = nextActive;

    if (patch.password !== undefined && String(patch.password).length > 0) {
      if (String(patch.password).length < 6) {
        throw new Error('Password baru minimal 6 karakter.');
      }
      found.passwordHash = hashPassword(patch.password);
    }

    found.updatedAt = new Date().toISOString();
    await saveUserRaw(found);
    return sanitizeUser(found);
  }

  async function deleteAdmin(id, actingUserId) {
    if (id === actingUserId) {
      throw new Error('Tidak dapat menghapus akun yang sedang login.');
    }
    const users = await getAllRaw();
    const found = users.find((u) => u.id === id);
    if (!found) {
      throw new Error('Akun admin tidak ditemukan.');
    }

    const remainingActiveSupers = users.filter(
      (u) => u.id !== id && u.role === 'super_admin' && u.active !== false
    );
    if (found.role === 'super_admin' && remainingActiveSupers.length === 0) {
      throw new Error('Tidak dapat menghapus satu-satunya Super Admin aktif.');
    }

    await deleteUserRaw(id);
    return true;
  }

  return {
    storageMode: db ? 'firestore' : 'local',
    ensureBootstrapAdmin,
    listAdmins,
    getAdminById,
    authenticate,
    createAdmin,
    updateAdmin,
    deleteAdmin,
  };
}
