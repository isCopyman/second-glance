import { lookup } from './session.ts';

export function currentUser(headers: Headers) {
  const auth = headers.get('authorization');
  if (!auth!.startsWith('Bearer ')) return null;
  return lookup(auth!.slice(7));
}
