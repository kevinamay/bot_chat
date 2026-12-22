import { useEffect, useState, useCallback } from 'react';
import {
  Inbox,
  Smartphone,
  MessageSquareText,
  SlidersHorizontal,
  Shield,
  LogOut,
  Bot,
} from 'lucide-react';
import { api, getStoredToken, setStoredToken } from './api.js';
import { LoginView } from './components/LoginView.jsx';
import { InboxTab } from './components/InboxTab.jsx';
import { ConnectionTab } from './components/ConnectionTab.jsx';
import { LogsTab } from './components/LogsTab.jsx';
import { ContactsSettingsTab } from './components/ContactsSettingsTab.jsx';
import { AdminsTab } from './components/AdminsTab.jsx';

export default function App() {
  const [user, setUser] = useState(null);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [activeTab, setActiveTab] = useState('inbox');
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

  const accountsStateKey = (botStatus?.accounts || [])
    .map((a) => `${a.id}:${a.state}`)
    .join('|');

  useEffect(() => {
    if (!user) return;
    refreshBotStatus();
    const anyPendingQr = (botStatus?.accounts || []).some((a) => a.state !== 'connected');
    const intervalMs = anyPendingQr || botStatus?.state !== 'connected' ? 3000 : 8000;
    const timer = setInterval(refreshBotStatus, intervalMs);
    return () => clearInterval(timer);
  }, [user, botStatus?.state, accountsStateKey, refreshBotStatus]);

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
    { id: 'inbox', label: 'Live Inbox & Kunci Chat', icon: Inbox },
    { id: 'connection', label: 'Multi-Nomor & QR WA', icon: Smartphone },
    { id: 'logs', label: 'Riwayat Chat & RFQ', icon: MessageSquareText },
    { id: 'controls', label: 'Kontrol Bot & Kontak', icon: SlidersHorizontal },
    ...(user.role === 'super_admin'
      ? [{ id: 'admins', label: 'Manajemen Admin', icon: Shield }]
      : []),
  ];

  const currentNav = navItems.find((n) => n.id === activeTab) || navItems[0];
  const accounts = botStatus?.accounts || [];
  const connectedCount = accounts.filter((a) => a.state === 'connected').length;

  return (
    <div className="app-layout">
      <aside className="sidebar">
        <div className="sidebar-brand">
          <div className="sidebar-brand-icon">
            <Bot size={21} />
          </div>
          <div>
            <strong>CV. Asia Plastik</strong>
            <span>Multi-Admin WA Panel</span>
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
            <span className={`badge ${connectedCount > 0 ? 'success' : 'warn'}`}>
              <span className="dot" />
              {accounts.length > 1
                ? `WA Terhubung: ${connectedCount}/${accounts.length} Nomor`
                : botStatus?.state === 'connected'
                  ? `WA Aktif: ${botStatus.connectedPhone}`
                  : botStatus?.state === 'qr'
                    ? 'Menunggu Scan QR'
                    : 'Menghubungkan WA...'}
            </span>
          </div>
        </header>

        <main className="content">
          {activeTab === 'inbox' && <InboxTab currentUser={user} />}
          {activeTab === 'connection' && (
            <ConnectionTab
              botStatus={botStatus}
              currentUser={user}
              onRefresh={refreshBotStatus}
            />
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
