// Reproduce a proposed patch in the disposable copy used for the walkthrough.
import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';

function edit(file, before, after) {
  const target = new URL(file, import.meta.url);
  const original = readFileSync(target, 'utf8').replaceAll('\r\n', '\n');
  if (!original.includes(before)) throw new Error('Unexpected input: ' + file);
  writeFileSync(target, original.replace(before, after));
  console.log('  modified  ' + file);
}

edit('src/auth.ts',
  "  if (!auth!.startsWith('Bearer ')) return null;\n  return lookup(auth!.slice(7));",
  "  if (!auth?.startsWith('Bearer ')) return null;\n  return lookup(auth.slice(7));");
await wait(400);

edit('src/rateLimit.ts',
  'export function allowLogin(ip: string, limit = 10) {\n  const now = Date.now();\n  const recent = (attempts.get(ip) ?? []).filter(t => now - t < 60_000);',
  'export function allowLogin(ip: string, limit = 5, now = Date.now()) {\n  const isRecent = (t: number) => now - t < 60_000;\n  const recent = (attempts.get(ip) ?? []).filter(isRecent);');
await wait(1000);

edit('test/session.test.ts', "test('reads the user",
  "test('allows anonymous requests', () => {\n  assert.equal(currentUser(new Headers()), null);\n});\n\ntest('reads the user");
await wait(400);

// Deliberate unit error for the reviewer to reject.
edit('src/session.ts', 'ttlSeconds * 1000', 'ttlSeconds / 1000');
