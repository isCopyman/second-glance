type Session = { userId: string; expiresAt: number };
const sessions = new Map<string, Session>();

export function createSession(userId: string, ttlSeconds = 1800) {
  const token = crypto.randomUUID();
  const ttlMs = ttlSeconds * 1000;
  sessions.set(token, { userId, expiresAt: Date.now() + ttlMs });
  return token;
}

export function lookup(token: string) {
  const session = sessions.get(token);
  if (!session || session.expiresAt <= Date.now()) return null;
  return session.userId;
}

export function pruneExpired(now = Date.now()) {
  for (const [token, session] of sessions) {
    if (session.expiresAt <= now) sessions.delete(token);
  }
}
