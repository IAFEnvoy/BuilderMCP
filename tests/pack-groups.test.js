import test from 'node:test';
import assert from 'node:assert/strict';
import { restoreGroups, editGroup } from '../src/pack-groups.js';

test('legacy disk order migrates and an empty active group survives restart', () => {
  const initial = restoreGroups(null, ['jar', 'zip']);
  const next = editGroup(initial, 'new', ' 1.21.1 ');
  assert.deepEqual(next.groups[0].ids, ['jar', 'zip']);
  assert.equal(next.groups[1].name, '1.21.1');
  assert.deepEqual(restoreGroups(JSON.parse(JSON.stringify(next)), ['zip', 'jar']), next);
  assert.deepEqual(editGroup(next, 'delete'), initial);
});

test('copied groups share references but have independent membership and order', () => {
  const state = editGroup(restoreGroups(null, ['a', 'b', 'c']), 'rename', '1.20.1');
  const copy = editGroup(state, 'copy', '1.21.1');
  copy.groups[1].ids.reverse().pop();
  const restored = restoreGroups(copy, ['a', 'b', 'c', 'd']);
  assert.deepEqual(restored.groups[1].ids, ['c', 'b', 'd']);
  const original = editGroup(restored, 'switch', 0);
  assert.deepEqual(original.groups[original.active].ids, ['a', 'b', 'c']);
  assert.throws(() => editGroup(original, 'delete'));
  assert.throws(() => editGroup(original, 'new', '1.21.1'));
  assert.throws(() => editGroup(original, 'rename', ' '));
});

test('restore drops stale and repeated references', () => {
  const saved = { active: 3, groups: [{ name: 'A', ids: ['gone', 'b', 'b'] }] };
  assert.deepEqual(restoreGroups(saved, ['a', 'b']), { active: 0, groups: [{ name: 'A', ids: ['b', 'a'] }] });
});
