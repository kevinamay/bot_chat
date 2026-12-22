import { useEffect, useState, useCallback } from 'react';
import {
  Shield,
  UserPlus,
  Trash2,
  KeyRound,
  CheckCircle2,
  AlertCircle,
  Database,
} from 'lucide-react';
import { api } from '../api.js';

export function AdminsTab({ currentUser }) {
  const [admins, setAdmins] = useState([]);
  const [storageMode, setStorageMode] = useState('firestore');
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [form, setForm] = useState({
    username: '',
    name: '',
    password: '',
    role: 'admin',
  });
  const [creating, setCreating] = useState(false);
  const [resetTarget, setResetTarget] = useState(null);
  const [newPassword, setNewPassword] = useState('');

  const loadAdmins = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await api.getAdmins();
      setAdmins(data.admins || []);
      setStorageMode(data.storageMode || 'local');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAdmins();
  }, [loadAdmins]);

  async function handleCreate(e) {
    e.preventDefault();
    setCreating(true);
    setError('');
    setNotice('');
    try {
      const res = await api.createAdmin(form);
      setNotice(`Akun admin "${res.admin.username}" berhasil ditambahkan.`);
      setForm({ username: '', name: '', password: '', role: 'admin' });
      await loadAdmins();
    } catch (err) {
      setError(err.message);
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleActive(admin) {
    setError('');
    setNotice('');
    try {
      await api.updateAdmin(admin.id, { active: !admin.active });
      setNotice(
        `Status akun "${admin.username}" diubah menjadi ${!admin.active ? 'Aktif' : 'Nonaktif'}.`
      );
      await loadAdmins();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRoleChange(admin, role) {
    setError('');
    setNotice('');
    try {
      await api.updateAdmin(admin.id, { role });
      setNotice(`Role "${admin.username}" diperbarui menjadi ${role}.`);
      await loadAdmins();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleResetPassword(e) {
    e.preventDefault();
    if (!resetTarget) return;
    setError('');
    setNotice('');
    try {
      await api.updateAdmin(resetTarget.id, { password: newPassword });
      setNotice(`Password akun "${resetTarget.username}" berhasil diperbarui.`);
      setResetTarget(null);
      setNewPassword('');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDelete(admin) {
    if (!window.confirm(`Yakin ingin menghapus akun admin "${admin.username}"?`)) return;
    setError('');
    setNotice('');
    try {
      await api.deleteAdmin(admin.id);
      setNotice(`Akun "${admin.username}" dihapus.`);
      await loadAdmins();
    } catch (err) {
      setError(err.message);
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

      <div className="card">
        <div className="card-header">
          <h3>
            <UserPlus size={18} /> Tambah Akun Admin Baru
          </h3>
          <span className="badge info">
            <Database size={12} /> Tersimpan di:{' '}
            {storageMode === 'firestore' ? 'Firebase Firestore (admin_users)' : 'File Lokal'}
          </span>
        </div>

        <form onSubmit={handleCreate}>
          <div className="grid-2">
            <div className="field">
              <label>Username</label>
              <input
                className="input"
                type="text"
                value={form.username}
                onChange={(e) => setForm({ ...form, username: e.target.value })}
                placeholder="mis. cs_rani"
                required
              />
            </div>
            <div className="field">
              <label>Nama Lengkap</label>
              <input
                className="input"
                type="text"
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                placeholder="mis. Rani (CS Asia Plastik)"
                required
              />
            </div>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Password (min. 6 karakter)</label>
              <input
                className="input"
                type="password"
                value={form.password}
                onChange={(e) => setForm({ ...form, password: e.target.value })}
                placeholder="••••••••"
                minLength={6}
                required
              />
            </div>
            <div className="field">
              <label>Hak Akses (Role)</label>
              <select
                className="select"
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value })}
              >
                <option value="admin">Admin (Pantau Chat, Kontak, & Scan QR WA)</option>
                <option value="super_admin">Super Admin (Akses Penuh + Kelola Akun Admin)</option>
              </select>
            </div>
          </div>

          <button type="submit" className="btn btn-primary" disabled={creating}>
            <UserPlus size={15} /> {creating ? 'Menambahkan...' : 'Tambah Akun Admin'}
          </button>
        </form>
      </div>

      <div className="card">
        <div className="card-header">
          <h3>
            <Shield size={18} /> Daftar Akun Admin ({admins.length})
          </h3>
        </div>

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Username & Nama</th>
                <th>Role</th>
                <th>Status</th>
                <th>Login Terakhir</th>
                <th>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={5} style={{ textAlign: 'center', padding: 24 }}>
                    Memuat daftar akun admin...
                  </td>
                </tr>
              ) : (
                admins.map((admin) => {
                  const isMe = admin.id === currentUser?.id;
                  return (
                    <tr key={admin.id}>
                      <td>
                        <strong>
                          {admin.name} {isMe && <span className="badge info">Anda</span>}
                        </strong>
                        <div className="muted" style={{ fontSize: 12 }}>
                          @{admin.username}
                        </div>
                      </td>
                      <td>
                        <select
                          className="select"
                          style={{ padding: '6px 8px', fontSize: 12 }}
                          value={admin.role}
                          onChange={(e) => handleRoleChange(admin, e.target.value)}
                          disabled={isMe}
                        >
                          <option value="super_admin">Super Admin</option>
                          <option value="admin">Admin</option>
                        </select>
                      </td>
                      <td>
                        <span className={`badge ${admin.active ? 'success' : 'danger'}`}>
                          {admin.active ? 'Aktif' : 'Nonaktif'}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>
                        {admin.lastLoginAt
                          ? new Date(admin.lastLoginAt).toLocaleString('id-ID')
                          : 'Belum pernah'}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            className="btn btn-outline btn-sm"
                            onClick={() => {
                              setResetTarget(admin);
                              setNewPassword('');
                            }}
                          >
                            <KeyRound size={13} /> Password
                          </button>
                          {!isMe && (
                            <>
                              <button
                                className="btn btn-outline btn-sm"
                                onClick={() => handleToggleActive(admin)}
                              >
                                {admin.active ? 'Nonaktifkan' : 'Aktifkan'}
                              </button>
                              <button
                                className="btn btn-danger btn-sm"
                                onClick={() => handleDelete(admin)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </>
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

      {resetTarget && (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Reset Password: @{resetTarget.username}</h3>
            <form onSubmit={handleResetPassword}>
              <div className="field" style={{ marginTop: 14 }}>
                <label>Password Baru (min. 6 karakter)</label>
                <input
                  className="input"
                  type="password"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  minLength={6}
                  required
                  autoFocus
                />
              </div>
              <div className="modal-actions">
                <button
                  type="button"
                  className="btn btn-outline"
                  onClick={() => setResetTarget(null)}
                >
                  Batal
                </button>
                <button type="submit" className="btn btn-primary">
                  Simpan Password Baru
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
