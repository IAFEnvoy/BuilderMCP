import { boundsOf, boxBetween, cellKey, inBox, point, stateOf } from './scene.js';
import { blockEntityOf, blockEntitySchema } from './block-entities.js';
import { searchBlockColors } from './block-colors.js';
import { effectiveNbt, readStructuredEntity } from './raw-nbt.js';
import { vanillaBlockEntityKind } from './vanilla-block-entities.js';
import specification from './mcp-tools.json' with { type: 'json' };

const readOnlyTools = new Set(specification.tools.filter(tool => tool.annotations.readOnlyHint).map(tool => tool.name));
export const isReadOnlyMcpTool = name => readOnlyTools.has(name);
const replayLockedTools = new Set([
  'set_blocks', 'fill_box', 'remove_box', 'set_block_entity', 'set_raw_block_entity_nbt', 'select_box',
  'paste_selection', 'transform_selection', 'undo_redo', 'set_camera', 'save_project',
  'start_recording', 'stop_recording', 'export_replay',
]);

function page(items, offset = 0, limit = 50, maximum = 1000) {
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > maximum) throw new Error(`offset must be non-negative and limit must be 1–${maximum}.`);
  return { total: items.length, offset, items: items.slice(offset, offset + limit), nextOffset: offset + limit < items.length ? offset + limit : null };
}

export function editorMcp(activeScene, editor) {
  const edition = (project, pos) => editor.edition?.(project, pos) ?? 'java';
  const blockAt = (scene, pos) => {
    const block = scene.blocks.get(cellKey(point(pos)));
    if (!block) throw new Error('No block exists at the requested position.');
    return block;
  };
  const handlers = {
    get_scene: (_, scene, { project, session }) => ({
      ...editor.projectInfo(project), blockLimit: scene.blockLimit, language: editor.catalog().locale, bounds: scene.bounds,
      editBounds: scene.editRegions ?? (scene.editBoxes ?? []).map(bounds => ({ bounds })),
      selection: { count: scene.selection.size, bounds: boundsOf(scene.selected) },
      camera: editor.cameraInfo(project), resourcePacks: editor.packs(), openProjects: editor.openProjects(),
      ...(session && { session: { id: session.id, projectId: session.project?.id ?? null } }),
    }),
    claim_project: (args, _, { session }) => editor.claimProject(args, session),
    release_project: (_, __, { session }) => editor.releaseProject(session),
    new_project: (args, _, { session }) => editor.newProject(args, session),
    open_project: (args, _, { session }) => editor.openProject(args, session),
    test_jigsaw_generation: (args, _, { project, session }) => editor.testJigsawGeneration(args, project, session),
    save_project: (args, _, { project }) => editor.saveProject(args, project),
    import_resource_pack: args => editor.importResourcePack(args),
    list_blocks: ({ from, to, offset, limit }, scene) => {
      const bounds = from === undefined && to === undefined ? null : boxBetween(point(from), point(to));
      const blocks = [...scene.blocks.values()].filter(({ pos }) => !bounds || inBox(pos, bounds));
      blocks.sort((a, b) => a.pos[1] - b.pos[1] || a.pos[2] - b.pos[2] || a.pos[0] - b.pos[0]);
      const result = page(blocks, offset, limit);
      result.items = result.items.map(({ rawNbt, ...block }) => rawNbt ? { ...block, hasRawNbt: true } : block);
      return result;
    },
    get_block_entity_schema: ({ block_id }, scene, { project }) => {
      if (typeof block_id !== 'string') throw new Error('Provide a block_id string.');
      const state = stateOf(block_id);
      const currentEdition = edition(project);
      const kind = currentEdition === 'java' ? vanillaBlockEntityKind(state.name) : null;
      return { blockId: state.name, edition: currentEdition, dataVersion: scene.dataVersion, kind,
        schema: kind ? blockEntitySchema(state, scene.dataVersion) : null };
    },
    get_block_entity: ({ pos, include_raw = false }, scene, { project }) => {
      if (typeof include_raw !== 'boolean') throw new Error('include_raw must be a boolean.');
      const block = blockAt(scene, pos);
      const currentEdition = edition(project, pos);
      const dataVersion = scene.dataVersionAt(pos);
      const data = { pos: block.pos, state: block.state, edition: currentEdition, dataVersion,
        blockEntity: (currentEdition === 'java' ? readStructuredEntity(block, dataVersion) : block.blockEntity) ?? null };
      if (include_raw) data.rawNbt = effectiveNbt(block, dataVersion, currentEdition);
      return data;
    },
    set_block_entity: ({ pos, data }, scene, { project }) => {
      const block = blockAt(scene, pos);
      if (edition(project, block.pos) !== 'java' || !Object.keys(blockEntitySchema(block.state, scene.dataVersionAt(block.pos))?.properties ?? {}).length) {
        throw new Error('This block has no editable block entity fields in the active edition.');
      }
      if (data === undefined) throw new Error('Provide data or null.');
      return { changes: scene.setBlocks([{ pos: block.pos, state: block.state, blockEntity: data }]) };
    },
    set_raw_block_entity_nbt: ({ pos, nbt }, scene, { project }) => ({ changes: scene.setRawBlockNbt(pos, nbt, edition(project, pos)) }),
    search_palette: ({ query = '', mod_id, offset, limit }) => {
      if (typeof query !== 'string' || query.length > 256) throw new Error('query must be a string of at most 256 characters.');
      if (mod_id !== undefined && (typeof mod_id !== 'string' || !/^[a-z0-9_.-]+$/.test(mod_id))) {
        throw new Error('mod_id must be a Minecraft resource namespace, e.g. minecraft.');
      }
      const blocks = editor.catalog().find(query, 'all', mod_id);
      return page(blocks.map(({ name, label, state, properties }) => ({ name, label, state, properties })), offset, limit, 100);
    },
    search_palette_by_color: args => searchBlockColors(editor.catalog(), args),
    set_blocks: ({ blocks }, scene, { project }) => {
      if (!Array.isArray(blocks) || blocks.length > 20_000) throw new Error('Provide a blocks array with up to 20,000 entries.');
      if (blocks.some(block => block?.blockEntity != null && edition(project, point(block.pos)) !== 'java')) {
        throw new Error('Structured block entity data applies to Java projects.');
      }
      const catalog = editor.catalog();
      const changes = scene.setBlocks(blocks.map(block => ({ ...block, state: block.state === null ? null : catalog.state(block.state) })));
      return { changes, blockCount: scene.blocks.size };
    },
    fill_box: ({ from, to, state, hollow = false }, scene) => {
      if (typeof hollow !== 'boolean') throw new Error('hollow must be a boolean.');
      return { changes: scene.fillBox(from, to, editor.catalog().state(state), hollow), blockCount: scene.blocks.size };
    },
    remove_box: ({ from, to }, scene) => ({ changes: scene.removeBox(from, to), blockCount: scene.blocks.size }),
    select_box: ({ from, to }, scene) => ({ count: scene.selectBox(from, to), bounds: boundsOf(scene.selected) }),
    copy_selection: (_, scene, { session }) => session ? scene.copySelection(session.clipboard) : editor.copySelection(),
    paste_selection: ({ origin }, scene, { session }) => ({ changes: scene.pasteSelection(origin, session?.clipboard), count: scene.selection.size, bounds: boundsOf(scene.selected) }),
    transform_selection: (args, scene) => ({ changes: scene.transform(args), count: scene.selection.size, bounds: boundsOf(scene.selected) }),
    undo_redo: ({ action }, scene, { project }) => {
      if (action !== 'undo' && action !== 'redo') throw new Error('action must be undo or redo.');
      return { applied: editor.applyHistory(action, project), blockCount: scene.blocks.size };
    },
    start_recording: (_, __, { project }) => editor.startRecording(project),
    stop_recording: (_, __, { project }) => editor.stopRecording(project),
    export_replay: (args, _, { project }) => editor.exportReplay(args, project),
    get_replay_export: args => editor.getReplayExport(args),
    set_camera: ({ preset, position, target, projection }, _, { project }) => {
      const explicitPose = position !== undefined || target !== undefined;
      if (preset !== undefined) {
        if (explicitPose) throw new Error('Choose a preset or an explicit camera position and target.');
        editor.frame(preset, projection, project);
      } else if (explicitPose) {
        editor.setCamera(position, target, projection, project);
      } else if (projection !== undefined) {
        editor.setProjection(projection, project);
      } else {
        throw new Error('Provide a preset, projection, or a camera position and target.');
      }
      return editor.cameraInfo(project);
    },
    capture_screenshot: ({ width, transparent = false }, _, { project }) => {
      if (typeof transparent !== 'boolean') throw new Error('transparent must be a boolean.');
      return editor.capture(width, { transparent }, project);
    },
    render_block_states: ({ states, follow_camera = false }, _, { project }) => {
      if (!Array.isArray(states) || states.length < 1 || states.length > 32) throw new Error('Provide a states array with 1–32 entries.');
      if (typeof follow_camera !== 'boolean') throw new Error('follow_camera must be a boolean.');
      const catalog = editor.catalog();
      const entries = states.map(input => {
        const entry = input && typeof input === 'object' && Object.hasOwn(input, 'state') ? input : { state: input };
        const state = catalog.state(entry.state);
        return { state, blockEntity: blockEntityOf(state, entry.blockEntity) };
      });
      return editor.renderBlockStates(entries, follow_camera, project);
    },
    export_structure: ({ format }, scene) => editor.exportStructure(scene, format),
  };
  return async (name, args, context = {}) => {
    if (!Object.hasOwn(handlers, name)) throw new Error(`Unknown tool ${name}`);
    const access = editor.access();
    if (access === 'disabled') throw new Error('MCP access is disabled in the editor’s settings.');
    if (access === 'read_only' && !readOnlyTools.has(name)) {
      throw new Error('This tool requires read/write MCP access. The editor is in read-only mode.');
    }
    if (replayLockedTools.has(name) && editor.replayLocked?.(context.project)) {
      throw new Error('Finish or stop the active replay or replay video rendering before editing this project.');
    }
    const result = await handlers[name](args, context.project?.scene ?? activeScene(), context);
    if (['set_blocks', 'fill_box', 'remove_box', 'paste_selection', 'transform_selection'].includes(name)) editor.status('MCP 修改了场景');
    return result;
  };
}
