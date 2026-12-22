import { useEffect, useState, useCallback, useRef } from 'react';
import {
  Lock,
  Unlock,
  Send,
  ArrowRightLeft,
  ShieldAlert,
  RefreshCw,
  MessageSquare,
  Smartphone,
  AlertCircle,
  CheckCircle2,
} from 'lucide-react';
import { api } from '../api.js';

function formatShortTime(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

export function InboxTab({ currentUser }) {
  const isSuperAdmin = currentUser?.role === 'super_admin';
  const [threads, setThreads] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [activeAdmins, setActiveAdmins] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [activeThread, setActiveThread] = useState(null);
  const [messages, setMessages] = useState([]);

  const [filterMode, setFilterMode] = useState('all'); // all | open | me
  const [accountFilter, setAccountFilter] = useState('');
  const [search, setSearch] = useState('');

  const [replyText, setReplyText] = useState('');
  const [transferTargetId, setTransferTargetId] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const messagesEndRef = useRef(null);

  const loadThreads = useCallback(async () => {
    try {
      const data = await api.getInbox({
        status: filterMode === 'open' ? 'open' : '',
        assignedTo: filterMode === 'me' ? 'me' : '',
        accountId: accountFilter,
        search,
      });
      setThreads(data.threads || []);
      setTotalCount(typeof data.totalCount === 'number' ? data.totalCount : (data.threads || []).length);
      setActiveAdmins(data.activeAdmins || []);
      setAccounts(data.accounts || []);
    } catch (err) {
      setError(err.message);
    }
  }, [filterMode, accountFilter, search]);

  const loadSelectedMessages = useCallback(async (threadId) => {
    if (!threadId) return;
    try {
      const data = await api.getThreadMessages(threadId);
      setActiveThread(data.thread);
      setMessages(data.messages || []);
    } catch (err) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    loadThreads();
    const timer = setInterval(loadThreads, 3500);
    return () => clearInterval(timer);
  }, [loadThreads]);

  useEffect(() => {
    if (!selectedId) {
      setActiveThread(null);
      setMessages([]);
      return;
    }
    loadSelectedMessages(selectedId);
    const timer = setInterval(() => loadSelectedMessages(selectedId), 3000);
    return () => clearInterval(timer);
  }, [selectedId, loadSelectedMessages]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, selectedId]);

  const assignedTo = activeThread?.assignedTo || null;
  const isLockedByMe = Boolean(assignedTo && assignedTo.adminId === currentUser?.id);
  const isLockedByOther = Boolean(assignedTo && assignedTo.adminId !== currentUser?.id);
  const canReply = !isLockedByOther;

  async function runAction(fn, successMsg) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
      if (successMsg) setNotice(successMsg);
      await Promise.all([loadThreads(), loadSelectedMessages(selectedId)]);
    } catch (err) {
      setError(err.message);
      await Promise.all([loadThreads(), loadSelectedMessages(selectedId)]);
    } finally {
      setBusy(false);
    }
  }

  async function handleSendReply(e) {
    e.preventDefault();
    const text = replyText.trim();
    if (!text || !selectedId || !canReply) return;
    await runAction(async () => {
      await api.replyThread(selectedId, text);
      setReplyText('');
    });
  }

  const transferableAdmins = activeAdmins.filter(
    (a) => a.id !== assignedTo?.adminId
  );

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

      <div className="inbox-grid">
        {/* --- Left Pane: Shared Thread Queue --- */}
        <div className="inbox-pane">
          <div className="inbox-pane-header">
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                className="input"
                type="text"
                style={{ padding: '8px 10px', fontSize: 13 }}
                placeholder="Cari pelanggan atau pesan..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              <button
                className="btn btn-outline btn-sm"
                onClick={loadThreads}
                title="Refresh antrean"
              >
                <RefreshCw size={14} />
              </button>
            </div>

            {accounts.length > 1 && (
              <select
                className="select"
                style={{ marginTop: 8, padding: '7px 10px', fontSize: 12.5 }}
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
              >
                <option value="">Semua Nomor WA ({accounts.length})</option>
                {accounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.label} {acc.connectedPhone ? `(${acc.connectedPhone})` : ''}
                  </option>
                ))}
              </select>
            )}

            <div className="inbox-filter-pills">
              <button
                className={`pill-btn ${filterMode === 'all' ? 'active' : ''}`}
                onClick={() => setFilterMode('all')}
              >
                Semua ({totalCount})
              </button>
              <button
                className={`pill-btn ${filterMode === 'open' ? 'active' : ''}`}
                onClick={() => setFilterMode('open')}
              >
                Antrean Terbuka
              </button>
              <button
                className={`pill-btn ${filterMode === 'me' ? 'active' : ''}`}
                onClick={() => setFilterMode('me')}
              >
                Saya Tangani
              </button>
            </div>
          </div>

          <div className="thread-list">
            {threads.length === 0 ? (
              <div style={{ padding: 28, textAlign: 'center' }} className="muted">
                Belum ada percakapan masuk. Saat pelanggan chat ke nomor WA mana pun, antrean
                otomatis muncul di sini.
              </div>
            ) : (
              threads.map((t) => {
                const lockedMe = t.assignedTo?.adminId === currentUser?.id;
                const lockedOther = t.assignedTo && !lockedMe;
                return (
                  <button
                    key={t.threadId}
                    className={`thread-item ${selectedId === t.threadId ? 'selected' : ''}`}
                    onClick={() => {
                      setSelectedId(t.threadId);
                      setError('');
                      setNotice('');
                    }}
                  >
                    <div className="thread-top">
                      <strong style={{ fontSize: 13.5 }}>
                        {t.displayName || t.phoneNumber || t.contactKey}
                      </strong>
                      <span className="muted" style={{ fontSize: 11 }}>
                        {formatShortTime(t.lastMessageAt)}
                      </span>
                    </div>
                    <div className="thread-preview">{t.lastMessageText || '-'}</div>
                    <div className="thread-badges">
                      <span className="badge neutral" style={{ fontSize: 11, padding: '2px 7px' }}>
                        <Smartphone size={11} /> {t.accountLabel || 'WA Utama'}
                      </span>
                      {lockedMe ? (
                        <span className="badge info" style={{ fontSize: 11, padding: '2px 7px' }}>
                          <Lock size={11} /> Anda Tangani
                        </span>
                      ) : lockedOther ? (
                        <span className="badge warn" style={{ fontSize: 11, padding: '2px 7px' }}>
                          <Lock size={11} /> {t.assignedTo.name}
                        </span>
                      ) : (
                        <span className="badge success" style={{ fontSize: 11, padding: '2px 7px' }}>
                          Terbuka
                        </span>
                      )}
                      {t.unreadCount > 0 && (
                        <span className="badge danger" style={{ fontSize: 11, padding: '2px 7px' }}>
                          {t.unreadCount} baru
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* --- Right Pane: Active Conversation + Lock Controls --- */}
        <div className="inbox-pane">
          {!activeThread ? (
            <div
              style={{
                flex: 1,
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 32,
                textAlign: 'center',
              }}
              className="muted"
            >
              <MessageSquare size={40} style={{ marginBottom: 12, opacity: 0.45 }} />
              <strong>Pilih percakapan di sebelah kiri</strong>
              <p style={{ maxWidth: 360, marginTop: 6 }}>
                Jika chat masih <b>Terbuka</b>, admin mana pun bisa klik <b>Ambil Chat</b> atau
                langsung membalas — chat akan otomatis dikunci untuk admin tersebut agar tidak
                dibalas ganda.
              </p>
            </div>
          ) : (
            <>
              <div className="inbox-pane-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                <div>
                  <strong style={{ fontSize: 15 }}>
                    {activeThread.displayName || activeThread.phoneNumber || activeThread.contactKey}
                  </strong>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {activeThread.phoneNumber || activeThread.contactKey} • Jalur:{' '}
                    <b>{activeThread.accountLabel || 'WA Utama'}</b>
                  </div>
                </div>
                <button
                  className="btn btn-outline btn-sm"
                  onClick={() => loadSelectedMessages(selectedId)}
                >
                  <RefreshCw size={13} /> Refresh
                </button>
              </div>

              {/* --- Lock Status & Action Bar --- */}
              <div
                className={`lock-bar ${
                  isLockedByMe ? 'mine' : isLockedByOther ? 'other' : 'open'
                }`}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {isLockedByMe ? (
                    <>
                      <Lock size={15} />
                      <span>
                        <b>Chat terkunci untuk Anda.</b> Admin lain hanya bisa melihat (tidak bisa
                        membalas).
                      </span>
                    </>
                  ) : isLockedByOther ? (
                    <>
                      <Lock size={15} />
                      <span>
                        <b>
                          Dikunci oleh {assignedTo.name} (@{assignedTo.username}).
                        </b>{' '}
                        Anda tidak dapat membalas chat ini.
                      </span>
                    </>
                  ) : (
                    <>
                      <Unlock size={15} />
                      <span>
                        <b>Antrean Terbuka</b> — klik Ambil Chat atau langsung kirim balasan untuk
                        mengunci chat ini.
                      </span>
                    </>
                  )}
                </div>

                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                  {!assignedTo && (
                    <button
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => api.claimThread(selectedId),
                          'Chat berhasil diklaim & dikunci untuk Anda.'
                        )
                      }
                    >
                      <Lock size={13} /> Ambil Chat
                    </button>
                  )}

                  {(isLockedByMe || (isLockedByOther && isSuperAdmin)) && (
                    <button
                      className="btn btn-outline btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => api.releaseThread(selectedId),
                          'Kunci chat dilepas — kembali ke antrean terbuka.'
                        )
                      }
                    >
                      <Unlock size={13} /> Lepas Kunci
                    </button>
                  )}

                  {isLockedByOther && isSuperAdmin && (
                    <button
                      className="btn btn-danger btn-sm"
                      disabled={busy}
                      onClick={() =>
                        runAction(
                          () => api.takeoverThread(selectedId),
                          'Chat berhasil diambil alih (Takeover) oleh Super Admin.'
                        )
                      }
                    >
                      <ShieldAlert size={13} /> Ambil Alih (Takeover)
                    </button>
                  )}

                  {(isLockedByMe || isSuperAdmin) && transferableAdmins.length > 0 && (
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      <select
                        className="select"
                        style={{ padding: '5px 8px', fontSize: 12, width: 'auto' }}
                        value={transferTargetId}
                        onChange={(e) => setTransferTargetId(e.target.value)}
                      >
                        <option value="">Transfer ke...</option>
                        {transferableAdmins.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} (@{a.username})
                          </option>
                        ))}
                      </select>
                      {transferTargetId && (
                        <button
                          className="btn btn-outline btn-sm"
                          disabled={busy}
                          onClick={() =>
                            runAction(async () => {
                              await api.transferThread(selectedId, transferTargetId);
                              setTransferTargetId('');
                            }, 'Chat berhasil ditransfer ke admin tujuan.')
                          }
                        >
                          <ArrowRightLeft size={13} /> Kirim
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* --- Messages Stream --- */}
              <div className="chat-messages">
                {messages.length === 0 ? (
                  <div className="muted" style={{ textAlign: 'center', marginTop: 40 }}>
                    Belum ada riwayat pesan untuk percakapan ini.
                  </div>
                ) : (
                  messages.map((m) => {
                    const isIncoming = m.direction === 'incoming' || m.senderRole === 'customer';
                    const roleCls = isIncoming
                      ? 'incoming'
                      : m.senderRole === 'admin'
                        ? 'outgoing admin'
                        : 'outgoing bot';
                    const senderTag = isIncoming
                      ? activeThread.displayName || 'Pelanggan'
                      : m.senderRole === 'admin'
                        ? m.meta?.adminName
                          ? `Admin: ${m.meta.adminName}`
                          : 'Admin WA'
                        : 'Bot Otomatis';
                    return (
                      <div key={m.id || m.waMessageId} className={`bubble-row ${roleCls}`}>
                        <div className="bubble">{m.text}</div>
                        <div className="bubble-meta">
                          {senderTag} • {formatShortTime(m.createdAtIso)}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* --- Reply Composer (Locked if another admin holds the thread) --- */}
              <form className="composer" onSubmit={handleSendReply}>
                <textarea
                  className="textarea"
                  style={{ minHeight: 46, maxHeight: 120 }}
                  placeholder={
                    isLockedByOther
                      ? `Terkunci oleh ${assignedTo.name} — Anda tidak dapat membalas chat ini`
                      : 'Tulis balasan ke WhatsApp pelanggan... (otomatis mengunci chat & pause bot)'
                  }
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      handleSendReply(e);
                    }
                  }}
                  disabled={!canReply || busy}
                />
                <button
                  type="submit"
                  className="btn btn-primary"
                  style={{ height: 46, padding: '0 18px' }}
                  disabled={!canReply || busy || !replyText.trim()}
                >
                  <Send size={15} /> Kirim
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
