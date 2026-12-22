import { useState } from 'react';
import { ShieldCheck, Eye, EyeOff, AlertCircle } from 'lucide-react';
import { api, setStoredToken } from '../api.js';

export function LoginView({ onLoggedIn }) {
  const [username, setUsername] = useState('superadmin');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function handleSubmit(e) {
    e.preventDefault();
    setError('');
    setLoading(true);
    try {
      const data = await api.login(username.trim(), password);
      setStoredToken(data.token);
      onLoggedIn(data.user);
    } catch (err) {
      setError(err.message || 'Gagal login.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="login-shell">
      <div className="login-card">
        <div className="brand-mark">
          <ShieldCheck size={26} />
        </div>
        <h1>Admin Dashboard</h1>
        <p className="sub">
          CV. Asia Plastik — Panel kontrol WhatsApp Auto-Reply Bot, ganti nomor admin, riwayat
          chat Firestore, dan manajemen akses.
        </p>

        {error && (
          <div className="alert error">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="login-username">Username</label>
            <input
              id="login-username"
              className="input"
              type="text"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="superadmin"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="login-password">Password</label>
            <div style={{ position: 'relative' }}>
              <input
                id="login-password"
                className="input"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Masukkan password admin"
                style={{ paddingRight: 42 }}
                required
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label="Tampilkan password"
                style={{
                  position: 'absolute',
                  right: 10,
                  top: '50%',
                  transform: 'translateY(-50%)',
                  background: 'none',
                  border: 'none',
                  color: '#64748b',
                  cursor: 'pointer',
                  padding: 4,
                }}
              >
                {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            style={{ width: '100%', padding: '11px 16px', marginTop: 6 }}
            disabled={loading}
          >
            {loading ? 'Memeriksa akun...' : 'Masuk ke Dashboard'}
          </button>
        </form>

        <p className="muted" style={{ marginTop: 18, marginBottom: 0, textAlign: 'center' }}>
          API Server: <code>{api.baseUrl}</code>
        </p>
      </div>
    </div>
  );
}
