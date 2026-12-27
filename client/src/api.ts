export interface User {
  id: number;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface Ball {
  id?: number;
  match_id: string;
  seq: number;
  innings: number;
  over_num: number;
  ball_in_over: number;
  legal_ball: boolean;
  batsman: string;
  bowler: string;
  runs_batter: number;
  runs_extras: number;
  extra_type: string | null;
  is_wicket: boolean;
  wicket_type: string | null;
  dismissed_player: string | null;
  commentary: string | null;
}

export interface BatterStat {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
}

export interface InningsScore {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: string;
  batting: BatterStat[];
}

export interface Scorecard {
  matchId: string;
  title: string;
  status: string;
  oversLimit: number;
  currentInnings: number;
  nextOver: number;
  target: number | null;
  active: InningsScore;
  innings: InningsScore[];
}

export interface ChatMessage {
  id: number;
  user_name: string;
  text: string;
  created_at: string;
}

export interface LeaderboardEntry {
  userId: number;
  name: string;
  points: number;
  predictions: number;
}

export interface InningsSummary {
  innings: number;
  summary: string;
  highlights: string[];
}

const API_BASE = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');

export function getWsUrl(matchId: string, since: number): string {
  if (API_BASE) {
    const wsBase = API_BASE.replace(/^http/i, 'ws');
    return `${wsBase}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
}

export async function apiFetch<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string | null } = {}
): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (options.token) headers.Authorization = `Bearer ${options.token}`;

  const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
  const res = await fetch(url, {
    method: options.method || 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}
