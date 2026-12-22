import { useEffect, useState, useCallback } from 'react';
import {
  MessageSquareText,
  Download,
  FileSpreadsheet,
  RefreshCw,
  Search,
  AlertCircle,
  Smartphone,
} from 'lucide-react';
import { api, downloadLogExport } from '../api.js';

function roleBadge(role) {
  if (role === 'customer') return { cls: 'info', label: 'Pelanggan' };
  if (role === 'admin') return { cls: 'warn', label: 'Admin' };
  return { cls: 'success', label: 'Bot' };
}

function formatDateTime(iso) {
  if (!iso) return '-';
  try {
    return new Date(iso).toLocaleString('id-ID', {
      dateStyle: 'short',
      timeStyle: 'short',
    });
  } catch {
    return iso;
  }
}

export function LogsTab() {
  const [logs, setLogs] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [stats, setStats] = useState({
    total: 0,
    customer: 0,
    bot: 0,
    admin: 0,
    rfq: 0,
    uniqueContacts: 0,
  });
  const [firebaseEnabled, setFirebaseEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState('');
  const [error, setError] = useState('');

  const [filters, setFilters] = useState({
    search: '',
    role: '',
    eventType: '',
    accountId: '',
    adminUsername: '',
    dateKey: '',
  });

  const loadLogs = useCallback(async (activeFilters) => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getLogs({ ...activeFilters, limit: 250 });
      setLogs(data.logs || []);
      setAccounts(data.accounts || []);
      setStats(data.stats || {});
      setFirebaseEnabled(Boolean(data.firebaseEnabled));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadLogs(filters);
  }, [loadLogs]);

  function handleFilterSubmit(e) {
    e.preventDefault();
    loadLogs(filters);
  }

  async function handleExport(format) {
    setExporting(format);
    setError('');
    try {
      await downloadLogExport(format, filters);
    } catch (err) {
      setError(err.message);
    } finally {
      setExporting('');
    }
  }

  return (
    <div>
      {!firebaseEnabled && (
        <div className="alert info">
          <AlertCircle size={16} />
          <span>
            Firebase Firestore belum aktif di <code>.env</code> (<code>FIREBASE_ENABLED=false</code>
            ). Aktifkan agar riwayat chat otomatis tercatat.
          </span>
        </div>
      )}

      {error && (
        <div className="alert error">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="stats-grid">
        <div className="stat-card">
          <div className="label">Total Log Ditampilkan</div>
          <div className="value">{stats.total || 0}</div>
        </div>
        <div className="stat-card">
          <div className="label">Chat Pelanggan</div>
          <div className="value" style={{ color: '#2563eb' }}>
            {stats.customer || 0}
          </div>
        </div>
        <div className="stat-card">
          <div className="label">Balasan Bot</div>
          <div className="value" style={{ color: '#0f766e' }}>
            {stats.bot || 0}
          </div>
        </div>
        <div className="stat-card">
          <div className="label">Balasan Admin</div>
          <div className="value" style={{ color: '#b45309' }}>
            {stats.admin || 0}
          </div>
        </div>
        <div className="stat-card">
          <div className="label">Terkait RFQ</div>
          <div className="value" style={{ color: '#7c3aed' }}>
            {stats.rfq || 0}
          </div>
        </div>
        <div className="stat-card">
          <div className="label">Kontak Unik</div>
          <div className="value">{stats.uniqueContacts || 0}</div>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <h3>
            <MessageSquareText size={18} /> Riwayat Chat & Form RFQ (Firestore)
          </h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => loadLogs(filters)}
              disabled={loading}
            >
              <RefreshCw size={14} /> Refresh
            </button>
            <button
              type="button"
              className="btn btn-outline btn-sm"
              onClick={() => handleExport('csv')}
              disabled={Boolean(exporting)}
            >
              <Download size={14} /> {exporting === 'csv' ? 'Mengunduh...' : 'Export CSV'}
            </button>
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => handleExport('xlsx')}
              disabled={Boolean(exporting)}
            >
              <FileSpreadsheet size={14} />{' '}
              {exporting === 'xlsx' ? 'Mengunduh...' : 'Export Excel (.xlsx)'}
            </button>
          </div>
        </div>

        <form className="toolbar" onSubmit={handleFilterSubmit}>
          <input
            className="input"
            type="text"
            placeholder="Cari nomor, nama, admin, atau isi pesan..."
            value={filters.search}
            onChange={(e) => setFilters((f) => ({ ...f, search: e.target.value }))}
          />
          <select
            className="select"
            value={filters.accountId}
            onChange={(e) => {
              const next = { ...filters, accountId: e.target.value };
              setFilters(next);
              loadLogs(next);
            }}
          >
            <option value="">Semua Jalur WA</option>
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.label} {acc.connectedPhone ? `(${acc.connectedPhone})` : ''}
              </option>
            ))}
          </select>
          <select
            className="select"
            value={filters.role}
            onChange={(e) => {
              const next = { ...filters, role: e.target.value };
              setFilters(next);
              loadLogs(next);
            }}
          >
            <option value="">Semua Pengirim</option>
            <option value="customer">Pelanggan</option>
            <option value="bot">Bot</option>
            <option value="admin">Admin Manual</option>
          </select>
          <input
            className="input"
            type="text"
            style={{ maxWidth: 180 }}
            placeholder="Filter nama/user admin"
            value={filters.adminUsername}
            onChange={(e) => setFilters((f) => ({ ...f, adminUsername: e.target.value }))}
          />
          <select
            className="select"
            value={filters.eventType}
            onChange={(e) => {
              const next = { ...filters, eventType: e.target.value };
              setFilters(next);
              loadLogs(next);
            }}
          >
            <option value="">Semua Event</option>
            <option value="rfq_only">Khusus Form RFQ</option>
            <option value="customer_message">Pesan Masuk Pelanggan</option>
            <option value="welcome_reply">Sambutan Awal Bot</option>
            <option value="auto_menu">Menu Otomatis (2 Menit)</option>
            <option value="menu_reply">Balasan Menu Bot</option>
            <option value="product_photo">Foto Produk</option>
            <option value="admin_reply">Balasan Admin</option>
          </select>
          <input
            className="input"
            type="date"
            style={{ maxWidth: 165 }}
            value={filters.dateKey}
            onChange={(e) => {
              const next = { ...filters, dateKey: e.target.value };
              setFilters(next);
              loadLogs(next);
            }}
          />
          <button type="submit" className="btn btn-primary btn-sm" disabled={loading}>
            <Search size={14} /> Cari
          </button>
        </form>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Waktu</th>
                <th>Jalur WA</th>
                <th>Kontak</th>
                <th>Pengirim / Admin</th>
                <th>Event</th>
                <th>Isi Pesan</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 28 }}>
                    Memuat riwayat chat dari Firestore...
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={6} style={{ textAlign: 'center', padding: 28, color: '#64748b' }}>
                    Belum ada log chat yang cocok dengan filter.
                  </td>
                </tr>
              ) : (
                logs.map((item) => {
                  const rb = roleBadge(item.senderRole);
                  const adminLabel =
                    item.adminName ||
                    item.meta?.adminName ||
                    item.adminUsername ||
                    item.meta?.adminUsername ||
                    '';
                  return (
                    <tr key={item.id}>
                      <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(item.createdAtIso)}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <span className="badge neutral">
                          <Smartphone size={11} />{' '}
                          {item.accountLabel || item.meta?.accountLabel || 'WA Utama'}
                        </span>
                      </td>
                      <td>
                        <strong>{item.displayName || item.phoneNumber || item.contactKey}</strong>
                        {item.phoneNumber && (
                          <div className="muted" style={{ fontSize: 12 }}>
                            {item.phoneNumber}
                          </div>
                        )}
                      </td>
                      <td>
                        <span className={`badge ${rb.cls}`}>{rb.label}</span>
                        {adminLabel && (
                          <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                            {adminLabel}
                            {item.adminUsername && item.adminName
                              ? ` (@${item.adminUsername})`
                              : ''}
                          </div>
                        )}
                      </td>
                      <td>
                        <code>{item.eventType || item.messageType}</code>
                      </td>
                      <td>
                        <div className="msg-text">{item.text}</div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
