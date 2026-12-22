import { useEffect, useState, useCallback } from 'react';
import {
  Smartphone,
  MessageSquareText,
  SlidersHorizontal,
  Shield,
  LogOut,
  Bot,
} from 'lucide-react';
import { api, getStoredToken, setStoredToken } from './api.js';
import { LoginView } from './components/LoginView.jsx';
import { ConnectionTab } from './components/ConnectionTab.jsx';
import { LogsTab } from './components/LogsTab.jsx';
import { ContactsSettingsTab } from './components/ContactsSettingsTab.jsx';
import { AdminsTab } from './components/AdminsTab.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState('connection');
  const [botStatus, setBotStatus] = useState(null);

  const handleLogout = useCallback(() => {
    setStoredToken('');
    setUser(null);
    setBotStatus(null);
  }, []);

  const refreshBotStatus = useCallback(async () => {
    try {
      const data = await api.getBotStatus();
      setBotStatus(data);
    } catch (err) {
      if (err.status === 401) handleLogout();
    }
  }, [handleLogout]);

  useEffect(() => {
    async function restoreSession() {
      const token = getStoredToken();
      if (!token) {
        setCheckingAuth(false);
        return;
      }
      try {
        const res = await api.me();
        setUser(res.user);
      } catch {
        setStoredToken('');
      } finally {
        setCheckingAuth(false);
      }
    }
    restoreSession();
  }, []);

  useEffect(() => {
    if (!user) return;
    refreshBotStatus();
    const intervalMs = botStatus?.state === 'connected' ? 8000 : 3000;
    const timer = setInterval(refreshBotStatus, intervalMs);
    return () => clearInterval(timer);
  }, [user, botStatus?.state, refreshBotStatus]);

  if (checkingAuth) {
    return (
      <div className="login-shell">
        <div className="login-card" style={{ textAlign: 'center' }}>
          <p className="muted" style={{ margin: 0 }}>
            Memuat Dashboard Admin...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return <LoginView onLoggedIn={(u) => setUser(u)} />;
  }

  const navItems = [
    { id: 'connection', label: 'Koneksi & QR WA', icon: Smartphone },
    { id: 'logs', label: 'Riwayat Chat & RFQ', icon: MessageSquareText },
    { id: 'controls', label: 'Kontrol Bot & Kontak', icon: SlidersHorizontal },
    ...(user.role === 'super_admin'
      ? [{ id: 'admins', label: 'Manajemen Admin', icon: Shield }]
      : []),
  ];

  const currentNav = navItems.find((n) => n.id === activeTab) || navItems[0];

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="sidebar-brand-icon">
            <Bot size={21} />
          </div>
          <div>
            <strong>CV. Asia Plastik</strong>
            <span>WA Bot Admin Panel</span>
          </div>
        </div>

        <nav className="nav-list">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.id}
                className={`nav-item ${activeTab === item.id ? 'active' : ''}`}
                onClick={() => setActiveTab(item.id)}
              >
                <Icon size={17} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="user-chip">
            <div>
              <strong>{user.name}</strong>
              <span>
                @{user.username} • {user.role === 'super_admin' ? 'Super Admin' : 'Admin'}
              </span>
            </div>
          </div>
          <button className="btn btn-ghost-dark" onClick={handleLogout}>
            <LogOut size={15} /> Keluar
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <h2>{currentNav.label}</h2>
          <div className="topbar-meta">
            <span
              className={`badge ${
                botStatus?.state === 'connected'
                  ? 'success'
                  : botStatus?.state === 'qr'
                    ? 'warn'
                    : 'neutral'
              }`}
            >
              <span className="dot" />
              {botStatus?.state === 'connected'
                ? `WA Aktif: ${botStatus.connectedPhone}`
                : botStatus?.state === 'qr'
                  ? 'Menunggu Scan QR'
                  : 'Menghubungkan WA...'}
            </span>
          </div>
        </header>

        <main className="content">
          {activeTab === 'connection' && (
            <ConnectionTab botStatus={botStatus} onRefresh={refreshBotStatus} />
          )}
          {activeTab === 'logs' && <LogsTab />}
          {activeTab === 'controls' && (
            <ContactsSettingsTab
              currentUser={user}
              onBotStatusChange={refreshBotStatus}
            />
          )}
          {activeTab === 'admins' && user.role === 'super_admin' && (
            <AdminsTab currentUser={user} />
          )}
        </main>
      </div>
    </div>
  );
}
