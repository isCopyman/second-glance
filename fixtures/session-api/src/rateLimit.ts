const attempts = new Map<string, number[]>();

export function allowLogin(ip: string, limit = 10) {
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter(t => now - t < 60_000);
  if (recent.length >= limit) return false;
  attempts.set(ip, [...recent, now]);
  return true;
}
