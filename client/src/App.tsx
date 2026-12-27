import { useEffect, useRef, useState } from 'react';
import {
  apiFetch,
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  Scorecard,
  User,
} from './api';

type TabKey = 'feed' | 'predict' | 'chat' | 'ask' | 'leaderboard';

const CACHE_KEY = 'krikbuzz_cached_scorecard_demo';

export default function App() {
  const [tab, setTab] = useState<TabKey>('feed');
  const [user, setUser] = useState<User | null>(() => {
    const raw = localStorage.getItem('krikbuzz_user');
    return raw ? JSON.parse(raw) : null;
  });
  const [token, setToken] = useState<string | null>(() => localStorage.getItem('krikbuzz_token'));

  const [scorecard, setScorecard] = useState<Scorecard | null>(() => {
    const cached = localStorage.getItem(CACHE_KEY);
    return cached ? JSON.parse(cached) : null;
  });
  const [balls, setBalls] = useState<Ball[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);
  const [wicketAlert, setWicketAlert] = useState<string | null>(null);
  const [notifEnabled, setNotifEnabled] = useState(
    typeof Notification !== 'undefined' && Notification.permission === 'granted'
  );

  // Auth modal
  const [showAuth, setShowAuth] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPass, setAuthPass] = useState('');
  const [authName, setAuthName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Forms
  const [predMsg, setPredMsg] = useState<string | null>(null);
  const [predErr, setPredErr] = useState<string | null>(null);
  const [chatText, setChatText] = useState('');
  const [chatErr, setChatErr] = useState<string | null>(null);
  const [askText, setAskText] = useState('');
  const [askAnswer, setAskAnswer] = useState<string | null>(null);
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef(0);

  async function refreshScorecard() {
    try {
      const data = await apiFetch<{ scorecard: Scorecard; summaries: InningsSummary[] }>(
        '/api/matches/demo/scorecard'
      );
      setScorecard(data.scorecard);
      setSummaries(data.summaries || []);
      localStorage.setItem(CACHE_KEY, JSON.stringify(data.scorecard));
    } catch {
      // Keep cached scorecard when offline
    }
  }

  async function refreshLeaderboard() {
    try {
      const data = await apiFetch<{ leaderboard: LeaderboardEntry[] }>('/api/matches/demo/leaderboard');
      setLeaderboard(data.leaderboard);
    } catch {
      // ignore offline
    }
  }

  useEffect(() => {
    const onOnline = () => setIsOffline(false);
    const onOffline = () => setIsOffline(true);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Initial load
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      await refreshScorecard();
      try {
        const [ballsRes, chatRes, lbRes] = await Promise.all([
          apiFetch<{ balls: Ball[] }>('/api/matches/demo/balls?since=0'),
          apiFetch<{ messages: ChatMessage[] }>('/api/matches/demo/chat'),
          apiFetch<{ leaderboard: LeaderboardEntry[] }>('/api/matches/demo/leaderboard'),
        ]);
        if (cancelled) return;
        setBalls(ballsRes.balls);
        if (ballsRes.balls.length > 0) {
          lastSeqRef.current = ballsRes.balls[ballsRes.balls.length - 1].seq;
        }
        setChat(chatRes.messages);
        setLeaderboard(lbRes.leaderboard);
      } catch {
        // Offline fallback uses cached scorecard
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-reconnecting WebSocket with since=<lastSeq>
  useEffect(() => {
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let closedByUser = false;

    function connect() {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?matchId=demo&since=${lastSeqRef.current}`;
      ws = new WebSocket(url);

      ws.onopen = () => setWsConnected(true);

      ws.onmessage = (evt) => {
        const msg = JSON.parse(evt.data);
        if (msg.type === 'ball') {
          const ball = msg as Ball;
          lastSeqRef.current = Math.max(lastSeqRef.current, ball.seq);
          setBalls((prev) => (prev.some((b) => b.seq === ball.seq) ? prev : [...prev, ball]));
          refreshScorecard();
          if (ball.ball_in_over === 6 && ball.legal_ball) {
            refreshLeaderboard();
          }
          if (ball.is_wicket) {
            const alertText = `WICKET! ${ball.dismissed_player || ball.batsman} (${ball.wicket_type || 'out'}) by ${ball.bowler}`;
            setWicketAlert(alertText);
            setTimeout(() => setWicketAlert(null), 5000);
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              new Notification('Krikbuzz Live — Wicket!', { body: alertText });
            }
          }
        } else if (msg.type === 'commentary') {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b))
          );
        } else if (msg.type === 'chat') {
          setChat((prev) => [...prev.slice(-49), msg.message]);
        } else if (msg.type === 'innings_summary') {
          setSummaries((prev) => [
            ...prev.filter((s) => s.innings !== msg.innings),
            { innings: msg.innings, summary: msg.summary, highlights: msg.highlights },
          ]);
        } else if (msg.type === 'match_reset') {
          lastSeqRef.current = 0;
          setBalls([]);
          setSummaries([]);
          refreshScorecard();
          refreshLeaderboard();
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (!closedByUser) {
          reconnectTimer = window.setTimeout(connect, 1500);
        }
      };
    }

    connect();
    return () => {
      closedByUser = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, []);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    try {
      const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
      const body =
        authMode === 'login'
          ? { email: authEmail, password: authPass }
          : { email: authEmail, password: authPass, name: authName };
      const res = await apiFetch<{ token: string; user: User }>(endpoint, { method: 'POST', body });
      setToken(res.token);
      setUser(res.user);
      localStorage.setItem('krikbuzz_token', res.token);
      localStorage.setItem('krikbuzz_user', JSON.stringify(res.user));
      setShowAuth(false);
    } catch (err) {
      setAuthError((err as Error).message);
    }
  }

  function handleLogout() {
    setToken(null);
    setUser(null);
    localStorage.removeItem('krikbuzz_token');
    localStorage.removeItem('krikbuzz_user');
  }

  async function handlePredict(bucket: '0-5' | '6-10' | '11+') {
    if (!token) {
      setShowAuth(true);
      return;
    }
    setPredErr(null);
    setPredMsg(null);
    const innings = scorecard?.currentInnings || 1;
    const over = (scorecard?.nextOver || 1) + (scorecard?.active.legalBalls ? 1 : 0);
    try {
      await apiFetch('/api/matches/demo/predictions', {
        method: 'POST',
        token,
        body: { innings, over, bucket },
      });
      setPredMsg(`Locked in "${bucket}" for Innings ${innings}, Over ${over}!`);
    } catch (err) {
      setPredErr((err as Error).message);
    }
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    if (!token) {
      setShowAuth(true);
      return;
    }
    setChatErr(null);
    try {
      await apiFetch('/api/matches/demo/chat', {
        method: 'POST',
        token,
        body: { text: chatText },
      });
      setChatText('');
    } catch (err) {
      setChatErr((err as Error).message);
    }
  }

  async function handleAsk(e: React.FormEvent) {
    e.preventDefault();
    if (!askText.trim()) return;
    setAskLoading(true);
    setAskAnswer(null);
    try {
      const res = await apiFetch<{ answer: string }>('/api/matches/demo/ask', {
        method: 'POST',
        body: { question: askText },
      });
      setAskAnswer(res.answer);
    } catch (err) {
      setAskAnswer((err as Error).message);
    } finally {
      setAskLoading(false);
    }
  }

  function handleVoiceAsk() {
    type SpeechRecInstance = {
      lang: string;
      interimResults: boolean;
      onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: (() => void) | null;
      onend: (() => void) | null;
      start: () => void;
    };
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecInstance;
      webkitSpeechRecognition?: new () => SpeechRecInstance;
    };
    const SpeechRec = win.SpeechRecognition || win.webkitSpeechRecognition;
    if (!SpeechRec) {
      setAskAnswer('Voice recognition is not supported in this browser.');
      return;
    }
    const rec = new SpeechRec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript || '';
      setAskText(transcript);
      setListening(false);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  async function enableWicketNotifs() {
    if (typeof Notification === 'undefined') return;
    const perm = await Notification.requestPermission();
    setNotifEnabled(perm === 'granted');
  }

  async function handleAdminSimulate() {
    if (!token) return;
    await apiFetch('/api/matches/demo/simulate', { method: 'POST', token, body: {} });
  }

  const predictTargetOver = (scorecard?.nextOver || 1) + (scorecard?.active.legalBalls ? 1 : 0);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="live-dot" aria-hidden="true" />
          <span>Krikbuzz Live</span>
        </div>
        <div className="topbar-actions">
          {typeof Notification !== 'undefined' && (
            <button
              className="btn"
              onClick={enableWicketNotifs}
              aria-label="Enable wicket notifications"
              title="Wicket push alerts"
            >
              {notifEnabled ? 'Alerts On' : 'Wicket Alerts'}
            </button>
          )}
          {user?.role === 'admin' && (
            <button className="btn btn-primary" onClick={handleAdminSimulate}>
              + Ball
            </button>
          )}
          {user ? (
            <button className="btn" onClick={handleLogout}>
              {user.name} (Out)
            </button>
          ) : (
            <button className="btn btn-primary" onClick={() => setShowAuth(true)}>
              Sign In
            </button>
          )}
        </div>
      </header>

      {isOffline && (
        <div className="status-banner" role="status">
          Offline mode — showing cached PWA scorecard. Live feed will auto-catch up when back online.
        </div>
      )}

      {wicketAlert && (
        <div className="toast-wicket" role="alert">
          {wicketAlert}
        </div>
      )}

      <section className="scorecard" aria-label="Live Scoreboard">
        <div className="scorecard-top">
          <span className="match-title">{scorecard?.title || 'India vs Australia — Live T5'}</span>
          <span className={`badge ${wsConnected ? '' : 'badge-offline'}`}>
            {wsConnected ? 'LIVE WS' : isOffline ? 'OFFLINE' : 'RECONNECTING'}
          </span>
        </div>

        {loading && !scorecard ? (
          <p className="muted-text">Loading match centre...</p>
        ) : scorecard ? (
          <>
            <div className="score-main">
              <div className="team-score">
                <span className="team-name">{scorecard.active.battingTeam}</span>
                {scorecard.active.runs}/{scorecard.active.wickets}
              </div>
              <div className="score-meta">
                Overs {scorecard.active.overs} ({scorecard.oversLimit}) · RR {scorecard.active.runRate}
                {scorecard.target ? ` · Target ${scorecard.target}` : ''}
              </div>
            </div>
          </>
        ) : (
          <p className="muted-text">No match data available yet.</p>
        )}
      </section>

      {summaries.map((s) => (
        <section key={s.innings} className="summary-card" aria-label={`Innings ${s.innings} AI Summary`}>
          <strong>Innings {s.innings} AI Summary:</strong> {s.summary}
          <ul>
            {s.highlights.map((h, idx) => (
              <li key={idx}>{h}</li>
            ))}
          </ul>
        </section>
      ))}

      <nav className="tabs" role="tablist" aria-label="Match Centre Sections">
        {(
          [
            ['feed', 'Live Feed'],
            ['predict', 'Predict'],
            ['chat', 'Fan Chat'],
            ['ask', 'Ask AI'],
            ['leaderboard', 'Leaderboard'],
          ] as [TabKey, string][]
        ).map(([key, label]) => (
          <button
            key={key}
            role="tab"
            aria-selected={tab === key}
            className="tab-btn"
            onClick={() => setTab(key)}
          >
            {label}
          </button>
        ))}
      </nav>

      <main className="panel" role="tabpanel">
        {tab === 'feed' && (
          <>
            <h2 className="panel-title">Ball-by-Ball Commentary</h2>
            {balls.length === 0 ? (
              <p className="muted-text">Waiting for the first delivery...</p>
            ) : (
              <div className="ball-list">
                {[...balls].reverse().slice(0, 30).map((b) => {
                  const total = b.runs_batter + b.runs_extras;
                  const pillText = b.is_wicket ? 'W' : b.extra_type ? `${total}${b.extra_type[0].toUpperCase()}` : String(total);
                  const pillClass = b.is_wicket
                    ? 'ball-pill wicket'
                    : b.runs_batter === 4 || b.runs_batter === 6
                    ? 'ball-pill boundary'
                    : 'ball-pill';
                  return (
                    <article key={b.seq} className="ball-item">
                      <div className={pillClass} aria-label={`Ball outcome ${pillText}`}>
                        {pillText}
                      </div>
                      <div className="ball-body">
                        <div className="ball-header">
                          <span>
                            Inn {b.innings} · {b.over_num - 1}.{b.ball_in_over} · {b.bowler} to {b.batsman}
                          </span>
                          <span>#{b.seq}</span>
                        </div>
                        <div className="ball-comm">
                          {b.commentary || 'Generating AI commentary...'}
                        </div>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </>
        )}

        {tab === 'predict' && (
          <>
            <h2 className="panel-title">
              Predict Over {predictTargetOver} (Innings {scorecard?.currentInnings || 1})
            </h2>
            <p className="muted-text">
              Pick the runs bucket before the over starts. Exact match = 10 pts, adjacent bucket = 3 pts.
            </p>
            <div className="bucket-grid">
              {(['0-5', '6-10', '11+'] as const).map((b) => (
                <button key={b} className="bucket-btn" onClick={() => handlePredict(b)}>
                  {b} runs
                </button>
              ))}
            </div>
            {predMsg && <p className="badge" style={{ marginTop: '0.7rem', display: 'inline-block' }}>{predMsg}</p>}
            {predErr && <p className="error-text" role="alert">{predErr}</p>}
          </>
        )}

        {tab === 'chat' && (
          <>
            <h2 className="panel-title">Live Fan Chat</h2>
            <div className="chat-box" aria-live="polite">
              {chat.length === 0 ? (
                <p className="muted-text">No messages yet. Start the cheer!</p>
              ) : (
                chat.map((m) => (
                  <div key={m.id} className="chat-msg">
                    <span className="chat-author">{m.user_name}:</span>
                    <span>{m.text}</span>
                  </div>
                ))
              )}
            </div>
            <form className="input-row" onSubmit={handleSendChat}>
              <input
                className="input"
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
                placeholder={user ? 'Say something nice (max 5/10s)...' : 'Sign in to chat'}
                aria-label="Chat message"
              />
              <button className="btn btn-primary" type="submit">
                Send
              </button>
            </form>
            {chatErr && <p className="error-text" role="alert">{chatErr}</p>}
          </>
        )}

        {tab === 'ask' && (
          <>
            <h2 className="panel-title">Ask the Match (Grounded AI)</h2>
            <p className="muted-text">
              Ask about top scorers, wickets, overs, or run rate. Answered strictly from recorded match data.
            </p>
            <form className="input-row" onSubmit={handleAsk}>
              <input
                className="input"
                value={askText}
                onChange={(e) => setAskText(e.target.value)}
                placeholder="e.g. Who is the top scorer?"
                aria-label="Ask a question about the match"
              />
              <button
                type="button"
                className="btn"
                onClick={handleVoiceAsk}
                aria-label="Voice input"
                title="Speak your question"
              >
                {listening ? 'Listening...' : 'Mic'}
              </button>
              <button className="btn btn-primary" type="submit" disabled={askLoading}>
                {askLoading ? '...' : 'Ask'}
              </button>
            </form>
            {askAnswer && (
              <div className="panel" style={{ margin: '0.75rem 0 0', background: 'var(--surface-2)' }}>
                {askAnswer}
              </div>
            )}
          </>
        )}

        {tab === 'leaderboard' && (
          <>
            <h2 className="panel-title">Prediction Leaderboard</h2>
            {leaderboard.length === 0 ? (
              <p className="muted-text">No scored predictions yet. Make a prediction before the next over!</p>
            ) : (
              <table className="table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Fan</th>
                    <th>Predictions</th>
                    <th>Points</th>
                  </tr>
                </thead>
                <tbody>
                  {leaderboard.map((row, idx) => (
                    <tr key={row.userId}>
                      <td>{idx + 1}</td>
                      <td>{row.name}</td>
                      <td>{row.predictions}</td>
                      <td><strong>{row.points}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
      </main>

      {showAuth && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Authentication">
          <form className="modal-card" onSubmit={handleAuthSubmit}>
            <h2 className="panel-title" style={{ margin: 0 }}>
              {authMode === 'login' ? 'Sign In to Krikbuzz' : 'Create Fan Account'}
            </h2>
            {authMode === 'signup' && (
              <input
                className="input"
                placeholder="Display Name"
                value={authName}
                onChange={(e) => setAuthName(e.target.value)}
                required
              />
            )}
            <input
              className="input"
              type="email"
              placeholder="Email"
              value={authEmail}
              onChange={(e) => setAuthEmail(e.target.value)}
              required
            />
            <input
              className="input"
              type="password"
              placeholder="Password"
              value={authPass}
              onChange={(e) => setAuthPass(e.target.value)}
              required
            />
            {authError && <p className="error-text" role="alert">{authError}</p>}
            <div className="input-row">
              <button className="btn btn-primary" type="submit" style={{ flex: 1 }}>
                {authMode === 'login' ? 'Sign In' : 'Sign Up'}
              </button>
              <button className="btn" type="button" onClick={() => setShowAuth(false)}>
                Cancel
              </button>
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')}
            >
              {authMode === 'login' ? 'Need an account? Sign Up' : 'Have an account? Sign In'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
