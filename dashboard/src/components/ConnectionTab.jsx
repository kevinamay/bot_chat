import { useState } from 'react';
import {
  Smartphone,
  QrCode,
  RefreshCw,
  LogOut,
  CheckCircle2,
  Database,
  Clock,
  AlertTriangle,
  PlusCircle,
  Trash2,
} from 'lucide-react';
import { api } from '../api.js';

function statusBadge(state) {
  switch (state) {
    case 'connected':
      return { cls: 'success', label: 'Terhubung' };
    case 'qr':
      return { cls: 'warn', label: 'Menunggu Scan QR' };
    case 'connecting':
      return { cls: 'info', label: 'Menyambungkan...' };
    case 'logged_out':
      return { cls: 'danger', label: 'Terputus (Logged Out)' };
    default:
      return { cls: 'neutral', label: 'Terputus' };
  }
}

export function ConnectionTab({ botStatus, currentUser, onRefresh }) {
  const isSuperAdmin = currentUser?.role === 'super_admin';
  const [busyId, setBusyId] = useState('');
  const [confirmSwitchAccount, setConfirmSwitchAccount] = useState(null);
  const [newLabel, setNewLabel] = useState('');
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const accounts =
    Array.isArray(botStatus?.accounts) && botStatus.accounts.length > 0
      ? botStatus.accounts
      : botStatus
        ? [
            {
              id: 'default',
              label: 'WA Utama',
              isDefault: true,
              state: botStatus.state,
              connectedPhone: botStatus.connectedPhone,
              connectedName: botStatus.connectedName,
              qrDataUrl: botStatus.qrDataUrl,
            },
          ]
        : [];

  async function handleAddAccount(e) {
    e.preventDefault();
    if (!newLabel.trim()) return;
    setAdding(true);
    setError('');
    setNotice('');
    try {
      const res = await api.addWaAccount(newLabel.trim());
      setNewLabel('');
      setNotice(
        `Jalur "${res.account.label}" berhasil ditambahkan! Tunggu beberapa detik hingga QR Code muncul untuk di-scan dari HP baru.`
      );
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setAdding(false);
    }
  }

  async function handleSwitchAccount() {
    if (!confirmSwitchAccount) return;
    const target = confirmSwitchAccount;
    setBusyId(target.id);
    setError('');
    setNotice('');
    try {
      await api.switchWaAccount(target.id);
      setNotice(`Sesi lama "${target.label}" dihapus. QR Code baru sedang disiapkan...`);
      setConfirmSwitchAccount(null);
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function handleReconnect(account) {
    setBusyId(account.id);
    setError('');
    setNotice('');
    try {
      await api.reconnectWa(account.id);
      setNotice(`Menyambungkan ulang "${account.label}"...`);
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId('');
    }
  }

  async function handleRemove(account) {
    if (
      !window.confirm(
        `Yakin ingin memutus & menghapus akun WhatsApp "${account.label}"? Sesi login nomor tersebut akan dihapus.`
      )
    ) {
      return;
    }
    setBusyId(account.id);
    setError('');
    setNotice('');
    try {
      await api.removeWaAccount(account.id);
      setNotice(`Akun WhatsApp "${account.label}" berhasil dihapus.`);
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId('');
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
          <AlertTriangle size={16} />
          <span>{error}</span>
        </div>
      )}

      {/* --- Global Summary + Add New WA Account --- */}
      <div className="card">
        <div className="card-header">
          <h3>
            <Smartphone size={18} /> Multi-Nomor WhatsApp ({accounts.length} Jalur)
          </h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className={`badge ${botStatus?.inWorkHours ? 'success' : 'warn'}`}>
              <Clock size={12} /> {botStatus?.workMode || '-'} (
              {botStatus?.settings?.workStart || '08:00'}–{botStatus?.settings?.workEnd || '16:30'})
            </span>
            <span className={`badge ${botStatus?.firebaseEnabled ? 'success' : 'neutral'}`}>
              <Database size={12} />{' '}
              {botStatus?.firebaseEnabled
                ? `Firestore: ${botStatus.firebaseCollection}`
                : 'Firestore Nonaktif'}
            </span>
            <button className="btn btn-outline btn-sm" onClick={onRefresh}>
              <RefreshCw size={13} /> Refresh
            </button>
          </div>
        </div>

        <p className="muted" style={{ marginTop: 0, marginBottom: 14 }}>
          Setiap nomor WhatsApp yang ditautkan di bawah ini otomatis aktif dengan bot & masuk ke{' '}
          <b>Live Inbox</b> bersama (dengan sistem kunci chat antar admin).
        </p>

        {isSuperAdmin && (
          <form
            onSubmit={handleAddAccount}
            style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}
          >
            <input
              className="input"
              style={{ maxWidth: 320 }}
              type="text"
              placeholder="Label nomor baru (mis. WA Sales 2 / WA Cabang)"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              required
            />
            <button type="submit" className="btn btn-primary" disabled={adding}>
              <PlusCircle size={15} /> {adding ? 'Menyiapkan...' : 'Tambah Nomor WA Baru'}
            </button>
          </form>
        )}
      </div>

      {/* --- Account Cards --- */}
      <div className="grid-2">
        {accounts.map((acc) => {
          const badge = statusBadge(acc.state);
          const isBusy = busyId === acc.id;
          return (
            <div key={acc.id} className="card">
              <div className="card-header">
                <h3>
                  <Smartphone size={17} /> {acc.label}{' '}
                  {acc.isDefault && <span className="badge info">Utama</span>}
                </h3>
                <span className={`badge ${badge.cls}`}>
                  <span className="dot" />
                  {badge.label}
                </span>
              </div>

              <div className="info-list">
                <div className="info-row">
                  <span>Nomor WA</span>
                  <strong>{acc.connectedPhone || 'Belum tertaut'}</strong>
                </div>
                <div className="info-row">
                  <span>Nama Akun</span>
                  <strong>{acc.connectedName || '-'}</strong>
                </div>
              </div>

              {acc.state === 'qr' && acc.qrDataUrl ? (
                <div className="qr-box" style={{ marginBottom: 16 }}>
                  <img src={acc.qrDataUrl} alt={`QR ${acc.label}`} />
                  <strong>Scan QR untuk "{acc.label}"</strong>
                  <p className="muted" style={{ margin: '6px 0 0', maxWidth: 300 }}>
                    Buka WhatsApp di HP → <b>Perangkat Tertaut</b> → <b>Tautkan Perangkat</b>.
                  </p>
                </div>
              ) : acc.state === 'connected' ? (
                <div className="qr-box" style={{ marginBottom: 16, padding: 16 }}>
                  <CheckCircle2 size={34} color="#15803d" style={{ marginBottom: 6 }} />
                  <strong>Terhubung ({acc.connectedPhone})</strong>
                  <p className="muted" style={{ margin: '4px 0 0' }}>
                    Siap menerima chat & membalas lewat Live Inbox.
                  </p>
                </div>
              ) : (
                <div className="qr-box" style={{ marginBottom: 16, padding: 16 }}>
                  <QrCode size={32} color="#0f766e" style={{ marginBottom: 6 }} />
                  <strong>Menyiapkan sesi / QR Code...</strong>
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button
                  className="btn btn-outline btn-sm"
                  onClick={() => handleReconnect(acc)}
                  disabled={isBusy}
                >
                  <RefreshCw size={13} /> Sambungkan Ulang
                </button>
                {isSuperAdmin && (
                  <button
                    className="btn btn-danger btn-sm"
                    onClick={() => setConfirmSwitchAccount(acc)}
                    disabled={isBusy}
                  >
                    <LogOut size={13} /> Ganti Nomor / QR Baru
                  </button>
                )}
                {!acc.isDefault && isSuperAdmin && (
                  <button
                    className="btn btn-outline btn-sm"
                    onClick={() => handleRemove(acc)}
                    disabled={isBusy}
                    style={{ color: '#dc2626', borderColor: '#fecaca' }}
                  >
                    <Trash2 size={13} /> Hapus Jalur
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {confirmSwitchAccount && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Ganti Nomor untuk "{confirmSwitchAccount.label}"?</h3>
            <p className="muted" style={{ lineHeight: 1.55 }}>
              Sesi login nomor saat ini (
              <b>{confirmSwitchAccount.connectedPhone || 'aktif'}</b>) akan diputuskan agar bot
              langsung membuat <b>QR Code baru</b> untuk di-scan dari HP pengganti.
            </p>
            <div className="modal-actions">
              <button
                className="btn btn-outline"
                onClick={() => setConfirmSwitchAccount(null)}
                disabled={Boolean(busyId)}
              >
                Batal
              </button>
              <button
                className="btn btn-danger"
                onClick={handleSwitchAccount}
                disabled={Boolean(busyId)}
              >
                {busyId ? 'Memproses...' : 'Ya, Putuskan & Buat QR Baru'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
