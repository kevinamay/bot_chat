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

export async function apiRequest(path, { method = 'GET', body, token } = {}) {
  const activeToken = token ?? getStoredToken();
  const headers = {};
  if (activeToken) {
    headers.Authorization = `Bearer ${activeToken}`;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error(
      `Tidak dapat terhubung ke server bot (${API_BASE}). Pastikan backend bot sedang berjalan ("npm start").`
    );
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request gagal (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export function buildCsvExportUrl(filters = {}) {
  const params = new URLSearchParams();
  if (filters.role) params.set('role', filters.role);
  if (filters.eventType) params.set('eventType', filters.eventType);
  if (filters.dateKey) params.set('dateKey', filters.dateKey);
  if (filters.search) params.set('search', filters.search);
  const token = getStoredToken();
  if (token) params.set('token', token);
  return `${API_BASE}/api/logs/export.csv?${params.toString()}`;
}

export const api = {
  baseUrl: API_BASE,
  login: (username, password) =>
    apiRequest('/api/auth/login', { method: 'POST', body: { username, password }, token: '' }),
  me: () => apiRequest('/api/auth/me'),
  getBotStatus: () => apiRequest('/api/bot/status'),
  switchWaAccount: () => apiRequest('/api/bot/switch-account', { method: 'POST' }),
  reconnectWa: () => apiRequest('/api/bot/reconnect', { method: 'POST' }),
  getContacts: () => apiRequest('/api/contacts'),
  resetContact: (contactKey) =>
    apiRequest('/api/contacts/reset', { method: 'POST', body: { contactKey } }),
  pauseContact: (contactKey) =>
    apiRequest('/api/contacts/pause', { method: 'POST', body: { contactKey } }),
  getLogs: (filters = {}) => {
    const params = new URLSearchParams();
    params.set('limit', String(filters.limit || 200));
    if (filters.role) params.set('role', filters.role);
    if (filters.eventType) params.set('eventType', filters.eventType);
    if (filters.dateKey) params.set('dateKey', filters.dateKey);
    if (filters.search) params.set('search', filters.search);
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
