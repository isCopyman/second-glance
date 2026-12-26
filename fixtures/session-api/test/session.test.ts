import assert from 'node:assert/strict';
import test from 'node:test';
import { currentUser } from '../src/auth.ts';
import { createSession } from '../src/session.ts';

test('reads the user from a bearer token', () => {
  const token = createSession('u42');
  const headers = new Headers({ authorization: 'Bearer ' + token });
  assert.equal(currentUser(headers), 'u42');
});
