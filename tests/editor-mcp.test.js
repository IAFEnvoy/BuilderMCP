import assert from 'node:assert/strict';
import { test } from 'node:test';
import { emit } from '@tauri-apps/api/event';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { connectMcp } from '../src/desktop.js';
import { editorMcp } from '../src/editor-mcp.js';
import { BuildScene, emptyProject, stateOf } from '../src/scene.js';

test('the desktop bridge skips an MCP write that expired while waiting in the queue', async t => {
  globalThis.window = { crypto: globalThis.crypto };
  t.after(() => { clearMocks(); delete globalThis.window; });
  const started = Promise.withResolvers();
  const unblock = Promise.withResolvers();
  const replied = Promise.withResolvers();
  const pending = new Set(['slow', 'expired', 'next']);
  const dispatched = [];
  const replies = [];
  mockIPC((command, args) => {
    if (command === 'mcp_ready') return {};
    if (command === 'mcp_request_start') return pending.has(args.id);
    if (command === 'mcp_reply') {
      replies.push(args.id);
      if (args.id === 'next') replied.resolve();
      return;
    }
    assert.fail(`Unexpected desktop command ${command}`);
  }, { shouldMockEvents: true });

  await connectMcp(async name => {
    dispatched.push(name);
    if (name === 'slow') {
      started.resolve();
      await unblock.promise;
    }
    return {};
  }, () => {});
  const enqueue = (id, name = id) => emit('builder-mcp-request', { id, name, arguments: {}, sessionId: 'test' });
  await enqueue('slow');
  await started.promise;
  await enqueue('expired', 'fill_box');
  await enqueue('next');
  pending.delete('expired');
  unblock.resolve();
  await replied.promise;
  assert.deepEqual(dispatched, ['slow', 'next']);
  assert.deepEqual(replies, ['slow', 'next']);
});

test('MCP checks current permissions and targets the active project for every request', async () => {
  const first = new BuildScene(emptyProject());
  const second = new BuildScene(emptyProject());
  let scene = first;
  let access = 'disabled';
  const call = editorMcp(() => scene, {
    access: () => access,
    catalog: () => ({ state: stateOf }),
    status() {},
  });
  const blocks = [{ pos: [0, 0, 0], state: 'minecraft:stone' }];
  await assert.rejects(call('list_blocks', {}), /disabled/);
  access = 'read_only';
  assert.equal((await call('list_blocks', {})).total, 0);
  for (const name of ['set_blocks', 'set_camera', 'select_box', 'open_project', 'save_project', 'export_structure', 'import_resource_pack']) {
    await assert.rejects(call(name, { blocks }), /read-only/);
  }
  assert.equal(first.blocks.size, 0);
  access = 'read_write';
  await call('set_blocks', { blocks });
  scene = second;
  assert.equal((await call('list_blocks', {})).total, 0);
  await call('set_blocks', { blocks: [{ ...blocks[0], state: 'minecraft:glass' }] });
  assert.equal(first.blocks.values().next().value.state.name, 'minecraft:stone');
  assert.equal(second.blocks.values().next().value.state.name, 'minecraft:glass');
});

test('a fill exceeding the undo budget can still be undone and redone through MCP', async () => {
  const scene = new BuildScene(emptyProject());
  const call = editorMcp(() => scene, {
    access: () => 'read_write',
    catalog: () => ({ state: stateOf }),
    applyHistory: action => scene[action](),
    status() {},
  });
  await call('fill_box', { from: [-10, 0, 0], to: [-1, 0, 0], state: 'minecraft:glass' });
  const original = scene.snapshot();
  const originalRevision = scene.revision;

  const fill = await call('fill_box', { from: [0, 0, 0], to: [509, 9, 99], state: 'minecraft:stone' });
  assert.deepEqual(fill, { changes: 510_000, blockCount: 510_010 });
  assert.equal(scene.history.length, 1);

  assert.deepEqual(await call('undo_redo', { action: 'undo' }), { applied: true, blockCount: 10 });
  assert.deepEqual(scene.snapshot(), original);
  assert.equal(scene.revision, originalRevision);
  assert.deepEqual(await call('undo_redo', { action: 'redo' }), { applied: true, blockCount: 510_010 });
  assert.deepEqual(scene.blocks.get('509,9,99')?.state, { name: 'minecraft:stone' });
});

test('MCP blocks edits and camera moves only for the project playing a replay', async () => {
  const playing = { scene: new BuildScene(emptyProject()) };
  const background = { scene: new BuildScene(emptyProject()) };
  let locked = true;
  let cameraChanges = 0;
  const call = editorMcp(() => playing.scene, {
    access: () => 'read_write',
    replayLocked: (project = playing) => locked && project === playing,
    catalog: () => ({ state: stateOf }),
    frame() { cameraChanges++; },
    cameraInfo: () => ({ cameraChanges }),
    status() {},
  });
  const frozen = playing.scene.snapshot();
  const blocks = [{ pos: [0, 0, 0], state: 'minecraft:stone' }];
  const box = { from: [0, 0, 0], to: [4, 4, 4], state: 'minecraft:stone' };
  const camera = { preset: 'top' };
  await assert.rejects(call('set_blocks', { blocks }), /active replay/);
  await assert.rejects(call('fill_box', box, { project: playing }), /active replay/);
  await assert.rejects(call('set_camera', camera, { project: playing }), /active replay/);
  for (const name of ['remove_box', 'set_block_entity', 'set_raw_block_entity_nbt', 'select_box',
    'paste_selection', 'transform_selection', 'undo_redo', 'save_project']) {
    await assert.rejects(call(name, {}, { project: playing }), /active replay/);
  }
  assert.deepEqual(playing.scene.snapshot(), frozen);
  assert.equal(playing.scene.history.length, 0);
  assert.equal(cameraChanges, 0);
  assert.equal((await call('list_blocks', {}, { project: playing })).total, 0);

  assert.equal((await call('fill_box', box, { project: background })).blockCount, 125);
  assert.equal(playing.scene.blocks.size, 0);
  locked = false;
  assert.equal((await call('fill_box', box, { project: playing })).blockCount, 125);
  assert.deepEqual(await call('set_camera', camera, { project: playing }), { cameraChanges: 1 });
});

test('open_project forwards side_by_side for workspace activation', async () => {
  let requested;
  const session = { id: 'side-by-side-session' };
  const call = editorMcp(() => new BuildScene(emptyProject()), {
    access: () => 'read_write',
    openProject: (args, currentSession) => {
      requested = { args, currentSession };
      return { workspace: { projectId: 'workspace' } };
    },
    status() {},
  });

  assert.deepEqual(await call('open_project', {
    paths: ['west.nbt', 'east.nbt'], side_by_side: true,
  }, { session }), { workspace: { projectId: 'workspace' } });
  assert.deepEqual(requested, {
    args: { paths: ['west.nbt', 'east.nbt'], side_by_side: true }, currentSession: session,
  });
});
