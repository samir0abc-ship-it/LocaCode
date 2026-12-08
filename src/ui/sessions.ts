/**
 * Local session bookkeeping for the sidebar history. Sessions and their transcripts live in
 * localStorage only — nothing leaves the machine, and no backend session store is invented.
 */

export interface SessionMeta {
  id: string;
  title: string;
  projectRoot: string | null;
  projectName: string;
  updatedAt: string;
}

export interface StoredMessage {
  role: 'user' | 'assistant' | 'system' | 'tool';
  content: string;
  tone?: 'ok' | 'error';
  images?: string[];
  at?: string;
}

const SESSION_KEY = 'locacode-sessions-v1';
const MESSAGE_PREFIX = 'locacode-session-messages-v1:';

function canStore(): boolean {
  try {
    return typeof window !== 'undefined' && Boolean(window.localStorage);
  } catch {
    return false;
  }
}

export function newSessionId(): string {
  return `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function loadSessions(): SessionMeta[] {
  if (!canStore()) return [];
  try {
    const raw = window.localStorage.getItem(SESSION_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as SessionMeta[];
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item.id === 'string') : [];
  } catch {
    return [];
  }
}

export function saveSessions(sessions: SessionMeta[]): void {
  if (!canStore()) return;
  try {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(sessions.slice(0, 200)));
  } catch {
    // Storage can be unavailable in hardened environments; the session still works in memory.
  }
}

export function loadMessages(sessionId: string): StoredMessage[] | null {
  if (!canStore()) return null;
  try {
    const raw = window.localStorage.getItem(`${MESSAGE_PREFIX}${sessionId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredMessage[];
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveMessages(sessionId: string, messages: StoredMessage[]): void {
  if (!canStore()) return;
  try {
    window.localStorage.setItem(`${MESSAGE_PREFIX}${sessionId}`, JSON.stringify(messages.slice(-400)));
  } catch {
    // Ignore quota errors: the transcript is still visible for this run.
  }
}

export function groupSessionsByProject(sessions: SessionMeta[]): Array<{ project: string; sessions: SessionMeta[] }> {
  const groups = new Map<string, SessionMeta[]>();
  for (const session of sessions) {
    const list = groups.get(session.projectName) ?? [];
    list.push(session);
    groups.set(session.projectName, list);
  }
  return Array.from(groups.entries())
    .map(([project, list]) => ({
      project,
      sessions: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    }))
    .sort((a, b) => (b.sessions[0]?.updatedAt ?? '').localeCompare(a.sessions[0]?.updatedAt ?? ''));
}

export function firstLineTitle(text: string, fallback = 'New session'): string {
  const line = text
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .slice(0, 8)
    .join(' ');
  return line || fallback;
}
