import { useEffect, useState, useCallback } from 'react';
import {
  Users,
  SlidersHorizontal,
  RotateCcw,
  PauseCircle,
  Save,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { api } from '../api.js';

const DAY_LABELS = [
  { id: 1, label: 'Sen' },
  { id: 2, label: 'Sel' },
  { id: 3, label: 'Rab' },
  { id: 4, label: 'Kam' },
  { id: 5, label: 'Jum' },
  { id: 6, label: 'Sab' },
  { id: 0, label: 'Min' },
];

export function ContactsSettingsTab({ currentUser, onBotStatusChange }) {
  const isSuperAdmin = currentUser?.role === 'super_admin';
  const [contacts, setContacts] = useState([]);
  const [settings, setSettings] = useState(null);
  const [ignoreText, setIgnoreText] = useState('');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [cRes, sRes] = await Promise.all([api.getContacts(), api.getSettings()]);
      setContacts(cRes.contacts || []);
      setSettings(sRes.settings);
      setIgnoreText((sRes.settings?.ignoreNumbers || []).join(', '));
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  async function handleResetContact(contactKey, accountId) {
    setError('');
    setNotice('');
    try {
      const res = await api.resetContact(contactKey, accountId);
      setContacts(res.contacts || []);
      setNotice(`Kontak ${contactKey} di-reset — bot akan membalas lagi saat pelanggan chat.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handlePauseContact(contactKey, accountId) {
    setError('');
    setNotice('');
    try {
      const res = await api.pauseContact(contactKey, accountId);
      setContacts(res.contacts || []);
      setNotice(`Bot di-pause manual untuk ${contactKey} sampai jam 00:00.`);
    } catch (err) {
      setError(err.message);
    }
  }

  function toggleWorkDay(dayId) {
    if (!isSuperAdmin || !settings) return;
    const set = new Set(settings.workDays || []);
    if (set.has(dayId)) {
      if (set.size > 1) set.delete(dayId);
    } else {
      set.add(dayId);
    }
    setSettings({ ...settings, workDays: [...set] });
  }

  async function handleSaveSettings(e) {
    e.preventDefault();
    if (!isSuperAdmin || !settings) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const res = await api.updateSettings({
        ...settings,
        ignoreNumbers: ignoreText,
      });
      setSettings(res.settings);
      setIgnoreText((res.settings.ignoreNumbers || []).join(', '));
      setNotice('Pengaturan bot berhasil disimpan dan langsung berlaku (tanpa restart)!');
      if (onBotStatusChange) onBotStatusChange();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      {notice && (
        <div className="alert success">
          <CheckCircle2 size={16} />
          <span>{notice}</span>
        </div>
      )}
      {error && (
        <div className="alert error">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}

      {/* --- Section 1: Daily Contacts & Auto-Pause Control --- */}
      <div className="card">
        <div className="card-header">
          <h3>
            <Users size={18} /> Kontrol Kontak Hari Ini (Auto-Pause & Reset Bot)
          </h3>
          <button className="btn btn-outline btn-sm" onClick={loadAll} disabled={loading}>
            <RefreshCw size={14} /> Refresh
          </button>
        </div>

        <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
          Jika admin sudah membalas manual (<code>admin_paused</code>) lalu ingin bot aktif lagi
          untuk nomor tersebut hari ini, klik <b>Aktifkan Bot Lagi</b>.
        </p>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Kontak</th>
                <th>Status</th>
                <th>Tahap Menu</th>
                <th>Diperbarui</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {contacts.length === 0 ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 24, color: '#64748b' }}>
                    Belum ada kontak yang ditangani bot hari ini.
                  </td>
                </tr>
              ) : (
                contacts.map((c) => {
                  const isPaused = c.status === 'admin_paused';
                  return (
                    <tr key={`${c.accountId || 'default'}-${c.contactKey}`}>
                      <td>
                        <strong>{c.displayName || c.phoneNumber || c.contactKey}</strong>
                        <div className="muted" style={{ fontSize: 12 }}>
                          {c.phoneNumber || c.contactKey}{' '}
                          {c.accountLabel ? `• ${c.accountLabel}` : ''}
                        </div>
                      </td>
                      <td>
                        <span className={`badge ${isPaused ? 'warn' : 'success'}`}>
                          {isPaused ? 'Auto-Pause Admin' : 'Ditangani Bot'}
                        </span>
                      </td>
                      <td>
                        <code>{isPaused ? '-' : c.menuSent ? c.menuStage : 'menunggu_menu'}</code>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {c.updatedAt
                          ? new Date(c.updatedAt).toLocaleTimeString('id-ID')
                          : '-'}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            className="btn btn-outline btn-sm"
                            onClick={() => handleResetContact(c.contactKey, c.accountId)}
                          >
                            <RotateCcw size={13} /> Aktifkan Bot Lagi
                          </button>
                          {!isPaused && (
                            <button
                              className="btn btn-outline btn-sm"
                              onClick={() => handlePauseContact(c.contactKey, c.accountId)}
                            >
                              <PauseCircle size={13} /> Pause Bot
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* --- Section 2: Bot Settings --- */}
      {settings && (
        <div className="card">
          <div className="card-header">
            <h3>
              <SlidersHorizontal size={18} /> Pengaturan Jadwal & Menu Bot
            </h3>
            {!isSuperAdmin && <span className="badge neutral">Hanya Baca (Khusus Super Admin)</span>}
          </div>

          <form onSubmit={handleSaveSettings}>
            <div className="field">
              <label>Hari Operasional</label>
              <div className="day-chips">
                {DAY_LABELS.map((day) => {
                  const active = (settings.workDays || []).includes(day.id);
                  return (
                    <button
                      type="button"
                      key={day.id}
                      className={`day-chip ${active ? 'active' : ''}`}
                      onClick={() => toggleWorkDay(day.id)}
                      disabled={!isSuperAdmin}
                    >
                      {day.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Jam Buka (HH:MM)</label>
                <input
                  className="input"
                  type="time"
                  value={settings.workStart}
                  onChange={(e) => setSettings({ ...settings, workStart: e.target.value })}
                  disabled={!isSuperAdmin}
                />
              </div>
              <div className="field">
                <label>Jam Tutup (HH:MM)</label>
                <input
                  className="input"
                  type="time"
                  value={settings.workEnd}
                  onChange={(e) => setSettings({ ...settings, workEnd: e.target.value })}
                  disabled={!isSuperAdmin}
                />
              </div>
            </div>

            <div className="grid-2">
              <div className="field">
                <label>Jeda Menu Interaktif Otomatis (detik)</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={3600}
                  value={settings.menuDelaySeconds}
                  onChange={(e) =>
                    setSettings({ ...settings, menuDelaySeconds: Number(e.target.value) })
                  }
                  disabled={!isSuperAdmin}
                />
              </div>
              <div className="field">
                <label>Maksimal Foto per Kategori (0 = Kirim Semua)</label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={50}
                  value={settings.maxPhotosPerCategory}
                  onChange={(e) =>
                    setSettings({ ...settings, maxPhotosPerCategory: Number(e.target.value) })
                  }
                  disabled={!isSuperAdmin}
                />
              </div>
            </div>

            <div className="field">
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(settings.menuEnabled)}
                  onChange={(e) => setSettings({ ...settings, menuEnabled: e.target.checked })}
                  disabled={!isSuperAdmin}
                />
                Aktifkan Menu Tombol Interaktif (Tahap 2)
              </label>
            </div>

            <div className="field">
              <label>Pesan Sambutan Jam Kerja (Tahap 1)</label>
              <textarea
                className="textarea"
                value={settings.workHoursMessage}
                onChange={(e) => setSettings({ ...settings, workHoursMessage: e.target.value })}
                disabled={!isSuperAdmin}
              />
            </div>

            <div className="field">
              <label>Pesan Sambutan Luar Jam Kerja</label>
              <textarea
                className="textarea"
                value={settings.afterHoursMessage}
                onChange={(e) => setSettings({ ...settings, afterHoursMessage: e.target.value })}
                disabled={!isSuperAdmin}
              />
            </div>

            <div className="field">
              <label>Nomor Pengecualian (pisahkan koma, contoh: 62812xxx, 62857xxx)</label>
              <input
                className="input"
                type="text"
                value={ignoreText}
                onChange={(e) => setIgnoreText(e.target.value)}
                placeholder="Kosongkan agar bot membalas semua chat pribadi"
                disabled={!isSuperAdmin}
              />
            </div>

            {isSuperAdmin && (
              <button type="submit" className="btn btn-primary" disabled={saving}>
                <Save size={15} /> {saving ? 'Menyimpan...' : 'Simpan Pengaturan Bot'}
              </button>
            )}
          </form>
        </div>
      )}
    </div>
  );
}
