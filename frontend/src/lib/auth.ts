export interface SessionStore {
  id: string;
  name: string;
  ownerEmail: string;
}

export interface Session {
  token: string;
  store: SessionStore;
}

const SESSION_KEY = 'amboras_session';

export function readSession(): Session | null {
  if (typeof window === 'undefined') return null;
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

export function writeSession(session: Session) {
  if (typeof window === 'undefined') return;
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  localStorage.setItem('amboras_token', session.token);
}

export function clearSession() {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(SESSION_KEY);
  localStorage.removeItem('amboras_token');
}

