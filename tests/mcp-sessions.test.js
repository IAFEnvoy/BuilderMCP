import assert from 'node:assert/strict';
import { test } from 'node:test';
import { McpSessions } from '../src/mcp-sessions.js';

test('one MCP session can control each project until it switches, releases or disconnects', () => {
  const alpha = { id: 'alpha', name: 'Agent A' };
  const beta = { id: 'beta', name: 'Agent B' };
  const first = { id: 'first' };
  const second = { id: 'second' };
  const sessions = new McpSessions(() => {});
  sessions.sync([alpha, beta]);
  const a = sessions.get(alpha.id);
  const b = sessions.get(beta.id);

  sessions.claim(a, first);
  assert.equal(sessions.owner(first), a);
  assert.throws(() => sessions.claim(b, first), /Agent A/);
  sessions.claim(b, second);
  assert.throws(() => sessions.claim(a, second), /Agent B/);
  assert.equal(a.project, first);

  sessions.sync([beta, { ...alpha, version: '2' }]);
  assert.equal(sessions.get(alpha.id), a);
  assert.equal(sessions.owner(first), a);
  sessions.sync([beta]);
  assert.equal(sessions.owner(first), undefined);
  assert.throws(() => sessions.claim(a, first), /disconnected/);

  sessions.claim(b, first);
  assert.equal(sessions.owner(second), undefined);
  assert.equal(sessions.release(b), true);
  assert.equal(sessions.owner(first), undefined);
  assert.equal(b.requiresClaim, true);
  assert.equal(sessions.release(b), false);
  sessions.claim(b, second);
  assert.equal(b.requiresClaim, false);
});
