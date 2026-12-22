const API_BASE = (import.meta.env.VITE_API_BASE_URL || 'http://127.0.0.1:3001').replace(/\/+$/, '');
const TOKEN_KEY = 'wa_admin_dashboard_token';

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setStoredToken(token) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export async function apiRequest(
  path,
  { method = 'GET', body, token, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = {}
) {
  const activeToken = token ?? getStoredToken();
  const headers = {};
  if (activeToken) {
    headers.Authorization = `Bearer ${activeToken}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error(
        `Permintaan ke server bot melebihi batas waktu (${Math.round(timeoutMs / 1000)} detik).`
      );
    }
    throw new Error(
      `Tidak dapat terhubung ke server bot (${API_BASE}). Pastikan backend bot sedang berjalan ("npm start").`
    );
  } finally {
    clearTimeout(timer);
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request gagal (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

function buildLogFilterParams(filters = {}) {
  const params = new URLSearchParams();
  if (filters.limit) params.set('limit', String(filters.limit));
  if (filters.role) params.set('role', filters.role);
  if (filters.eventType) params.set('eventType', filters.eventType);
  if (filters.dateKey) params.set('dateKey', filters.dateKey);
  if (filters.accountId) params.set('accountId', filters.accountId);
  if (filters.adminUsername) params.set('adminUsername', filters.adminUsername);
  if (filters.search) params.set('search', filters.search);
  return params;
}

/**
 * Mengunduh file ekspor log (csv/xlsx) secara aman memakai header Authorization: Bearer
 * tanpa menaruh token sesi di query URL.
 */
export async function downloadLogExport(format, filters = {}) {
  const ext = format === 'xlsx' ? 'xlsx' : 'csv';
  const params = buildLogFilterParams(filters);
  const token = getStoredToken();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);

  let res;
  try {
    res = await fetch(`${API_BASE}/api/logs/export.${ext}?${params.toString()}`, {
      method: 'GET',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      signal: controller.signal,
    });
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new Error('Unduh file ekspor melebihi batas waktu.');
    }
    throw new Error(`Gagal menghubungi server bot (${API_BASE}).`);
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data.error || `Gagal mengunduh ekspor (HTTP ${res.status})`);
  }

  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `wa-chat-logs-${new Date().toISOString().slice(0, 10)}.${ext}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const api = {
  baseUrl: API_BASE,
  login: (username, password) =>
    apiRequest('/api/auth/login', { method: 'POST', body: { username, password }, token: '' }),
  me: () => apiRequest('/api/auth/me'),
  getBotStatus: () => apiRequest('/api/bot/status'),
  switchWaAccount: (accountId = 'default') =>
    apiRequest(`/api/wa-accounts/${encodeURIComponent(accountId)}/switch`, { method: 'POST' }),
  reconnectWa: (accountId = 'default') =>
    apiRequest(`/api/wa-accounts/${encodeURIComponent(accountId)}/reconnect`, { method: 'POST' }),
  getWaAccounts: () => apiRequest('/api/wa-accounts'),
  addWaAccount: (label) => apiRequest('/api/wa-accounts', { method: 'POST', body: { label } }),
  removeWaAccount: (accountId) =>
    apiRequest(`/api/wa-accounts/${encodeURIComponent(accountId)}`, { method: 'DELETE' }),
  getInbox: (filters = {}) => {
    const params = new URLSearchParams();
    if (filters.status) params.set('status', filters.status);
    if (filters.accountId) params.set('accountId', filters.accountId);
    if (filters.assignedTo) params.set('assignedTo', filters.assignedTo);
    if (filters.search) params.set('search', filters.search);
    return apiRequest(`/api/inbox?${params.toString()}`);
  },
  getThreadMessages: (threadId) =>
    apiRequest(`/api/inbox/${encodeURIComponent(threadId)}/messages`),
  claimThread: (threadId) =>
    apiRequest(`/api/inbox/${encodeURIComponent(threadId)}/claim`, { method: 'POST' }),
  releaseThread: (threadId) =>
    apiRequest(`/api/inbox/${encodeURIComponent(threadId)}/release`, { method: 'POST' }),
  transferThread: (threadId, targetAdminId) =>
    apiRequest(`/api/inbox/${encodeURIComponent(threadId)}/transfer`, {
      method: 'POST',
      body: { targetAdminId },
    }),
  takeoverThread: (threadId) =>
    apiRequest(`/api/inbox/${encodeURIComponent(threadId)}/takeover`, { method: 'POST' }),
  replyThread: (threadId, text) =>
    apiRequest(`/api/inbox/${encodeURIComponent(threadId)}/reply`, {
      method: 'POST',
      body: { text },
    }),
  getContacts: () => apiRequest('/api/contacts'),
  resetContact: (contactKey, accountId = 'default') =>
    apiRequest('/api/contacts/reset', { method: 'POST', body: { contactKey, accountId } }),
  getLogs: (filters = {}) => {
    const params = buildLogFilterParams({ ...filters, limit: filters.limit || 250 });
    return apiRequest(`/api/logs?${params.toString()}`);
  },
  getSettings: () => apiRequest('/api/settings'),
  updateSettings: (patch) => apiRequest('/api/settings', { method: 'PUT', body: patch }),
  getAdmins: () => apiRequest('/api/admins'),
  createAdmin: (payload) => apiRequest('/api/admins', { method: 'POST', body: payload }),
  updateAdmin: (id, patch) =>
    apiRequest(`/api/admins/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deleteAdmin: (id) =>
    apiRequest(`/api/admins/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};
