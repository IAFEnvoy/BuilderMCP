import { BuildScene, boundsOf, boxBetween, cellKey, emptyProject, inBox, point } from './scene.js';

const GAP = 4;

const translate = (pos, offset, sign = 1) => pos.map((n, axis) => n + sign * offset[axis]);
const moveBlock = (block, offset, sign) => block && { ...block, pos: translate(block.pos, offset, sign) };

export class WorkspaceScene extends BuildScene {
  #members = [];
  #unsubscribes = [];
  #editingSources = false;

  constructor(sources, clipboard, blockLimit) {
    super({ ...emptyProject(sources[0].scene.dataVersion), name: '并排编辑' }, clipboard, blockLimit);
    this.appendSources(sources);
  }

  appendSources(sources) {
    const existing = new Set(this.#members.map(({ source }) => source));
    const additions = [...new Set(sources)].filter(source => !existing.has(source));
    const last = this.#members.at(-1);
    let x = last ? last.box.max[0] + GAP + 1 : 0;
    const changes = new Map();
    const members = additions.map(source => {
      const { scene } = source;
      const bounds = scene.editBounds;
      if (!bounds) throw new Error(`「${scene.name}」需要有效的导入边界。`);
      const { min, max } = bounds;
      const offset = [x - min[0], -min[1], -min[2]];
      const box = boxBetween(point(translate(min, offset)), point(translate(max, offset)));
      x = box.max[0] + GAP + 1;
      for (const block of scene.blocks.values()) {
        if (!inBox(block.pos, bounds)) throw new Error(`「${scene.name}」已有方块超出导入边界，请先移回边界内。`);
        const after = moveBlock(block, offset);
        changes.set(cellKey(after.pos), { before: null, after });
      }
      return { source, scene, offset, box };
    });

    for (const member of members) {
      this.#members.push(member);
      member.scene.editBoundsLocks++;
      this.#unsubscribes.push(member.scene.onChange(change => this.#sourceChanged(member, change)));
    }
    for (const [key, { after }] of changes) this.blocks.set(key, after);
    // Earlier edits still apply at the same coordinates and now share the scene with these blocks.
    for (const step of [...this.history, ...this.future]) {
      step.beforeCount += changes.size;
      step.afterCount += changes.size;
    }
    return { sources: additions, changes };
  }

  get editBoxes() { return this.#members.map(({ box }) => box); }

  get editRegions() {
    return this.#members.map(({ source, box }) => ({
      projectId: source.id,
      name: source.scene.name,
      path: source.file.path,
      format: source.file.format,
      bounds: box,
      sourceBounds: source.scene.editBounds,
    }));
  }

  get frameBounds() {
    return boundsOf(this.editBoxes.flatMap(({ min, max }) => [{ pos: min }, { pos: max }]));
  }

  #memberAt(pos) {
    // Each member occupies a distinct, sorted interval along X.
    let low = 0;
    let high = this.#members.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.#members[middle].box.max[0] < pos[0]) low = middle + 1;
      else high = middle;
    }
    const member = this.#members[low];
    return member && inBox(pos, member.box) ? member : undefined;
  }

  sourceAt(pos) { return this.#memberAt(pos)?.source; }

  dataVersionAt(pos) { return this.#memberAt(pos)?.scene.dataVersion ?? this.dataVersion; }

  assertEditBox(min, max = min) {
    const member = this.#memberAt(min);
    if (!member || !inBox(max, member.box)) throw new Error('操作必须位于同一栋建筑的导入边界内。');
  }

  assertTransformBox(source, min, max) {
    this.assertEditBox(source.min, source.max);
    this.assertEditBox(min, max);
    if (this.#memberAt(source.min) !== this.#memberAt(min)) throw new Error('变换不能把建筑移出自己的边界。');
  }

  #copySources() {
    this.blocks.clear();
    for (const { scene, offset } of this.#members) {
      for (const block of scene.blocks.values()) {
        const placed = moveBlock(block, offset);
        this.blocks.set(cellKey(placed.pos), placed);
      }
    }
  }

  #sourceChanged({ offset }, { reset, changes, side }) {
    if (this.#editingSources || (!reset && !changes)) return;
    this.history = [];
    this.future = [];
    this.revision = ++this.lastRevision;
    if (reset) {
      this.#copySources();
      this.selection.clear();
      this.notify({ reset: true });
      return;
    }
    const translated = new Map();
    for (const { before, after } of changes.values()) {
      const change = { before: moveBlock(before, offset), after: moveBlock(after, offset) };
      const key = cellKey((change.before ?? change.after).pos);
      translated.set(key, change);
      if (change[side]) this.blocks.set(key, change[side]);
      else {
        this.blocks.delete(key);
        this.selection.delete(key);
      }
    }
    this.notify({ changes: translated, side });
  }

  #updateSources(action) {
    this.#editingSources = true;
    try { return action(); }
    finally { this.#editingSources = false; }
  }

  apply(updates, selection) {
    const { changes, count } = this.prepareUpdates(updates);
    if (!changes.size) return 0;
    const grouped = new Map();
    for (const { before, after } of changes.values()) {
      const pos = (after ?? before).pos;
      const member = this.#memberAt(pos);
      const edition = member.source.file?.format === 'mcstructure' ? 'bedrock' : 'java';
      if (after && ((after.rawNbt && after.rawNbt.edition !== edition) || (edition === 'bedrock' && after.blockEntity))) {
        throw new Error('方块实体数据须与目标文件的 Minecraft 版别一致。');
      }
      if (!grouped.has(member)) grouped.set(member, new Map());
      grouped.get(member).set(cellKey(translate(pos, member.offset, -1)), moveBlock(after, member.offset, -1));
    }
    const prepared = [...grouped].map(([{ scene }, updates]) => ({ scene, ...scene.prepareUpdates(updates) }));
    const sourceEntries = this.#updateSources(() => prepared.map(({ scene, changes, count }) => {
      scene.commit(changes, scene.selection, undefined, count);
      return { scene, entry: scene.history.at(-1) };
    }));
    super.commit(changes, selection, undefined, count);
    this.history.at(-1).sourceEntries = sourceEntries;
    return changes.size;
  }

  #restoreSources(action, stack, side) {
    const step = this[stack].at(-1);
    if (!step) return false;
    this.checkBlockCount(step[`${side}Count`]);
    for (const { scene, entry } of step.sourceEntries) {
      if (scene[stack].at(-1) !== entry) throw new Error('源文件的编辑历史已变更。');
      scene.checkHistoryStep(entry, side);
    }
    this.#updateSources(() => {
      for (const { scene } of step.sourceEntries) scene[action]();
    });
    return super[action]();
  }

  undo() { return this.#restoreSources('undo', 'history', 'before'); }
  redo() { return this.#restoreSources('redo', 'future', 'after'); }

  dispose() {
    for (const unsubscribe of this.#unsubscribes) unsubscribe();
    for (const { scene } of this.#members) scene.editBoundsLocks--;
  }
}
