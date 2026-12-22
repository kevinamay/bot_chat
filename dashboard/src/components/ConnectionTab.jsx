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

export function ConnectionTab({ botStatus, onRefresh }) {
  const [busy, setBusy] = useState(false);
  const [confirmSwitch, setConfirmSwitch] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const badge = statusBadge(botStatus?.state);

  async function handleSwitchAccount() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const res = await api.switchWaAccount();
      setNotice(res.message || 'Sesi lama dihapus. Silakan scan QR Code baru di bawah.');
      setConfirmSwitch(false);
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleReconnect() {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api.reconnectWa();
      setNotice('Menyambungkan ulang sesi WhatsApp...');
      await onRefresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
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

      <div className="grid-2">
        <div className="card">
          <div className="card-header">
            <h3>
              <Smartphone size={18} /> Status WhatsApp Admin
            </h3>
            <span className={`badge ${badge.cls}`}>
              <span className="dot" />
              {badge.label}
            </span>
          </div>

          <div className="info-list">
            <div className="info-row">
              <span>Nomor WA Aktif</span>
              <strong>{botStatus?.connectedPhone || 'Belum tertaut'}</strong>
            </div>
            <div className="info-row">
              <span>Nama Akun WA</span>
              <strong>{botStatus?.connectedName || '-'}</strong>
            </div>
            <div className="info-row">
              <span>
                <Clock size={13} style={{ verticalAlign: -2 }} /> Mode Jadwal Saat Ini
              </span>
              <span className={`badge ${botStatus?.inWorkHours ? 'success' : 'warn'}`}>
                {botStatus?.workMode || '-'} ({botStatus?.settings?.workStart || '08:00'}–
                {botStatus?.settings?.workEnd || '16:30'})
              </span>
            </div>
            <div className="info-row">
              <span>
                <Database size={13} style={{ verticalAlign: -2 }} /> Firebase Firestore
              </span>
              <span className={`badge ${botStatus?.firebaseEnabled ? 'success' : 'neutral'}`}>
                {botStatus?.firebaseEnabled
                  ? `Aktif (${botStatus.firebaseCollection})`
                  : 'Nonaktif'}
              </span>
            </div>
          </div>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-outline" onClick={onRefresh} disabled={busy}>
              <RefreshCw size={15} /> Refresh Status
            </button>
            <button className="btn btn-outline" onClick={handleReconnect} disabled={busy}>
              Sambungkan Ulang
            </button>
            <button
              className="btn btn-danger"
              onClick={() => setConfirmSwitch(true)}
              disabled={busy}
            >
              <LogOut size={15} /> Ganti / Putuskan Nomor WA
            </button>
          </div>
        </div>

        <div className="card">
          <div className="card-header">
            <h3>
              <QrCode size={18} /> Pairing & Ganti Nomor Admin
            </h3>
          </div>

          {botStatus?.state === 'qr' && botStatus.qrDataUrl ? (
            <div className="qr-box">
              <img src={botStatus.qrDataUrl} alt="WhatsApp QR Code" />
              <strong>Scan QR Code dari HP WhatsApp Admin Baru</strong>
              <p className="muted" style={{ margin: '6px 0 0', maxWidth: 320 }}>
                Buka WhatsApp → titik tiga / Pengaturan → <b>Perangkat Tertaut</b> →{' '}
                <b>Tautkan Perangkat</b> lalu arahkan kamera ke QR di atas.
              </p>
            </div>
          ) : botStatus?.state === 'connected' ? (
            <div className="qr-box">
              <CheckCircle2 size={46} color="#15803d" style={{ marginBottom: 10 }} />
              <strong>Nomor {botStatus.connectedPhone} Sudah Terhubung</strong>
              <p className="muted" style={{ margin: '6px 0 0', maxWidth: 340 }}>
                Jika ingin mengganti ke nomor WhatsApp admin lain, klik tombol{' '}
                <b>Ganti / Putuskan Nomor WA</b> di sebelah kiri — QR Code baru akan otomatis
                muncul di sini tanpa perlu hapus folder manual.
              </p>
            </div>
          ) : (
            <div className="qr-box">
              <RefreshCw size={36} color="#0f766e" style={{ marginBottom: 10 }} />
              <strong>Menyiapkan Koneksi WhatsApp...</strong>
              <p className="muted" style={{ margin: '6px 0 0' }}>
                Halaman ini otomatis memperbarui status setiap beberapa detik.
              </p>
            </div>
          )}
        </div>
      </div>

      {confirmSwitch && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Ganti Nomor WhatsApp Admin?</h3>
            <p className="muted" style={{ lineHeight: 1.55 }}>
              Sesi login nomor saat ini (<b>{botStatus?.connectedPhone || 'aktif'}</b>) akan
              diputuskan dan folder <code>auth_info/</code> dibersihkan agar bot langsung membuat{' '}
              <b>QR Code baru</b> untuk di-scan dari HP admin pengganti.
            </p>
            <div className="modal-actions">
              <button
                className="btn btn-outline"
                onClick={() => setConfirmSwitch(false)}
                disabled={busy}
              >
                Batal
              </button>
              <button className="btn btn-danger" onClick={handleSwitchAccount} disabled={busy}>
                {busy ? 'Memproses...' : 'Ya, Putuskan & Buat QR Baru'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
