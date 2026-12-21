import test from 'node:test';
import assert from 'node:assert/strict';
import { BuildScene, emptyProject } from '../src/scene.js';
import { WorkspaceScene } from '../src/workspace-scene.js';

const stone = 'minecraft:stone';
const glass = 'minecraft:glass';

function source(min, max, pos = min, format = 'nbt') {
  return {
    file: { format },
    scene: new BuildScene({ ...emptyProject(), editBounds: { min, max }, blocks: [{ pos, state: stone }] }),
  };
}

test('side by side layout uses declared dimensions and keeps batch edits in source history', () => {
  const first = source([-4, 8, 10], [-2, 10, 13]);
  const second = source([10, 20, 30], [11, 23, 31], [11, 20, 30], 'mcstructure');
  const workspace = new WorkspaceScene([first, second]);
  assert.deepEqual(workspace.editBoxes.map(box => [box.min, box.max]), [
    [[0, 0, 0], [2, 2, 3]], [[7, 0, 0], [8, 3, 1]],
  ]);
  assert.deepEqual(workspace.frameBounds.size, [9, 4, 4]);
  workspace.selectBox([0, 0, 0], [8, 0, 0]);
  assert.equal(workspace.paintSelection(glass), 2);
  for (const [project, pos] of [[first, [-4, 8, 10]], [second, [11, 20, 30]]]) {
    assert.equal(project.scene.blocks.get(pos.join(',')).state.name, glass);
  }
  assert.equal(workspace.undo(), true);
  assert.equal(second.scene.blocks.get('11,20,30').state.name, stone);
  assert.equal(workspace.redo(), true);
  assert.equal(first.scene.blocks.get('-4,8,10').state.name, glass);
  first.scene.setBlocks([{ pos: [-2, 10, 13], state: stone }]);
  assert.equal(workspace.blocks.get('2,2,3').state.name, stone);
  assert.equal(workspace.undo(), false);
  workspace.dispose();
  first.scene.setBlocks([{ pos: [-1, 10, 13], state: stone }]);
  assert.equal(workspace.blocks.has('3,2,3'), false);
});

test('workspace rejects gap edits and invalid transforms and preflights edits across files', () => {
  const first = source([0, 0, 0], [1, 1, 1]);
  const second = source([0, 0, 0], [1, 1, 1]);
  const workspace = new WorkspaceScene([first, second]);
  assert.throws(() => workspace.setBlocks([{ pos: [1, 0, 0], state: glass }, { pos: [2, 0, 0], state: glass }]), /边界/);
  assert.throws(() => workspace.fillBox([1, 0, 0], [6, 0, 0], glass), /边界/);
  assert.throws(() => first.scene.setBlocks([{ pos: [2, 0, 0], state: glass }]), /边界/);
  workspace.selectBox([0, 0, 0], [0, 0, 0]);
  assert.throws(() => workspace.transform({ origin: [6, 0, 0] }), /边界/);
  assert.throws(() => workspace.transform({ size: [3, 1, 1] }), /边界/);
  second.scene.blockLimit = 1;
  assert.throws(() => workspace.setBlocks([{ pos: [1, 0, 0], state: glass }, { pos: [7, 0, 0], state: glass }]), /上限/);
  assert.equal(workspace.blocks.size, 2);
  assert.equal(first.scene.history.length, 0);
  workspace.dispose();
});

test('workspace copy and paste preserve raw data and reject cross-edition NBT atomically', () => {
  const first = source([0, 0, 0], [1, 0, 0]);
  const second = source([0, 0, 0], [1, 0, 0], [0, 0, 0], 'mcstructure');
  first.scene.setRawBlockNbt([0, 0, 0], { id: { type: 'string', value: 'example:test' } }, 'java');
  const workspace = new WorkspaceScene([first, second]);
  workspace.selectBox([0, 0, 0], [0, 0, 0]);
  workspace.copySelection();
  assert.throws(() => workspace.pasteSelection([7, 0, 0]), /版别/);
  assert.equal(second.scene.blocks.size, 1);
  assert.equal(workspace.pasteSelection([1, 0, 0]), 1);
  assert.deepEqual(first.scene.blocks.get('1,0,0').rawNbt, first.scene.blocks.get('0,0,0').rawNbt);
  workspace.dispose();
});

test('appending structures preserves workspace bounds, edits and undo history', () => {
  const first = source([0, 0, 0], [1, 0, 0]);
  const second = source([0, 0, 0], [1, 0, 0]);
  const third = source([-3, 4, 5], [-2, 4, 5]);
  const workspace = new WorkspaceScene([first, second]);
  const originalRegions = workspace.editRegions;
  workspace.setBlocks([{ pos: [1, 0, 0], state: glass }]);
  workspace.select(['1,0,0']);

  const appended = workspace.appendSources([first, third, third]);
  assert.deepEqual(appended.sources, [third]);
  assert.deepEqual([...appended.changes.keys()], ['12,0,0']);
  assert.deepEqual(workspace.editRegions.slice(0, 2), originalRegions);
  assert.deepEqual(workspace.editRegions[2].bounds.min, [12, 0, 0]);
  assert.equal(workspace.sourceAt([12, 0, 0]), third);
  assert.equal(workspace.selection.has('1,0,0'), true);
  assert.deepEqual(workspace.appendSources([third]).sources, []);
  assert.equal(third.scene.editBoundsLocks, 1);

  assert.equal(workspace.undo(), true);
  assert.equal(workspace.blocks.has('1,0,0'), false);
  assert.equal(workspace.blocks.has('12,0,0'), true);
  assert.equal(workspace.future.at(-1).afterCount, 4);
  assert.equal(workspace.redo(), true);
  assert.equal(first.scene.blocks.get('1,0,0').state.name, glass);
  workspace.setBlocks([{ pos: [13, 0, 0], state: glass }]);
  assert.equal(third.scene.blocks.get('-2,4,5').state.name, glass);
  assert.throws(() => workspace.setBlocks([{ pos: [14, 0, 0], state: stone }]), /\u8fb9\u754c/);
  workspace.dispose();
  assert.equal(third.scene.editBoundsLocks, 0);
});

test('append preflights a batch before changing workspace membership', () => {
  const first = source([0, 0, 0], [1, 0, 0]);
  const second = source([0, 0, 0], [1, 0, 0]);
  const valid = source([0, 0, 0], [1, 0, 0]);
  const invalid = source([0, 0, 0], [1_000_000, 0, 0]);
  const workspace = new WorkspaceScene([first, second]);

  assert.throws(() => workspace.appendSources([valid, invalid]), /1000000/);
  assert.equal(workspace.editRegions.length, 2);
  assert.equal(workspace.blocks.size, 2);
  assert.equal(valid.scene.editBoundsLocks, 0);
  assert.equal(invalid.scene.editBoundsLocks, 0);
  workspace.dispose();
});
