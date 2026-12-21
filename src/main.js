import {
  Box, Boxes, BoxSelect, Check, ChevronDown, CircleAlert, CircleDot, CircleHelp, ClipboardPaste, Copy,
  Download, Eraser, FileBox, FilePlus, FolderArchive, FolderOpen, Grid3x3, GripVertical, ImageDown, Languages, Layers, Mouse, MousePointer2,
  Move3d, Package, PackagePlus, PaintBucket, Pipette, Play, Plus, Redo2, RefreshCw, Replace, RotateCcw, RotateCw,
  Save, Scan, ScanLine, Search, Settings2, SlidersHorizontal, Square, SquareDashedMousePointer, Star, Trash2, Undo2, X, createElement,
} from 'lucide';
import { isAbsolute } from '@tauri-apps/api/path';
import { getCurrentWindow } from '@tauri-apps/api/window';
import Sortable from 'sortablejs';
import './styles.css';
import { bindBlockEntityEditor } from './block-entity-editor.js';
import { bindColorPalette } from './color-palette.js';
import {
  chooseStructureFiles, chooseStructureSavePath, configureMcp, connectMcp, decodeBase64, desktop, fileInfo,
  minecraftTranslations, PACK_ARCHIVE_FORMATS, packsOnDisk, readStructureFile, resolveStructurePath, safeFilename,
  saveFile, saveReplayFile, saveStructureFile, structureFileInfo, STRUCTURE_FORMATS,
} from './desktop.js';
import { editorMcp, isReadOnlyMcpTool } from './editor-mcp.js';
import { bindHeaderMenus } from './header-menus.js';
import { randomJigsawSeed } from './jigsaw-generation.js';
import { bindJigsawTest } from './jigsaw-preview.js';
import { runMcpJigsaw } from './jigsaw-mcp.js';
import { DEFAULT_LOCALE, ENGLISH_LOCALE, LOCALE_KEY, localeName, normalizeLocale } from './locales.js';
import { McpSessions } from './mcp-sessions.js';
import { dataVersionFor, minecraftVersionFor, MINECRAFT_RELEASES } from './minecraft-versions.js';
import { ModelPreview } from './model-preview.js';
import { editGroup, restoreGroups } from './pack-groups.js';
import { BlockCatalog, loadArchive } from './resource-pack.js';
import { WorkspaceScene } from './workspace-scene.js';
import { BuildScene, boundsOf, cellKey, DEFAULT_BLOCK_LIMIT, emptyProject, MAX_COORDINATE, samePoint } from './scene.js';
import { DEFAULT_CAMERA_PRESET, drawCompass, Viewport } from './viewport.js';

const byId = id => document.getElementById(id);
const headerMenus = bindHeaderMenus(byId('topbar'));
const palette = byId('palette');
const paletteScroll = byId('palette-scroll');
const paletteSearch = byId('palette-search');
const paletteHighlight = byId('palette-highlight');
const paletteFavorites = byId('palette-favorites');
const brushPopover = byId('brush-popover');
const brushFields = byId('brush-properties');
const modIdFilter = byId('block-mod-id');
const unsavedDialog = byId('unsaved-dialog');
const fileProgress = byId('file-progress');
const settingsDialog = byId('app-settings-dialog');
const settingsLanguage = byId('settings-language');
const settingsVersion = byId('settings-minecraft-version');
const settingsLimit = byId('settings-block-limit');
const settingsError = byId('app-settings-error');
const packList = byId('pack-list');
const packImportButtons = document.querySelectorAll('[data-pack-type]');
const packProgressPanels = document.querySelectorAll('[data-pack-progress]');
const toolButtons = document.querySelectorAll('[data-tool]');
const recordButton = byId('record-edits');
const replayButton = byId('replay-edits');
const replayProgress = byId('replay-progress');
const viewportFps = byId('viewport-fps');
const playbackLocks = document.querySelectorAll('.library, .inspector, #work-layer, #tools, #frame, .viewbar [data-preset]');
const projectionButtons = document.querySelectorAll('[data-projection]');
const presetButtons = document.querySelectorAll('[data-preset]');
const compass = byId('compass');
const compassEndpoints = new Map([...document.querySelectorAll('[data-axis-view]')].map(button => [button.dataset.axisView, button]));
const brushTools = new Set(['place', 'replace', 'fill']);
const PALETTE_PAGE_SIZE = 120;
const BLOCK_COUNT_WARNING = 1_000_000;
const APP_SETTINGS_KEY = 'buildermcp.appSettings';
const FAVORITES_KEY = 'buildermcp.blockFavorites';
const MCP_ACCESS_KEY = 'buildermcp.mcpAccess';
const REPLAY_STEP_MS = 200;
const modelPreview = new ModelPreview();
const icons = {
  box: Box, boxes: Boxes, 'box-select': BoxSelect, check: Check, 'chevron-down': ChevronDown,
  'circle-alert': CircleAlert, 'circle-dot': CircleDot, 'circle-help': CircleHelp, 'clipboard-paste': ClipboardPaste, copy: Copy, download: Download,
  eraser: Eraser, 'file-box': FileBox, 'file-plus': FilePlus, 'folder-archive': FolderArchive, 'folder-open': FolderOpen,
  'grid-3x3': Grid3x3, 'grip-vertical': GripVertical, 'image-down': ImageDown,
  languages: Languages, layers: Layers, mouse: Mouse, 'mouse-pointer-2': MousePointer2, 'move-3d': Move3d, package: Package,
  'package-plus': PackagePlus, 'paint-bucket': PaintBucket, pipette: Pipette, play: Play, plus: Plus, 'redo-2': Redo2, 'refresh-cw': RefreshCw, replace: Replace,
  'rotate-ccw': RotateCcw, 'rotate-cw': RotateCw, save: Save, scan: Scan, 'scan-line': ScanLine, search: Search,
  'settings-2': Settings2, 'sliders-horizontal': SlidersHorizontal, square: Square, 'square-dashed-mouse-pointer': SquareDashedMousePointer,
  star: Star, 'trash-2': Trash2, 'undo-2': Undo2, x: X,
};

function icon(name) {
  return createElement(icons[name], { 'aria-hidden': 'true' });
}

for (const element of document.querySelectorAll('[data-icon]')) {
  const svg = icon(element.dataset.icon);
  svg.setAttribute('class', element.className);
  element.replaceWith(svg);
}

const projectClipboard = { selection: null };
let appSettings = readAppSettings();
let activeProject = createProjectTab(emptyProject(dataVersionFor(appSettings.minecraftVersion)), null, true);
const projectTabs = [activeProject];
const mcpSessions = new McpSessions(renderMcpSessions);
let build = activeProject.scene;
let unobserveScene;
let catalog = new BlockCatalog([], appSettings.locale);
const refreshColorPalette = bindColorPalette(() => catalog, state => chooseBrush(state, true));
let officialVersion = null;
let officialLocales = [];
let officialLanguages = new Map();
const languageRequests = new Set();
let brush = null;
let brushEntity;
let brushPopoverTile;
let tool = 'select';
let category = 'all';
let favoritesOnly = false;
let favoriteBlocks = readBlockFavorites();
let firstCorner = null;
let focusPreset = DEFAULT_CAMERA_PRESET;
let paletteLimit = PALETTE_PAGE_SIZE;
let paletteCatalog;
let packs = new Map();
const packSources = new Map();
const groupKey = 'builder-mcp.pack-groups.v1';
let groupState = restoreGroups(null, []);
const groupSelect = byId('pack-group');
const groupForm = byId('pack-group-form');
const groupName = byId('pack-group-name');
const currentGroup = () => groupState.groups[groupState.active];
let packBusy = false;
let packQueue = Promise.resolve();
let projectBusy = false;
let recording = null;
let lastRecording = null;
let playback = null;
let activeReplayExport = null;
const replayExports = new Map();
let mcp = { url: '', error: desktop ? '' : '请使用桌面应用启动 MCP 服务。' };
let viewport;
let toastTimer;
const mcpAccessModes = {
  disabled: { label: '已禁用', note: '拒绝所有 MCP 工具调用。' },
  read_only: { label: '只读', note: '可查看项目、方块、截图、模型预览和回放导出进度。' },
  read_write: { label: '读写', note: '可编辑场景、操作视图并打开、保存或导出文件。' },
};
const storedMcpAccess = localStorage.getItem(MCP_ACCESS_KEY);
let mcpAccess = Object.hasOwn(mcpAccessModes, storedMcpAccess) ? storedMcpAccess : 'read_write';
let mcpSettingsBusy = false;
let allowMcpPackImport = false;

const tools = {
  select: '点击选择，Shift + 点击多选',
  place: '点击放置方块',
  replace: '点击已有方块替换，点击选区内的方块可替换整个选区',
  erase: '点击擦除方块',
  box: '点击框选区域的第一个角点',
  fill: '点击填充区域的第一个角点',
  pick: '点击吸取方块及其状态',
  paste: '左键确认粘贴，Esc 取消',
};

function status(message) {
  byId('status-message').textContent = message;
}

function toast(message, error = false) {
  const element = byId('toast');
  clearTimeout(toastTimer);
  element.classList.toggle('error', error);
  element.replaceChildren(icon(error ? 'circle-alert' : 'check'), document.createTextNode(message));
  element.hidden = false;
  toastTimer = setTimeout(() => { element.hidden = true; }, error ? 6500 : 2900);
}

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

function handleError(error) {
  toast(errorMessage(error), true);
}

function onClick(id, action) {
  byId(id).addEventListener('click', async event => {
    try { await action(event); }
    catch (error) { handleError(error); }
  });
}

function isProjectDirty(project = activeProject) {
  return project.sources ? project.sources.some(isProjectDirty) : project.scene.revision !== project.savedRevision;
}

function toggleTool(next) {
  if (!brush && brushTools.has(next)) {
    status('请先在方块库选择方块');
    return;
  }
  tool = next;
  firstCorner = null;
  for (const button of toolButtons) button.setAttribute('aria-pressed', String(button.dataset.tool === tool));
  status(tools[tool]);
  viewport?.setHover(null);
  viewport?.invalidate();
}

function chooseBrush(state, switchTool = false, entity) {
  brushPopover.hidePopover();
  const previous = brush?.name;
  brush = state ? catalog.state(state) : null;
  brushEntity = brush ? entity : undefined;
  if (!brush && brushTools.has(tool)) toggleTool('select');
  if (brush && switchTool && !brushTools.has(tool)) toggleTool('place');
  for (const button of toolButtons) {
    if (brushTools.has(button.dataset.tool)) button.disabled = !brush;
  }
  for (const tile of palette.querySelectorAll('[data-block]')) {
    const name = tile.dataset.block;
    if (name !== previous && name !== brush?.name) continue;
    const block = catalog.blocks.get(name);
    if (block) renderPaletteTile(tile, block);
  }
}

function blockThumbnail(state, inventory, entity) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  canvas.setAttribute('aria-hidden', 'true');
  modelPreview.draw(catalog, state, canvas, inventory, entity).catch(() => {});
  return canvas;
}

function brushPropertyOptions(block, state) {
  return Object.entries(block.properties).filter(([key, values]) => {
    const current = state.properties?.[key] ?? values[0];
    return values.some(value => value !== current);
  });
}

function updatePaletteTileLabel(tile, block) {
  const label = tile.lastElementChild;
  if (label.textContent !== block.label) label.textContent = block.label;
  tile.title = `${block.label}\n${block.name}${tile.hasAttribute('aria-haspopup') ? '\n点击设置画笔属性' : ''}`;
}

function renderPaletteTile(tile, block) {
  const active = block.name === brush?.name;
  const state = active ? brush : block.state;
  const entity = active ? brushEntity : undefined;
  tile.setAttribute('aria-pressed', String(active));
  if (brushPropertyOptions(block, state).length) {
    tile.setAttribute('aria-haspopup', 'dialog');
    tile.setAttribute('aria-controls', brushPopover.id);
    tile.setAttribute('aria-expanded', String(brushPopoverTile === tile));
  } else {
    for (const attribute of ['aria-haspopup', 'aria-controls', 'aria-expanded']) tile.removeAttribute(attribute);
  }
  updatePaletteTileLabel(tile, block);
  const canvas = tile.querySelector('canvas');
  if (!canvas) {
    tile.prepend(blockThumbnail(state, !active, entity));
    return;
  }

  // Keep the existing image visible while preparing a new state off the click handler.
  const source = catalog;
  setTimeout(() => {
    const current = brush?.name === block.name ? brush : block.state;
    if (!tile.isConnected || source !== catalog || current !== state) return;
    modelPreview.draw(source, state, canvas, !active, entity).catch(() => {});
  }, 0);
}

function resetPalette() {
  paletteLimit = PALETTE_PAGE_SIZE;
  renderPalette();
}

function readBlockFavorites() {
  try {
    const names = JSON.parse(localStorage.getItem(FAVORITES_KEY));
    if (Array.isArray(names)) return new Set(names.filter(name => typeof name === 'string'));
  } catch (error) {
    console.warn('Could not read block favorites', error);
  }
  return new Set();
}

function updateFavoriteButton(button, block) {
  const saved = favoriteBlocks.has(block.name);
  button.setAttribute('aria-label', `收藏 ${block.label}`);
  button.setAttribute('aria-pressed', String(saved));
  button.title = saved ? '取消收藏' : '收藏方块';
}

function updateSearchHighlight() {
  if (!viewport) return;
  const query = paletteSearch.value.trim();
  const match = paletteHighlight.checked && query ? catalog.searchMatcher(query, category, modIdFilter.value) : null;
  viewport.setSearchHighlight(match && favoritesOnly ? name => favoriteBlocks.has(name) && match(name) : match);
}

function renderPalette(resetScroll = true) {
  if (paletteCatalog !== catalog) {
    brushPopover.hidePopover();
    palette.replaceChildren();
    paletteCatalog = catalog;
  }
  updateSearchHighlight();
  const found = catalog.find(paletteSearch.value, category, modIdFilter.value);
  const matches = favoritesOnly ? found.filter(block => favoriteBlocks.has(block.name)) : found;
  const visible = matches.slice(0, paletteLimit);
  byId('palette-count').textContent = matches.length.toLocaleString();
  if (resetScroll) paletteScroll.scrollTop = 0;
  const visibleNames = new Set(visible.map(block => block.name));
  const cards = new Map();
  for (const tile of palette.querySelectorAll('[data-block]')) {
    const card = tile.parentElement;
    if (visibleNames.has(tile.dataset.block)) cards.set(tile.dataset.block, card);
    else {
      if (tile === brushPopoverTile) brushPopover.hidePopover();
      card.remove();
    }
  }

  const more = palette.querySelector('.palette-more');
  palette.querySelector('.palette-message')?.remove();
  if (!matches.length) {
    more?.remove();
    const empty = document.createElement('p');
    empty.className = 'palette-message';
    empty.textContent = catalog.blocks.size ? '没有匹配的方块' : '导入资源包以加载方块';
    if (catalog.blocks.size && favoritesOnly) {
      empty.textContent = favoriteBlocks.size ? '没有匹配的收藏方块' : '暂无收藏方块';
    }
    palette.append(empty);
    return;
  }

  let next = palette.firstElementChild;
  for (const block of visible) {
    let card = cards.get(block.name);
    if (card) updatePaletteTileLabel(card.firstElementChild, block);
    else {
      card = document.createElement('div');
      card.className = 'palette-card';
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'tile';
      tile.dataset.block = block.name;
      tile.append(document.createElement('span'));
      renderPaletteTile(tile, block);
      const favorite = document.createElement('button');
      favorite.type = 'button';
      favorite.className = 'tile-favorite';
      favorite.append(icon('star'));
      card.append(tile, favorite);
    }
    updateFavoriteButton(card.lastElementChild, block);
    if (card !== next) palette.insertBefore(card, next);
    next = card.nextElementSibling;
  }
  if (visible.length === matches.length) more?.remove();
  else if (!more) {
    const button = document.createElement('button');
    button.className = 'button subtle palette-more';
    button.textContent = '显示更多';
    button.addEventListener('click', () => { paletteLimit += PALETTE_PAGE_SIZE; renderPalette(false); });
    palette.append(button);
  }
  positionBrushPopover();
}

function showBrushPopover(tile, block, focusField) {
  const properties = brushPropertyOptions(block, brush);
  if (!properties.length) return;

  brushFields.replaceChildren();
  for (const [key, options] of properties) {
    const current = brush.properties?.[key] ?? options[0];
    const values = new Set(options);
    values.add(current);
    const select = document.createElement('select');
    for (const value of values) select.add(new Option(value, value));
    select.value = current;
    select.addEventListener('change', () => {
      brush = catalog.state({ name: brush.name, properties: { ...brush.properties, [key]: select.value } });
      renderPaletteTile(tile, block);
    });
    brushFields.append(statePropertyRow(key, select));
  }

  brushPopoverTile = tile;
  brushPopover.showPopover({ source: tile });
  tile.setAttribute('aria-expanded', 'true');
  positionBrushPopover();
  if (focusField) brushFields.querySelector('select').focus({ preventScroll: true });
}

function positionBrushPopover() {
  if (!brushPopoverTile) return;
  const rect = brushPopoverTile.getBoundingClientRect();
  const clip = paletteScroll.getBoundingClientRect();
  if (rect.bottom <= clip.top || rect.top >= clip.bottom) {
    brushPopover.hidePopover();
    return;
  }
  const gap = 8;
  const width = brushPopover.offsetWidth;
  const left = rect.right + width + 2 * gap <= window.innerWidth ? rect.right + gap : rect.left - width - gap;
  brushPopover.style.left = `${Math.max(gap, left)}px`;
  brushPopover.style.top = `${Math.max(gap, Math.min(rect.top, window.innerHeight - brushPopover.offsetHeight - gap))}px`;
}

function statePropertyRow(key, field, title = key) {
  const label = document.createElement('label');
  label.className = 'property';
  const caption = document.createElement('span');
  caption.textContent = caption.title = title;
  field.name = key;
  label.append(caption, field);
  return label;
}

function axisInputs(id, min) {
  return ['X', 'Y', 'Z'].map(axis => {
    const label = document.createElement('label');
    const marker = document.createElement('span');
    marker.textContent = axis;
    const input = document.createElement('input');
    input.type = 'number';
    input.step = '1';
    input.min = String(min);
    input.max = String(MAX_COORDINATE);
    input.required = true;
    input.setAttribute('aria-label', `${id === 'transform-origin' ? '原点' : '尺寸'} ${axis}`);
    label.append(marker, input);
    byId(id).append(label);
    return input;
  });
}

const originFields = axisInputs('transform-origin', -MAX_COORDINATE);
const sizeFields = axisInputs('transform-size', 1);
let selectionBounds;
let inspectedSelection = [];

const selectionStatePanel = byId('selection-state');
const selectionStateFields = byId('selection-state-fields');

function renderSelectedBlock(selected) {
  const first = selected[0];
  const name = first?.state.name;
  const sameType = Boolean(name) && selected.every(({ state }) => state.name === name);
  byId('selected-block-card').hidden = !sameType;
  byId('selected-block-mixed').hidden = !first || sameType;
  if (!sameType) return;

  byId('selected-block-name').textContent = catalog.label(name);
  byId('selected-block-id').textContent = byId('selected-block-id').title = name;
  const multiple = selected.length > 1;
  const state = multiple ? catalog.blocks.get(name)?.state ?? first.state : first.state;
  byId('selected-block-thumbnail').replaceChildren(blockThumbnail(state, multiple, multiple ? undefined : first.blockEntity));
}

function renderSelectionState(selected, force = false) {
  if (!force && selected.length === inspectedSelection.length && selected.every((block, i) => block === inspectedSelection[i])) return;
  inspectedSelection = selected;
  selectionStatePanel.hidden = !selected.length;
  renderSelectedBlock(selected);
  const properties = catalog.selectionProperties(selected);
  const fields = selectionStateFields.querySelectorAll('input, select');
  const reuseFields = properties.length > 0 && properties.length === fields.length &&
    properties.every(({ key, options }, i) => fields[i].name === key && fields[i].matches(options ? 'select' : 'input'));
  const rows = properties.map(({ key, value, options }, i) => {
    const field = reuseFields ? fields[i] : document.createElement(options ? 'select' : 'input');
    if (options) {
      const hasCurrent = options.includes(value);
      const choices = options.map(choice => new Option(choice, choice));
      if (!hasCurrent) {
        const current = new Option(value ?? '混合值', '');
        current.disabled = true;
        choices.unshift(current);
      }
      field.replaceChildren(...choices);
      field.value = hasCurrent ? value : '';
      field.disabled = hasCurrent && options.length === 1;
    } else {
      field.value = value ?? '';
      field.placeholder = value === undefined ? '混合值' : '';
      field.maxLength = 64;
    }
    return reuseFields ? field.parentElement : statePropertyRow(key, field);
  });
  if (reuseFields) return;
  if (!rows.length && selected.length) {
    const empty = document.createElement('p');
    empty.className = 'property-empty';
    empty.textContent = selected.length === 1 ? '无可调方块状态' : '选区没有共有的方块状态';
    rows.push(empty);
  }
  selectionStateFields.replaceChildren(...rows);
}

selectionStateFields.addEventListener('change', ({ target: field }) => {
  const key = field.name;
  const value = field.value.trim();
  if (!value) {
    renderSelectionState(inspectedSelection, true);
    return;
  }
  try {
    const updates = [];
    for (const { pos, state } of inspectedSelection) {
      const properties = state.properties ?? {};
      const current = Object.hasOwn(properties, key) ? properties[key] : catalog.stateProperties(state.name)[key]?.[0];
      if (current !== value) updates.push({ pos, state: { ...state, properties: { ...properties, [key]: value } } });
    }
    const changes = build.setBlocks(updates);
    if (changes) status(`已修改 ${changes.toLocaleString()} 个方块的状态`);
    else field.value = value;
  } catch (error) {
    renderSelectionState(inspectedSelection, true);
    handleError(error);
  }
});

selectionStateFields.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.isComposing && event.target.matches('input')) {
    event.preventDefault();
    event.target.blur();
  }
});

function projectEdition(project = activeProject, pos) {
  const source = pos && project.scene.sourceAt?.(pos);
  return (source ?? project.sources?.[0] ?? project).file?.format === 'mcstructure' ? 'bedrock' : 'java';
}
const blockEntityEditor = bindBlockEntityEditor({
  context: block => ({ scene: build, catalog, edition: projectEdition(activeProject, block?.pos) }),
  status, errorMessage,
});

function updateSceneLimit() {
  const { blocks, blockLimit } = build;
  byId('scene-block-limit').textContent = blockLimit.toLocaleString();
  byId('scene-limit-warning').hidden = blocks.size <= blockLimit;
  byId('scene-performance-warning').hidden = blocks.size <= BLOCK_COUNT_WARNING;
}

function updateScene(change = {}) {
  if (!change.selection) {
    updateProjectTab(activeProject);
    byId('undo').disabled = !build.history.length;
    byId('redo').disabled = !build.future.length;
    byId('scene-count').textContent = build.blocks.size.toLocaleString();
    updateSceneLimit();
    byId('scene-bounds').textContent = build.frameBounds?.size.join(' × ') ?? '—';
    byId('minecraft-version').textContent = minecraftVersionFor(build.dataVersion) ?? '未知版本';
    const editions = new Set((activeProject.sources ?? [activeProject]).map(project => projectEdition(project)));
    byId('edition').textContent = editions.size > 1 ? 'Minecraft Java / Bedrock'
      : projectEdition() === 'bedrock' ? 'Minecraft Bedrock' : 'Minecraft Java';
    byId('project-save').querySelector('span').textContent = activeProject.sources ? '保存全部修改' : '保存';
    byId('project-settings').disabled = byId('scene-settings').disabled = Boolean(activeProject.sources);
    for (const button of byId('export-menu').querySelectorAll('[data-format]')) button.disabled = Boolean(activeProject.sources);
    byId('jigsaw-test-result').hidden = !activeProject.jigsawTest;
    byId('select-all').disabled = !build.blocks.size;
    byId('export-image').disabled = !viewport || !build.blocks.size;
  }
  byId('selection-count').textContent = build.selection.size.toLocaleString();
  byId('copy-selection').disabled = !build.selection.size;
  byId('delete-selection').disabled = !build.selection.size;
  byId('selection-empty').hidden = Boolean(build.selection.size);
  byId('transform').hidden = !build.selection.size;
  const selected = build.selected;
  renderSelectionState(selected);
  blockEntityEditor.render(selected.length === 1 ? selected[0] : null);
  const bounds = boundsOf(selected);
  if (bounds && (!selectionBounds || !samePoint(bounds.min, selectionBounds.min) || !samePoint(bounds.size, selectionBounds.size))) {
    originFields.forEach((input, index) => { input.value = bounds.min[index]; });
    sizeFields.forEach((input, index) => { input.value = bounds.size[index]; });
  }
  selectionBounds = bounds;
  headerMenus.refresh();
}

function updateProjectionButtons() {
  const projection = viewport?.projection;
  for (const button of projectionButtons) button.setAttribute('aria-pressed', String(button.dataset.projection === projection));
  headerMenus.refresh();
}

function frame(preset, projection) {
  if (preset === undefined) {
    preset = focusPreset;
    projection = viewport?.projection;
  }
  viewport?.frame(preset, projection);
  focusPreset = preset;
  updateProjectionButtons();
}

function setProjection(projection) {
  viewport?.setProjection(projection);
  updateProjectionButtons();
}

async function saveViewportImage() {
  if (!viewport) throw new Error('三维视图不可用。');
  const filename = `${safeFilename(build.name)}-透明渲染`;
  const { data } = await viewport.capture(1920, { transparent: true });
  if (await saveFile(decodeBase64(data), filename, 'png')) toast('已导出透明 PNG');
}

function hover(hit) {
  const placing = tool === 'place' || tool === 'paste';
  const region = tool === 'box' || tool === 'fill';
  const pos = placing ? hit?.place : region ? hit?.cell ?? hit?.place : hit?.cell;
  const source = pos && build.sourceAt?.(pos);
  const cursorPosition = byId('cursor-position');
  cursorPosition.title = source?.file.path ?? '';
  cursorPosition.textContent = pos
    ? `X ${pos[0]}   Y ${pos[1]}   Z ${pos[2]}${source ? ` · ${fileInfo(source.file.path).filename}` : ''}`
    : 'X —   Y —   Z —';
  if (tool === 'paste' && pos) {
    const size = build.clipboardSize;
    const end = pos.map((n, axis) => n + size[axis] - 1);
    let fits = [pos, end].every(corner => corner.every(n => Math.abs(n) <= MAX_COORDINATE));
    try { if (fits) build.assertEditBox(pos, end); }
    catch { fits = false; }
    viewport.setHover(pos, end, fits ? '#a5e191' : '#ef938b');
    return;
  }
  viewport.setHover(firstCorner ?? pos, pos, tool === 'erase' ? '#ef938b' : '#ffd28b');
}

function copySelection() {
  const copied = build.copySelection();
  byId('paste-selection').disabled = !viewport;
  headerMenus.refresh();
  viewport?.invalidate();
  toast(`已复制 ${copied.count.toLocaleString()} 个方块`);
  return copied;
}

function clickScene(hit, event) {
  try {
    if (event.button === 1 || tool === 'pick') {
      const block = hit?.cell && build.blocks.get(cellKey(hit.cell));
      if (block) {
        chooseBrush(block.state, true, block.blockEntity);
        status(`已吸取 ${brush.name}`);
      }
      return;
    }
    if (tool === 'select') {
      const keys = event.shiftKey ? new Set(build.selection) : new Set();
      if (hit?.cell) {
        const key = cellKey(hit.cell);
        if (keys.has(key)) keys.delete(key);
        else keys.add(key);
      }
      build.select(keys);
      status(keys.size ? `已选中 ${keys.size.toLocaleString()} 个方块` : tools[tool]);
      return;
    }
    if (!hit) return;
    if (tool === 'paste') {
      const changes = build.pasteSelection(hit.place);
      toggleTool('select');
      status(changes ? `粘贴更新了 ${changes.toLocaleString()} 个方块` : '目标位置已有相同方块');
      return;
    }
    const blockEntity = brushEntity ?? null;
    if (tool === 'place') build.setBlocks([{ pos: hit.place, state: brush, blockEntity }]);
    if (tool === 'replace' && hit.cell) {
      const changes = build.selection.has(cellKey(hit.cell))
        ? build.paintSelection(brush, blockEntity)
        : build.setBlocks([{ pos: hit.cell, state: brush, blockEntity }]);
      status(changes ? `已替换 ${changes.toLocaleString()} 个方块` : '目标已是当前画笔状态');
    }
    if (tool === 'erase' && hit.cell) build.setBlocks([{ pos: hit.cell, state: null }]);
    if (tool === 'box' || tool === 'fill') {
      const pos = hit.cell ?? hit.place;
      if (!firstCorner) {
        firstCorner = pos;
        status(`起点 (${pos.join(', ')})，点击区域的另一角`);
        return;
      }
      if (tool === 'box') {
        const count = build.selectBox(firstCorner, pos);
        status(`已选中 ${count.toLocaleString()} 个方块`);
      } else {
        const start = firstCorner;
        firstCorner = null;
        const count = build.fillBox(start, pos, brush, false, blockEntity);
        status(`填充更新了 ${count.toLocaleString()} 个方块`);
      }
      firstCorner = null;
      viewport.invalidate();
    }
  } catch (error) { handleError(error); }
}

function applyHistory(action, project = activeProject) {
  if (!project.scene[action]()) return false;
  if (project !== activeProject) return true;
  firstCorner = null;
  viewport?.setHover(null);
  status(action === 'undo' ? '已撤销' : '已重做');
  return true;
}

function updateReplayProgress() {
  replayProgress.hidden = !recording && !playback && !activeReplayExport;
  replayProgress.classList.toggle('recording', Boolean(recording));
  if (recording) replayProgress.textContent = `录制中 · ${recording.steps.length.toLocaleString()} 步`;
  if (playback) replayProgress.textContent = `回放 · ${playback.index.toLocaleString()} / ${lastRecording.steps.length.toLocaleString()}`;
  if (activeReplayExport) {
    const { status, framesRendered, frameCount } = activeReplayExport.info;
    replayProgress.textContent = status === 'saving' ? '正在保存回放视频' : `导出回放 · ${framesRendered.toLocaleString()} / ${frameCount.toLocaleString()}`;
  }
}

function replayViewLocked() {
  return Boolean(playback || activeReplayExport?.info.status === 'rendering');
}

function projectReplayLocked(project = activeProject) {
  return project === activeProject && replayViewLocked();
}

function updateReplayControls() {
  const exporting = activeReplayExport?.info.status === 'rendering';
  recordButton.disabled = !viewport || Boolean(playback || activeReplayExport);
  replayButton.disabled = !viewport || Boolean(recording) || !lastRecording || Boolean(activeReplayExport && !exporting);
  recordButton.classList.toggle('recording', Boolean(recording));
  replayButton.classList.toggle('playing', replayViewLocked());
  for (const [button, active, idleIcon, label] of [
    [recordButton, recording, 'circle-dot', recording ? '结束录制' : '录制操作'],
    [replayButton, replayViewLocked(), 'play', exporting ? '取消回放导出' : playback ? '停止回放' : '回放操作'],
  ]) {
    button.setAttribute('aria-label', label);
    button.title = label;
    button.replaceChildren(icon(active ? 'square' : idleIcon));
  }
  updateReplayProgress();
  headerMenus.refresh();
}

function startRecording(project = activeProject) {
  if (!viewport) throw new Error('三维视图不可用。');
  if (project !== activeProject) {
    project.recording ??= { blocks: new Map(project.scene.blocks), steps: [] };
    return recordingInfo(project.recording);
  }
  if (playback || activeReplayExport) throw new Error('请等回放或导出结束后再录制。');
  if (!recording) {
    // Scene edits replace block records. Keep the starting map and reuse its block data.
    recording = { blocks: new Map(build.blocks), steps: [] };
    status('已开始录制方块编辑');
    updateReplayControls();
  }
  return recordingInfo(recording);
}

function recordingInfo(take) {
  return { recording: true, initialBlockCount: take.blocks.size, stepCount: take.steps.length };
}

function stopRecording(project = activeProject) {
  if (project !== activeProject) {
    const take = project.recording;
    const stepCount = take?.steps.length ?? 0;
    if (stepCount) project.lastRecording = take;
    project.recording = null;
    return { recording: false, stopped: Boolean(take), stepCount, hasReplay: Boolean(project.lastRecording) };
  }
  if (!recording) return { recording: false, stopped: false, stepCount: 0, hasReplay: Boolean(lastRecording) };
  const stepCount = recording.steps.length;
  if (stepCount) lastRecording = recording;
  recording = null;
  status(stepCount ? `已录制 ${stepCount.toLocaleString()} 步操作` : '这次录制没有方块编辑');
  updateReplayControls();
  return { recording: false, stopped: true, stepCount, hasReplay: Boolean(lastRecording) };
}

function enterReplayView(blocks) {
  brushPopover.hidePopover();
  for (const control of playbackLocks) control.inert = true;
  viewport.startReplay(blocks);
}

function leaveReplayView() {
  for (const control of playbackLocks) control.inert = false;
  viewport.stopReplay();
}

function stopPlayback(message) {
  if (!playback) return;
  clearInterval(playback.timer);
  playback = null;
  try { leaveReplayView(); }
  finally { updateReplayControls(); }
  if (message) status(message);
}

function advancePlayback() {
  try {
    if (playback.index === lastRecording.steps.length) {
      stopPlayback('回放完成');
      return;
    }
    viewport.replayStep(lastRecording.steps[playback.index]);
    playback.index++;
    updateReplayProgress();
  } catch (error) {
    stopPlayback();
    handleError(error);
  }
}

function togglePlayback() {
  if (activeReplayExport) {
    cancelReplayExport('已取消回放导出');
    return;
  }
  if (playback) {
    stopPlayback('已停止回放');
    return;
  }
  playback = { index: 0, timer: null };
  try {
    enterReplayView(lastRecording.blocks);
    playback.timer = setInterval(advancePlayback, REPLAY_STEP_MS);
    updateReplayControls();
    status('正在回放操作，可按 Esc 停止');
  } catch (error) {
    stopPlayback();
    throw error;
  }
}

function cancelReplayExport(message) {
  const job = activeReplayExport;
  if (job?.info.status !== 'rendering') return;
  job.controller.abort();
  job.info.status = 'cancelled';
  activeReplayExport = null;
  try { leaveReplayView(); }
  finally { updateReplayControls(); }
  if (message) status(message);
}

async function runReplayExport(job, take, { canvas, draw }, path, overwrite) {
  const { info, controller: { signal } } = job;
  try {
    let video;
    try {
      enterReplayView(take.blocks);
      const { encodeReplayVideo } = await import('./replay-video.js');
      signal.throwIfAborted();
      video = await encodeReplayVideo(canvas, {
        frameCount: info.frameCount, frameDuration: REPLAY_STEP_MS / 1000, signal,
        drawFrame: index => {
          if (index) viewport.replayStep(take.steps[index - 1]);
          return draw(index * REPLAY_STEP_MS, signal);
        },
        onFrame: index => {
          if (signal.aborted) return;
          info.framesRendered = index + 1;
          updateReplayProgress();
        },
      });
    } finally {
      if (!signal.aborted) leaveReplayView();
    }
    signal.throwIfAborted();
    info.status = 'saving';
    updateReplayControls();
    const saved = await saveReplayFile(video, path, overwrite);
    Object.assign(info, saved, { status: 'completed' });
    status('已导出回放视频');
  } catch (error) {
    if (!signal.aborted) {
      Object.assign(info, { status: 'failed', error: errorMessage(error) });
      handleError(error);
    }
  } finally {
    if (activeReplayExport === job) {
      activeReplayExport = null;
      updateReplayControls();
    }
  }
}

async function exportReplay({ path, overwrite = false, max_edge = 1280 }) {
  if (path !== undefined && (typeof path !== 'string' || !/\.webm$/i.test(path) || !await isAbsolute(path))) {
    throw new Error('请提供 .webm 文件的绝对路径。');
  }
  if (!viewport) throw new Error('三维视图不可用。');
  if (recording || playback || activeReplayExport) throw new Error('请等录制、回放或导出结束后再导出。');
  if (!lastRecording) throw new Error('请先完成一段包含方块编辑的录制。');
  if (typeof overwrite !== 'boolean') throw new Error('overwrite must be a boolean.');
  if (!Number.isInteger(max_edge) || max_edge < 256 || max_edge > 1920) throw new Error('max_edge must be an integer between 256 and 1920.');

  const take = lastRecording;
  const capture = viewport.createReplayCapture(max_edge);
  const exportId = crypto.randomUUID();
  const frameCount = take.steps.length + 1;
  const info = {
    exportId, status: 'rendering', format: 'webm', stepCount: take.steps.length,
    framesRendered: 0, frameCount, durationMs: frameCount * REPLAY_STEP_MS,
    width: capture.canvas.width, height: capture.canvas.height,
  };
  const job = { info, controller: new AbortController() };
  activeReplayExport = job;
  replayExports.set(exportId, info);
  updateReplayControls();
  status('正在导出回放视频，可按 Esc 取消');
  void runReplayExport(job, take, capture, path ?? null, overwrite);
  return { ...info };
}

function getReplayExport({ export_id }) {
  const info = replayExports.get(export_id);
  if (!info) throw new Error('找不到该回放导出任务。');
  return { ...info };
}

function recordSceneChange({ reset, changes, side }) {
  if (reset) {
    cancelReplayExport();
    recording = lastRecording = null;
    if (playback) stopPlayback();
    else updateReplayControls();
  } else if (recording && changes?.size) {
    recording.steps.push({ changes, side });
    updateReplayProgress();
  }
}

async function projectAction(action) {
  if (projectBusy) throw new Error('另一个项目文件操作正在进行。');
  projectBusy = true;
  try { return await action(); }
  finally { projectBusy = false; }
}

async function withFileProgress(title, action) {
  byId('file-progress-title').textContent = title;
  const report = async (name, stage) => {
    byId('file-progress-name').textContent = name;
    byId('file-progress-stage').textContent = stage;
    if (!fileProgress.matches(':popover-open')) fileProgress.showPopover();
    if (document.hidden) return;
    // Give the browser a paint before synchronous IPC or scene preparation.
    await new Promise(resolve => {
      const frame = requestAnimationFrame(() => {
        clearTimeout(timeout);
        setTimeout(resolve, 0);
      });
      const timeout = setTimeout(() => {
        cancelAnimationFrame(frame);
        resolve();
      }, 100);
    });
  };
  try { return await action(report); }
  finally { fileProgress.hidePopover(); }
}

function chooseUnsavedAction(operation, project) {
  headerMenus.close();
  byId('unsaved-message').textContent = `在${operation}前保存「${project.scene.name}」的修改？`;
  byId('unsaved-format-field').hidden = Boolean(project.file?.format);
  byId('unsaved-format').value = 'litematic';
  unsavedDialog.returnValue = 'cancel';
  unsavedDialog.showModal();
  return new Promise(resolve => {
    unsavedDialog.addEventListener('close', () => resolve(unsavedDialog.returnValue), { once: true });
  });
}

async function confirmProjectClose(operation, project) {
  if (!isProjectDirty(project)) return true;
  const choice = await chooseUnsavedAction(operation, project);
  if (choice !== 'save') return choice === 'discard';
  const format = project.file?.format ? undefined : byId('unsaved-format').value;
  if (!await saveCurrentProject(format, project)) return false;
  if (isProjectDirty(project)) throw new Error('保存期间又有修改，请再保存一次。');
  return true;
}

async function guardWindowClose() {
  if (!desktop) {
    window.addEventListener('beforeunload', event => {
      if (!projectTabs.some(isProjectDirty)) return;
      event.preventDefault();
      event.returnValue = true;
    });
    return;
  }
  const appWindow = getCurrentWindow();
  await appWindow.onCloseRequested(async event => {
    event.preventDefault();
    if (projectBusy) return;
    try {
      await projectAction(async () => {
        const checked = new Map();
        for (const project of projectTabs) {
          if (!project.sources && !await confirmProjectClose('关闭窗口', project)) return;
          checked.set(project, project.scene.revision);
        }
        if (projectTabs.some(project => checked.get(project) !== project.scene.revision)) {
          throw new Error('确认关闭期间有新的修改，请重新关闭窗口。');
        }
        await appWindow.destroy();
      });
    } catch (error) { handleError(error); }
  });
}

function projectInfo(project = activeProject) {
  const { scene, file } = project;
  const owner = mcpSessions.owner(project);
  return {
    projectId: project.id, name: scene.name, minecraftVersion: minecraftVersionFor(scene.dataVersion),
    dataVersion: scene.dataVersion, blockCount: scene.blocks.size,
    path: file?.path ?? null, format: file?.format ?? null, dirty: isProjectDirty(project),
    mcpOwner: owner ? { id: owner.id, name: owner.name } : null,
    ...(project.sources && { sourceProjectIds: project.sources.map(source => source.id) }),
  };
}

function createProjectTab(project, file = null, placeholder = false, sources = null) {
  const scene = sources ? new WorkspaceScene(sources, projectClipboard, appSettings.blockLimit)
    : new BuildScene(project, projectClipboard, appSettings.blockLimit);
  const tab = { id: crypto.randomUUID(), scene, file, placeholder, sources, savedRevision: scene.revision };
  scene.onChange(({ changes, reset, side }) => {
    if (tab === activeProject || !tab.controls) return;
    if (reset) tab.recording = tab.lastRecording = null;
    else if (changes?.size) tab.recording?.steps.push({ changes, side });
    updateProjectTab(tab);
  });
  return tab;
}

function filePathKey(path) {
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(path) ? path.replaceAll('\\', '/').toLowerCase() : path;
}

function findOpenProject(path, projects = projectTabs) {
  if (!path) return null;
  const key = filePathKey(path);
  return projects.find(project => project.file?.path && filePathKey(project.file.path) === key);
}

function updateProjectTab(project) {
  const { name, path, dirty, mcpOwner } = projectInfo(project);
  const { item, select, label, dot, takeover, close } = project.controls;
  const title = project.sources ? `${name} (${project.sources.length})` : path ? fileInfo(path).filename : name;
  label.textContent = title;
  takeover.hidden = !mcpOwner;
  item.toggleAttribute('data-mcp-owned', Boolean(mcpOwner));
  takeover.title = mcpOwner ? `MCP 接管 · ${mcpOwner.name} (${mcpOwner.id.slice(0, 8)})` : '';
  takeover.setAttribute('aria-label', takeover.title);
  select.title = [name, path, takeover.title, ...(project.sources?.map(source => source.file.path) ?? [])].filter(Boolean).join('\n');
  dot.hidden = !dirty;
  close.setAttribute('aria-label', `关闭 ${title}`);
}

function createProjectTabControls(project) {
  const item = document.createElement('div');
  item.className = 'project-tab';
  const select = document.createElement('button');
  select.className = 'project-tab-select';
  select.addEventListener('click', () => {
    if (!projectBusy) activateProject(project);
  });
  const label = document.createElement('span');
  label.className = 'project-tab-name';
  const dot = document.createElement('span');
  dot.className = 'dirty-dot';
  dot.title = '有未保存的修改';
  const takeover = document.createElement('span');
  takeover.className = 'project-tab-mcp';
  takeover.textContent = 'MCP';
  select.append(icon(project.sources ? 'boxes' : 'file-box'), label, dot, takeover);
  const close = document.createElement('button');
  close.className = 'icon-button small project-tab-close';
  close.title = '关闭项目';
  close.append(icon('x'));
  close.addEventListener('click', () => closeProjectTab(project).catch(handleError));
  item.append(select, close);
  return { item, select, label, dot, takeover, close };
}

function renderProjectTabs() {
  const tabs = byId('project-tabs');
  const items = projectTabs.map(project => {
    const { item, select, label, dot } = project.controls ??= createProjectTabControls(project);
    if (project === activeProject) {
      select.setAttribute('aria-current', 'page');
      label.id = 'project-name';
      dot.id = 'project-dirty';
    } else {
      select.removeAttribute('aria-current');
      label.removeAttribute('id');
      dot.removeAttribute('id');
    }
    updateProjectTab(project);
    return item;
  });
  if (tabs.children.length !== items.length || items.some((item, i) => item !== tabs.children[i])) tabs.replaceChildren(...items);
  activeProject.controls.item.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function observeScene() {
  unobserveScene?.();
  unobserveScene = build.onChange(change => {
    recordSceneChange(change);
    updateScene(change);
  });
}

function activateProject(project, restoreCamera = false) {
  if (project === activeProject) return;
  cancelReplayExport('切换项目已取消回放导出');
  stopPlayback();
  activeProject.camera = viewport?.cameraInfo();
  activeProject.recording = recording;
  activeProject.lastRecording = lastRecording;
  activeProject = project;
  build = project.scene;
  recording = project.recording ?? null;
  lastRecording = project.lastRecording ?? null;
  viewport?.setBuild(build);
  if (viewport && project.camera && (restoreCamera || mcpSessions.owner(project))) {
    viewport.restoreCamera(project.camera);
    updateProjectionButtons();
  } else viewport?.frame();
  observeScene();
  brushPopover.hidePopover();
  byId('project-dialog').close();
  headerMenus.close();
  firstCorner = null;
  selectionBounds = undefined;
  renderProjectTabs();
  renderJigsawTestResult(project.jigsawTest);
  updateScene();
  updateReplayControls();
  status(tools[tool]);
}

function renderJigsawTestResult(result) {
  if (!result) return;
  const { seed, pieces, warnings, blockCount } = result;
  byId('jigsaw-test-result-summary').textContent =
    `种子 ${seed} · ${pieces.length} 个模板组 · ${blockCount.toLocaleString()} 个方块`;
  const items = [
    ...warnings,
    ...pieces.map(piece => `${piece.templates.join(' + ')} · 深度 ${piece.depth} · ${piece.rotation}° · [${piece.origin.join(', ')}]`),
  ];
  byId('jigsaw-test-result-details').replaceChildren(...items.map(text => {
    const item = document.createElement('li');
    item.textContent = text;
    return item;
  }));
}

function currentJigsawTemplate(project, connector) {
  if (project.sources) return null;
  if (projectEdition(project) !== 'java') return null;
  const { scene } = project;
  const bounds = scene.bounds;
  if (!bounds) return null;
  const blocks = [...scene.blocks.values()];
  if (!blocks.some(block => block.state.name === 'minecraft:jigsaw')) return null;
  const relative = pos => pos.map((value, axis) => value - bounds.min[axis]);
  const selected = scene.selected;
  const start = connector ?? (selected.length === 1 && selected[0].state.name === 'minecraft:jigsaw' ? selected[0].pos : null);
  if (start && scene.blocks.get(cellKey(start))?.state.name !== 'minecraft:jigsaw') {
    throw new Error('起点坐标必须指向当前项目中的拼图方块。');
  }
  return {
    name: scene.name, size: bounds.size, dataVersion: scene.dataVersion,
    blocks: blocks.map(block => ({ ...block, pos: relative(block.pos) })),
    selected: start ? relative(start) : null,
  };
}

function showJigsawResult({ project, pieces, warnings, seed, bounds, reroll }, session, previous) {
  const reuse = previous && !previous.file && previous.scene.revision === previous.jigsawTest.revision;
  const tab = reuse ? previous : createProjectTab(project);
  tab.jigsawTest = { pieces, warnings, seed, blockCount: project.blocks.length, reroll };
  if (reuse) {
    tab.scene.load(project);
    tab.savedRevision = tab.scene.revision;
    activateProject(tab);
    renderJigsawTestResult(tab.jigsawTest);
    updateProjectTab(tab);
  } else appendProject(tab, null);
  tab.jigsawTest.revision = tab.scene.revision;
  if (session) mcpSessions.claim(session, tab);
  frame('isometric');
  status(`生成测试 · ${pieces.length} 个模板组 · ${project.blocks.length.toLocaleString()} 个方块`);
  return { project: projectInfo(tab), seed, bounds, pieceCount: pieces.length, pieces, warnings };
}

async function rerollJigsaw(project, seed, signal) {
  const { reroll } = project.jigsawTest ?? {};
  if (!reroll) throw new Error('当前项目不是可重掷的结构生成预览。');
  return { ...await reroll(seed ?? randomJigsawSeed(), signal), reroll };
}

function testMcpJigsawGeneration(args, project, session) {
  return projectAction(() => withFileProgress('正在生成结构预览', async report => {
    checkMcpViewSwitch();
    const { reroll = false, seed, ...source } = args;
    if (typeof reroll !== 'boolean') throw new Error('reroll must be a boolean.');
    if (reroll && Object.keys(source).length) throw new Error('For a reroll, pass only reroll and optionally seed.');
    const previousClaim = session.project;
    if (reroll && session.requiresClaim && !previousClaim) throw new Error('Claim the preview project before rerolling.');
    if (reroll) mcpSessions.checkAvailable(session, project);
    await report(args.structure_id ?? args.start_pool ?? args.start_template ?? '拼图生成测试', '读取输入并拼接模板');
    const signal = AbortSignal.timeout(105_000);
    const result = reroll ? await rerollJigsaw(project, seed, signal) : await runMcpJigsaw({ ...source, seed }, {
      currentTemplate: connector => currentJigsawTemplate(project, connector),
      signal,
    });
    signal.throwIfAborted();
    if (mcpAccess !== 'read_write') throw new Error('The editor is no longer in read/write mode.');
    mcpSessions.get(session.id);
    if (session.project !== previousClaim) throw new Error('The project claim changed during generation.');
    if (reroll) mcpSessions.checkAvailable(session, project);
    checkMcpViewSwitch();
    return showJigsawResult(result, session, reroll ? project : undefined);
  }));
}

function checkMcpViewSwitch(project) {
  if (project !== activeProject && replayViewLocked()) {
    throw new Error('Finish or stop the active replay before switching the viewport to another project.');
  }
}

function activateMcpProject(project) {
  checkMcpViewSwitch(project);
  activateProject(project, true);
}

function replacePlaceholder() {
  const { placeholder, scene, file } = activeProject;
  return projectTabs.length === 1 && placeholder && !file && scene.lastRevision === 1 && !mcpSessions.owner(activeProject);
}

function appendProject(project, replaced = replacePlaceholder() ? activeProject : null) {
  if (replaced) {
    closeWorkspaceUsing(replaced);
    mcpSessions.release(mcpSessions.owner(replaced));
    projectTabs.splice(projectTabs.indexOf(replaced), 1, project);
  }
  else projectTabs.push(project);
  activateProject(project);
}

function closeProjectTab(project) {
  return projectAction(async () => {
    if (project.sources) return closeWorkspace(project);
    if (!await confirmProjectClose('关闭项目', project)) return;
    closeWorkspaceUsing(project);
    const index = projectTabs.indexOf(project);
    mcpSessions.release(mcpSessions.owner(project));
    projectTabs.splice(index, 1);
    if (project === activeProject) {
      if (!projectTabs.length) projectTabs.push(createProjectTab(emptyProject(newProjectDataVersion()), null, true));
      activateProject(projectTabs[Math.min(index, projectTabs.length - 1)]);
    } else renderProjectTabs();
  });
}

function closeWorkspace(project) {
  mcpSessions.release(mcpSessions.owner(project));
  project.scene.dispose();
  projectTabs.splice(projectTabs.indexOf(project), 1);
  if (project === activeProject) activateProject(project.sources[0], true);
  else {
    renderProjectTabs();
    if (project.sources.includes(activeProject)) {
      viewport?.updateEditOutlines();
      viewport?.invalidate();
      updateScene();
    }
  }
}

function closeWorkspaceUsing(source) {
  const workspace = projectTabs.find(project => project.sources?.includes(source));
  if (workspace) closeWorkspace(workspace);
}

function showWorkspacePicker() {
  const dialog = byId('workspace-dialog');
  const list = byId('workspace-files');
  const candidates = projectTabs.filter(project => project.file && project.scene.editBounds);
  const workspace = projectTabs.find(project => project.sources);
  list.replaceChildren(...candidates.map(project => {
    const row = document.createElement('label');
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.checked = !workspace || workspace.sources.includes(project);
    checkbox.value = project.id;
    const name = document.createElement('span');
    name.textContent = fileInfo(project.file.path).filename;
    name.title = project.file.path;
    const details = document.createElement('small');
    details.textContent = `${projectEdition(project) === 'java' ? 'Java' : 'Bedrock'} · ${project.scene.editBounds.size.join(' × ')}`;
    row.append(checkbox, name, details);
    return row;
  }));
  byId('workspace-error').hidden = true;
  byId('workspace-empty').hidden = candidates.length >= 2;
  byId('workspace-open').disabled = candidates.length < 2;
  dialog.showModal();
}

function openWorkspace(sources, session) {
  if (sources.length < 2) throw new Error('请选择至少两个已导入的结构文件。');
  if (sources.some(project => !project.scene.editBounds)) throw new Error('每个源文件都需要有效的导入边界。');
  const previous = projectTabs.find(project => project.sources);
  if (session) {
    if (previous) mcpSessions.checkAvailable(session, previous);
    for (const source of sources) mcpSessions.checkAvailable(session, source);
  }
  let workspace;
  if (previous?.sources.length === sources.length && previous.sources.every((source, index) => source === sources[index])) {
    workspace = previous;
    activateProject(workspace, true);
  } else {
    workspace = createProjectTab(null, null, false, sources);
    if (previous) closeWorkspace(previous);
    appendProject(workspace);
  }
  if (session) mcpSessions.claim(session, workspace);
  status(`已并排打开 ${sources.length} 个结构文件`);
  return workspace;
}

function newProjectDataVersion() {
  return dataVersionFor(appSettings.minecraftVersion) ?? build.dataVersion;
}

function newProject(name, dataVersion = newProjectDataVersion(), session, discardUnsaved = false) {
  const project = emptyProject(dataVersion);
  if (name !== undefined) project.name = name;
  const tab = createProjectTab(project);
  appendProject(tab, discardUnsaved && session?.project ? session.project : undefined);
  if (session) mcpSessions.claim(session, tab);
  status('已新建项目');
  return projectInfo();
}

async function readProjectTab(path, report, position = '') {
  const { filename } = fileInfo(path);
  await report(filename, `读取结构${position}`);
  const file = await readStructureFile(path);
  await report(filename, `载入方块${position}`);
  return createProjectTab(file.project, { path: file.path, format: file.format });
}

function openProjectTabs(sources, { session, reload = false, sideBySide = false, appendWorkspace } = {}) {
  return withFileProgress('正在打开项目', async report => {
    const opened = new Set();
    const added = [];
    const failed = [];
    for (const [index, requestedPath] of sources.entries()) {
      try {
        const path = await resolveStructurePath(requestedPath);
        const existing = findOpenProject(path) ?? findOpenProject(path, added);
        if (existing) {
          if (session) mcpSessions.checkAvailable(session, existing);
          if (reload) {
            checkMcpViewSwitch();
            const revision = existing.scene.revision;
            const replacement = await readProjectTab(path, report);
            mcpSessions.checkAvailable(session, existing);
            if (mcpAccess !== 'read_write') throw new Error('The editor is no longer in read/write mode.');
            checkMcpViewSwitch();
            if (existing.scene.revision !== revision) throw new Error('The project changed while reloading. Retry if you still want to discard those edits.');
            closeWorkspaceUsing(existing);
            existing.scene.load(replacement.scene.snapshot());
            existing.savedRevision = existing.scene.revision;
          }
          opened.add(existing);
          continue;
        }
        const position = sources.length > 1 ? ` · ${index + 1} / ${sources.length}` : '';
        const project = await readProjectTab(path, report, position);
        added.push(project);
        opened.add(project);
      } catch (error) {
        failed.push({ file: requestedPath, error: errorMessage(error) });
      }
    }
    if (appendWorkspace) {
      return appendToMcpWorkspace(appendWorkspace, session, [...opened], added, failed);
    }

    let workspace;
    let workspaceError;
    if (opened.size) {
      const first = opened.values().next().value;
      if (first !== activeProject) {
        await report(first.file.path ? fileInfo(first.file.path).filename : first.scene.name, '构建三维视图');
      }
      if (session) {
        if (mcpAccess !== 'read_write') throw new Error('The editor is no longer in read/write mode.');
        mcpSessions.checkAvailable(session, first);
        checkMcpViewSwitch(sideBySide ? undefined : first);
      }
      if (replacePlaceholder()) projectTabs.pop();
      projectTabs.push(...added);
      if (sideBySide && opened.size >= 2) {
        try { workspace = openWorkspace([...opened], session); }
        catch (error) { workspaceError = errorMessage(error); }
      }
      if (!workspace) {
        if (first === activeProject) renderProjectTabs();
        else activateProject(first);
        if (session) mcpSessions.claim(session, first);
        status(`已打开 ${opened.size} 个项目${failed.length ? ` · ${failed.length} 个失败` : ''}`);
      }
    }
    const result = { projects: [...opened].map(projectInfo), failed, active: projectInfo() };
    if (!sideBySide) return result;
    return workspace ? { ...result, workspace: result.active } : {
      ...result, workspace: null,
      workspaceError: workspaceError ?? 'At least two distinct structure files must open successfully for side_by_side.',
    };
  });
}

function appendToMcpWorkspace(workspace, session, opened, added, failed) {
  if (mcpAccess !== 'read_write') throw new Error('The editor is no longer in read/write mode.');
  if (session.project !== workspace || !projectTabs.includes(workspace)) {
    throw new Error('The side by side workspace claim changed while appending files.');
  }
  mcpSessions.checkAvailable(session, workspace);
  const additions = opened.filter(source => !workspace.sources.includes(source));
  let appended = [];
  let workspaceError;
  if (additions.length) {
    checkMcpViewSwitch(workspace);
    if (projectReplayLocked(workspace)) throw new Error('Finish or stop the active replay before appending files.');
    for (const source of additions) mcpSessions.checkAvailable(session, source);
    let batch;
    try {
      batch = workspace.scene.appendSources(additions);
    } catch (error) {
      workspaceError = errorMessage(error);
    }
    if (batch) {
      appended = batch.sources;
      workspace.sources.push(...appended);
      projectTabs.push(...added);
      workspace.scene.notify({ layout: true, changes: batch.changes, side: 'after' });
      if (workspace === activeProject) renderProjectTabs();
      else activateProject(workspace, true);
      frame();
      status(`已追加 ${appended.length} 个结构文件`);
    }
  }
  return {
    projects: opened.filter(project => projectTabs.includes(project)).map(projectInfo),
    appended: appended.map(projectInfo),
    failed,
    active: projectInfo(),
    workspace: projectInfo(workspace),
    ...(workspaceError && { workspaceError }),
  };
}

function openEditorProjects(choose) {
  return projectAction(async () => {
    const result = await openProjectTabs(await choose());
    if (result.failed.length) handleError(result.failed.map(({ file, error }) => `${fileInfo(file).filename} · ${error}`).join('\n'));
    return result.projects.length;
  });
}

function openMcpProject({ path, paths, discard_unsaved, side_by_side = false, append = false }, session) {
  return projectAction(async () => {
    if (typeof side_by_side !== 'boolean') throw new Error('side_by_side must be a boolean.');
    if (typeof append !== 'boolean') throw new Error('append must be a boolean.');
    if (append && !session?.project?.sources) {
      throw new Error('append requires this MCP session to own an open side by side workspace.');
    }
    if (append && discard_unsaved !== undefined && discard_unsaved !== false) {
      throw new Error('Omit discard_unsaved or set it to false when appending to a side by side workspace.');
    }
    if (paths !== undefined) {
      if (path !== undefined || !Array.isArray(paths) || !paths.length || paths.length > 32 ||
        paths.some(file => typeof file !== 'string' || !file.trim())) throw new Error('Provide 1–32 file paths in paths, or one path.');
      if (side_by_side && !append && paths.length < 2) throw new Error('side_by_side requires at least two paths.');
      return openProjectTabs(paths, {
        session, sideBySide: side_by_side, appendWorkspace: append ? session.project : undefined,
      });
    }
    if (append) {
      structureFileInfo(path);
      return openProjectTabs([path], { session, appendWorkspace: session.project });
    }
    if (side_by_side) throw new Error('side_by_side requires paths with at least two structure files.');
    structureFileInfo(path);
    if (discard_unsaved !== undefined && typeof discard_unsaved !== 'boolean') throw new Error('discard_unsaved must be a boolean.');
    const { projects, failed } = await openProjectTabs([path], { session, reload: discard_unsaved });
    if (failed.length) throw new Error(failed[0].error);
    return projects[0];
  });
}

function requireUnusedSavePath(path, project) {
  const owner = findOpenProject(path);
  if (owner && owner !== project) throw new Error('目标文件已经在另一个项目标签中打开。');
}

function writeStructure(scene, path, format, overwrite, { preserveOrigin = true } = {}) {
  return withFileProgress(preserveOrigin ? '正在保存项目' : '正在导出结构', async report => {
    const filename = path ? fileInfo(path).filename : `${safeFilename(scene.name)}.${format}`;
    await report(filename, '编码并写入文件');
    if (!preserveOrigin && !scene.blocks.size && !scene.bedrockEntities && !scene.javaEntities?.length) {
      throw new Error('Place blocks in the scene before exporting.');
    }
    const revision = scene.revision;
    const snapshot = scene.snapshot();
    const saved = await saveStructureFile(snapshot, path, format, overwrite, { preserveOrigin });
    return { saved, revision, blockCount: snapshot.blocks.length };
  });
}

async function writeProject(project, path, format, overwrite) {
  if (path) {
    path = await resolveStructurePath(path);
    requireUnusedSavePath(path, project);
  }
  const { saved, revision, blockCount } = await writeStructure(project.scene, path, format, overwrite);
  project.file = { path: await resolveStructurePath(saved.path), format: saved.format };
  project.savedRevision = revision;
  if (project === activeProject) updateScene();
  else updateProjectTab(project);
  for (const tab of projectTabs) if (tab.sources?.includes(project)) updateProjectTab(tab);
  renderMcpSessions();
  toast('已保存 .' + saved.format);
  return { ...saved, blockCount };
}

async function saveCurrentProject(asFormat, project = activeProject) {
  const format = asFormat ?? project.file?.format;
  if (!format) {
    headerMenus.open(byId('export-menu-button'));
    return null;
  }
  headerMenus.close();
  let path = asFormat ? null : project.file.path;
  if (!path) {
    path = await chooseStructureSavePath(project.scene.name, format);
    if (!path) return null;
    requireUnusedSavePath(path, project);
  }
  return writeProject(project, path, format, true);
}

async function saveWorkspaceProjects(sources) {
  const savedProjects = [];
  const failed = [];
  for (const source of sources.filter(isProjectDirty)) {
    const { path, format } = source.file;
    try {
      const saved = await writeProject(source, path, format, true);
      savedProjects.push({ projectId: source.id, ...saved });
    } catch (error) {
      failed.push({ projectId: source.id, path, error: errorMessage(error) });
    }
  }
  return { savedProjects, failed };
}

function saveProject(asFormat) {
  return projectAction(async () => {
    const { sources } = activeProject;
    if (!sources) return saveCurrentProject(asFormat);
    headerMenus.close();
    if (asFormat) throw new Error('请切换到源文件标签页导出结构。');
    const { savedProjects, failed } = await saveWorkspaceProjects(sources);
    const saved = savedProjects.length;
    if (failed.length) {
      const details = failed.map(({ path, error }) => `${fileInfo(path).filename} · ${error}`).join('\n');
      throw new Error(`已保存 ${saved} 个文件，${failed.length} 个失败。\n${details}`);
    }
    toast(saved ? `已保存 ${saved} 个文件` : '所有文件已保存');
  });
}

function saveMcpProject({ path, format, overwrite }, project) {
  return projectAction(async () => {
    if (project.sources) {
      if (path !== undefined || format !== undefined) throw new Error('Save a side by side workspace to its source files without path or format.');
      if (overwrite !== undefined && typeof overwrite !== 'boolean') throw new Error('overwrite must be a boolean.');
      if (overwrite === false) throw new Error('Saving a side by side workspace updates its source files. Omit overwrite or set it to true.');
      return saveWorkspaceProjects(project.sources);
    }
    const { file } = project;
    const explicitFile = path === undefined ? null : structureFileInfo(path);
    if (format !== undefined && !STRUCTURE_FORMATS.includes(format)) throw new Error(`Choose a format from ${STRUCTURE_FORMATS.join(', ')}.`);
    if (overwrite !== undefined && typeof overwrite !== 'boolean') throw new Error('overwrite must be a boolean.');
    const selectedFormat = format ?? explicitFile?.format ?? file?.format ?? 'litematic';
    if (explicitFile && explicitFile.format !== selectedFormat) {
      throw new Error('The file extension must match the selected structure format.');
    }
    const currentPath = file?.format === selectedFormat ? file.path : null;
    const target = path ?? currentPath;
    const replace = overwrite ?? (path === undefined && Boolean(target));
    return writeProject(project, target, selectedFormat, replace);
  });
}

function updateCatalog() {
  const active = [...packs.values()].filter(pack => pack.data).map(pack => pack.data);
  const version = [...packs.values()].findLast(pack => pack.kind === 'jar' && pack.data?.minecraftVersion)?.data.minecraftVersion ?? null;
  if (version !== officialVersion) {
    officialVersion = version;
    officialLocales = [];
    officialLanguages = new Map();
  }
  catalog = new BlockCatalog(active, appSettings.locale, officialLanguages);
  modelPreview.setCatalog();
  chooseBrush(brush && catalog.blocks.has(brush.name) ? brush : null, false, brushEntity);
  renderSelectionState(build.selected, true);
  blockEntityEditor.updateOptions();
  viewport?.setCatalog(catalog);
  const selectedModId = modIdFilter.value;
  renderModIds();
  if (modIdFilter.value !== selectedModId) resetPalette();
  else renderPalette(false);
  renderLanguages();
  void refreshColorPalette();
  void loadOfficialLanguage();
}

function renderModIds() {
  const selected = modIdFilter.value;
  const ids = catalog.namespaces;
  modIdFilter.replaceChildren(new Option('全部模组', ''), ...ids.map(id => new Option(id, id)));
  modIdFilter.value = ids.includes(selected) ? selected : '';
  modIdFilter.disabled = !ids.length;
}

function renderLanguages() {
  const { locale } = appSettings;
  const preferred = [DEFAULT_LOCALE, ENGLISH_LOCALE];
  const others = [...new Set([...officialLocales, ...catalog.languages.keys(), locale])]
    .filter(code => !preferred.includes(code))
    .map(code => new Option(localeName(code), code))
    .sort((a, b) => a.text.localeCompare(b.text));
  const options = [...preferred.map(code => new Option(localeName(code), code)), ...others];
  const input = byId('block-language');
  input.replaceChildren(...options);
  input.value = locale;
  input.toggleAttribute('aria-busy', languageRequests.has(`${officialVersion}/${locale}`));
  const draft = settingsDialog.open ? settingsLanguage.value : locale;
  settingsLanguage.replaceChildren(...options.map(option => option.cloneNode(true)));
  settingsLanguage.value = options.some(option => option.value === draft) ? draft : locale;
}

function updateNames() {
  catalog.setLocale(appSettings.locale);
  renderSelectedBlock(inspectedSelection);
  renderPalette(false);
  renderLanguages();
  void refreshColorPalette();
}

async function loadOfficialLanguage() {
  if (!desktop || !officialVersion) return;
  const version = officialVersion;
  const code = appSettings.locale;
  if (officialLanguages.has(code)) return;
  const key = `${version}/${code}`;
  if (languageRequests.has(key)) return;
  const input = byId('block-language');
  languageRequests.add(key);
  input.setAttribute('aria-busy', 'true');
  try {
    const result = await minecraftTranslations(version, code);
    if (version !== officialVersion) return;
    if (result.locales.length) officialLocales = result.locales;
    if (!result.unavailable) officialLanguages.set(code, new Map(Object.entries(result.labels)));
    if (code === appSettings.locale) updateNames();
    else renderLanguages();
  } catch (error) {
    console.warn('Minecraft translations unavailable', error);
  } finally {
    languageRequests.delete(key);
    input.toggleAttribute('aria-busy', languageRequests.has(`${officialVersion}/${appSettings.locale}`));
  }
}

const packMotion = matchMedia('(prefers-reduced-motion: reduce)');
const packSorter = Sortable.create(packList, {
  draggable: '.pack-row',
  handle: '.pack-handle',
  dataIdAttr: 'data-pack-id',
  direction: 'vertical',
  // Use pointer dragging so Tauri's native file drop remains available.
  forceFallback: true,
  fallbackTolerance: 4,
  ghostClass: 'pack-placeholder',
  fallbackClass: 'pack-dragging',
  animation: packMotion.matches ? 0 : 160,
  easing: 'ease-out',
  disabled: true,
  onEnd({ item, oldDraggableIndex, newDraggableIndex }) {
    if (!packBusy && oldDraggableIndex !== newDraggableIndex) {
      void savePackOrder(packSorter.toArray(), item.dataset.packId);
    }
  },
});
packMotion.addEventListener('change', ({ matches }) => packSorter.option('animation', matches ? 0 : 160));

function saveGroups(next) {
  localStorage.setItem(groupKey, JSON.stringify(next));
  groupState = next;
}

function saveGroupOrder(ids) {
  const next = structuredClone(groupState);
  next.groups[next.active].ids = ids;
  saveGroups(next);
}

async function activateGroup(next) {
  saveGroups(next);
  groupForm.hidden = true;
  const selected = new Map(currentGroup().ids.map(id => [id, packs.get(id) ?? { ...packSources.get(id) }]));
  let completed = 0;
  for (const pack of selected.values()) {
    if (!pack.data) await loadPack(pack, selected.size, completed);
    completed++;
  }
  packs = selected;
  updateCatalog();
  const failed = [...packs.values()].filter(pack => pack.error).length;
  status(`资源组：${currentGroup().name}${failed ? ` · ${failed} 个资源包未能加载` : ''}`);
}

groupSelect.addEventListener('change', () => {
  const index = groupSelect.selectedIndex;
  void packAction(() => activateGroup(editGroup(groupState, 'switch', index)));
});
for (const button of document.querySelectorAll('[data-group]')) {
  button.addEventListener('click', () => {
    const action = button.dataset.group;
    if (action === 'delete') return packAction(() => activateGroup(editGroup(groupState, action)));
    groupForm.hidden = false;
    groupForm.dataset.action = action;
    groupName.value = action === 'rename' ? currentGroup().name : '';
    groupForm.querySelector('[type=submit]').textContent = button.textContent;
    groupName.focus();
    groupName.select();
  });
}
groupForm.addEventListener('submit', event => {
  event.preventDefault();
  void packAction(() => activateGroup(editGroup(groupState, groupForm.dataset.action, groupName.value)));
});
byId('pack-group-cancel').onclick = () => { groupForm.hidden = true; };
byId('pack-dialog').addEventListener('close', () => { groupForm.hidden = true; });

function updatePackControls() {
  for (const control of document.querySelectorAll('.pack-groups :is(select, button, input)')) {
    control.disabled = !desktop || packBusy || (control.dataset.group === 'delete' && (packs.size > 0 || groupState.groups.length === 1));
  }
  const canSort = desktop && !packBusy && packs.size > 1;
  packSorter.option('disabled', !canSort);
  for (const button of packImportButtons) {
    button.disabled = packBusy || !desktop;
  }
  for (const button of packList.querySelectorAll('.pack-reload, .pack-remove')) button.disabled = packBusy;
  for (const button of packList.querySelectorAll('.pack-handle')) button.disabled = !canSort;
}

function renderPacks() {
  groupSelect.replaceChildren(...groupState.groups.map(group => new Option(`${group.name} (${group.ids.length})`)));
  groupSelect.selectedIndex = groupState.active;
  byId('pack-group-caption').textContent = `资源包 · ${currentGroup().name}`;
  packList.replaceChildren();
  const listed = [...packs.values()];
  const active = listed.filter(pack => pack.data).length;
  const failed = listed.filter(pack => pack.error).length;
  byId('pack-summary').textContent = failed
    ? `${active} 个已加载 · ${failed} 个失败`
    : active ? `${active} 个全局资源包` : '尚未加载资源包';
  byId('pack-manager').lastChild.textContent = packs.size ? '管理' : '导入';
  if (!packs.size) {
    const message = document.createElement('p');
    message.className = 'palette-message';
    message.textContent = packBusy ? '正在读取资源包…' : desktop ? '尚未导入资源包' : '请在桌面应用中导入资源包';
    packList.append(message);
  }
  for (const pack of listed.reverse()) {
    const row = document.createElement('div');
    row.className = 'pack-row';
    row.dataset.packId = pack.id;
    const handle = document.createElement('button');
    handle.className = 'icon-button small pack-handle';
    handle.title = '拖动排序，也可使用方向键';
    handle.setAttribute('aria-label', `调整 ${pack.name} 的顺序`);
    handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown');
    handle.append(icon('grip-vertical'));
    handle.addEventListener('keydown', event => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      event.preventDefault();
      if (packBusy || Sortable.active) return;
      const ids = packSorter.toArray();
      const from = ids.indexOf(pack.id);
      const to = from + (event.key === 'ArrowUp' ? -1 : 1);
      if (to < 0 || to >= ids.length) return;
      ids.splice(from, 1);
      ids.splice(to, 0, pack.id);
      packSorter.sort(ids, true);
      void savePackOrder(ids, pack.id);
    });
    const text = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = pack.name;
    name.title = pack.name;
    const detail = document.createElement('span');
    const kind = pack.kind === 'folder' ? '文件夹' : pack.kind.toUpperCase();
    const summary = [];
    if (pack.data?.states.size) summary.push(`${pack.data.states.size.toLocaleString()} 个方块定义`);
    if (pack.data?.languages.size) {
      summary.push(`${pack.data.languages.size.toLocaleString()} 种语言`);
      detail.title = [...pack.data.languages.keys()].map(localeName).join('、');
    }
    detail.textContent = pack.error ? `加载失败 · ${pack.error}` : pack.data ? [kind, ...summary].join(' · ') : '正在加载…';
    if (pack.error) {
      detail.className = 'pack-load-error';
      if (pack.data) detail.append('（仍使用上次加载的资源）');
    }
    text.append(name, detail);
    if (pack.path) {
      const source = document.createElement('span');
      source.className = 'pack-source';
      source.textContent = source.title = pack.path;
      text.append(source);
    }
    const reload = document.createElement('button');
    reload.type = 'button';
    reload.className = 'icon-button small pack-reload';
    reload.title = '重新加载资源包';
    reload.setAttribute('aria-label', `重新加载 ${pack.name}`);
    reload.append(icon('refresh-cw'));
    reload.addEventListener('click', () => reloadPack(pack.id));
    const remove = document.createElement('button');
    remove.className = 'icon-button small danger pack-remove';
    remove.title = '从资源包列表移除';
    remove.setAttribute('aria-label', `移除 ${pack.name}`);
    remove.append(icon('trash-2'));
    remove.addEventListener('click', () => packAction(async () => {
      const shared = groupState.groups.some((group, i) => i !== groupState.active && group.ids.includes(pack.id));
      if (!shared) {
        await packsOnDisk.remove(pack.id);
        packSources.delete(pack.id);
      }
      saveGroupOrder([...packs.keys()].filter(id => id !== pack.id));
      packs.delete(pack.id);
      updateCatalog();
      status(`已移除 ${pack.name}`);
    }));
    row.append(handle, text, reload, remove);
    packList.append(row);
  }
  updatePackControls();
}

for (const panel of packProgressPanels) panel.append(byId('pack-progress-template').content.cloneNode(true));

function showPackProgress(progress) {
  for (const panel of packProgressPanels) {
    panel.hidden = !progress;
    if (!progress) continue;
    const { total, completed = 0, name, stage, processed, files } = progress;
    panel.querySelector('[data-progress-count]').textContent = total ? completed + ' / ' + total : '';
    const label = panel.querySelector('[data-progress-name]');
    label.textContent = name || '当前资源包';
    label.title = label.textContent;
    panel.querySelector('[data-progress-stage]').textContent = files ? stage + ' ' + processed + ' / ' + files : stage;
    const totalBar = panel.querySelector('[data-progress-total]');
    const packBar = panel.querySelector('[data-progress-pack]');
    if (total) {
      totalBar.max = total;
      totalBar.value = Math.min(total, completed + (files ? processed / files : 0));
    } else totalBar.removeAttribute('value');
    if (files) {
      packBar.max = files;
      packBar.value = processed;
    } else packBar.removeAttribute('value');
  }
}

async function loadPack(pack, total, completed) {
  const progress = { total, completed, name: pack.name };
  showPackProgress({ ...progress, stage: '读取文件' });
  try {
    pack.data = await loadArchive(await packsOnDisk.read(pack.id), ({ stage, processed, total: files }) => {
      showPackProgress({ ...progress, stage: stage === 'unpack' ? '解压资源' : '索引文件', processed, files });
    });
    delete pack.error;
  } catch (error) {
    pack.error = errorMessage(error);
  }
}

function packAction(action, { refreshList = renderPacks, propagateError = false } = {}) {
  const pending = packQueue.then(() => runPackAction(action, refreshList, propagateError));
  packQueue = pending.catch(error => {
    if (!propagateError) handleError(error);
  });
  return pending;
}

async function runPackAction(action, refreshList, propagateError) {
  packBusy = true;
  const message = byId('pack-error');
  message.hidden = true;
  updatePackControls();
  try { return await action(); }
  catch (error) {
    if (propagateError) throw error;
    message.textContent = errorMessage(error);
    message.hidden = false;
    if (!byId('pack-dialog').open) handleError(error);
  } finally {
    packBusy = false;
    showPackProgress(null);
    refreshList();
  }
}

function reloadPack(id) {
  return packAction(async () => {
    const pack = packs.get(id);
    if (!pack) return;
    await loadPack(pack, 1, 0);
    if (pack.error) {
      status(`重新加载 ${pack.name} 失败`);
      return;
    }
    showPackProgress({ total: 1, completed: 1, name: pack.name, stage: '更新方块库' });
    updateCatalog();
    status(`已重新加载 ${pack.name}`);
  }, { refreshList: () => {
    renderPacks();
    if (byId('pack-dialog').open) {
      packList.querySelector(`[data-pack-id="${CSS.escape(id)}"] .pack-reload`)?.focus({ preventScroll: true });
    }
  } });
}

function savePackOrder(displayOrder, movedId) {
  return packAction(async () => {
    if (displayOrder.length !== packs.size || displayOrder.some(id => !packs.has(id))) return;
    const ids = [...displayOrder].reverse();
    saveGroupOrder(ids);
    packs = new Map(ids.map(id => [id, packs.get(id)]));
    updateCatalog();
    status(`已调整 ${packs.get(movedId).name} 的加载顺序`);
  }, { refreshList: () => {
    const savedOrder = [...packs.keys()].reverse();
    if (packSorter.toArray().some((id, index) => id !== savedOrder[index])) {
      packSorter.sort(savedOrder, true);
    }
    updatePackControls();
    if (byId('pack-dialog').open) {
      packList.querySelector(`[data-pack-id="${CSS.escape(movedId)}"] .pack-handle`)?.focus({ preventScroll: true });
    }
  } });
}

async function importPack(path, total, completed, name) {
  showPackProgress({ total, completed, name, stage: '添加资源包' });
  const pack = await packsOnDisk.import(path);
  packSources.set(pack.id, { ...pack });
  packs.set(pack.id, pack);
  await loadPack(pack, total, completed);
  if (pack.error) throw new Error(pack.error);
  return pack;
}

async function importPacks(paths) {
  if (!paths.length) return [];
  const failures = [];
  const total = paths.length;
  const imported = [];
  const previousPackCount = packs.size;
  for (const [completed, path] of paths.entries()) {
    const filename = typeof path === 'string' ? fileInfo(path).filename : path.name;
    try {
      imported.push(await importPack(path, total, completed, filename));
    } catch (error) {
      failures.push(`${filename} · ${errorMessage(error)}`);
    }
  }
  if (packs.size !== previousPackCount) {
    showPackProgress({ total, completed: total, stage: '更新方块库' });
    try {
      saveGroupOrder([...packs.keys()]);
    } catch (error) {
      failures.push('保存资源包顺序失败。' + errorMessage(error));
    }
    if (imported.length) updateCatalog();
  }
  status(`已加载 ${imported.length} / ${total} 个资源包`);
  if (failures.length) throw new Error(failures.join('\n'));
  return imported;
}

function requireMcpPackImport() {
  if (mcpAccess !== 'read_write' || !allowMcpPackImport) {
    throw new Error('Resource pack import is disabled. Enable it in the editor’s MCP settings.');
  }
}

function importMcpResourcePack({ path }) {
  requireMcpPackImport();
  if (typeof path !== 'string' || !path.trim() || path.includes('\0')) {
    throw new Error('Provide an absolute resource pack path.');
  }
  return packAction(async () => {
    requireMcpPackImport();
    showPackProgress({ total: 1, name: fileInfo(path).filename, stage: '读取文件' });
    const [{ id, name, kind, data }] = await importPacks([path]);
    return { id, name, kind, blockStateCount: data.states.size };
  }, { propagateError: true });
}

async function loadPacks() {
  if (!desktop) return;
  await packAction(async () => {
    showPackProgress({ stage: '查找资源包' });
    for (const pack of await packsOnDisk.list()) packSources.set(pack.id, pack);
    let saved;
    try { saved = JSON.parse(localStorage.getItem(groupKey)); } catch { /* recover from invalid JSON */ }
    await activateGroup(restoreGroups(saved, [...packSources.keys()]));
  });
}

function readAppSettings() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(APP_SETTINGS_KEY)); }
  catch { /* Invalid saved preferences fall back to their defaults. */ }
  const locale = normalizeLocale(saved?.locale) ?? normalizeLocale(localStorage.getItem(LOCALE_KEY)) ?? DEFAULT_LOCALE;
  const blockLimit = Number.isSafeInteger(saved?.blockLimit) && saved.blockLimit >= 0 ? saved.blockLimit : DEFAULT_BLOCK_LIMIT;
  const minecraftVersion = dataVersionFor(saved?.minecraftVersion) === undefined ? '' : saved.minecraftVersion;
  return { locale, blockLimit, minecraftVersion };
}

function saveAppSettings(next) {
  localStorage.setItem(APP_SETTINGS_KEY, JSON.stringify(next));
  const previous = appSettings;
  appSettings = next;
  if (next.blockLimit !== previous.blockLimit) {
    for (const { scene } of projectTabs) scene.blockLimit = next.blockLimit;
    updateSceneLimit();
  }
  if (next.locale !== previous.locale) {
    updateNames();
    void loadOfficialLanguage();
  }
}

function updateLimitWarning() {
  const over = settingsLimit.valueAsNumber > BLOCK_COUNT_WARNING;
  byId('settings-limit-warning').hidden = !over;
  settingsLimit.setAttribute('aria-describedby', over ? 'settings-limit-note settings-limit-warning' : 'settings-limit-note');
}

function minecraftVersionOptions() {
  return MINECRAFT_RELEASES.map(([version]) => new Option(version, version));
}

function showAppSettings() {
  settingsLanguage.value = appSettings.locale;
  settingsVersion.replaceChildren(new Option('沿用当前项目（首次启动为 1.21.1）', ''), ...minecraftVersionOptions());
  settingsVersion.value = appSettings.minecraftVersion;
  settingsLimit.value = appSettings.blockLimit;
  settingsError.hidden = true;
  updateLimitWarning();
  settingsDialog.showModal();
}

function projectSettings() {
  byId('edit-name').value = build.name;
  const versions = byId('edit-minecraft-version');
  const currentVersion = minecraftVersionFor(build.dataVersion);
  const currentValue = currentVersion ?? String(build.dataVersion);
  const options = minecraftVersionOptions();
  if (!currentVersion) options.unshift(new Option('保留原版本', currentValue));
  versions.replaceChildren(...options);
  versions.value = currentValue;
  byId('project-dialog').showModal();
}

async function openDroppedFiles(files) {
  const archives = [];
  const structures = [];
  const unsupported = [];
  for (const file of files) {
    const { filename, extension } = fileInfo(file);
    if (STRUCTURE_FORMATS.includes(extension)) structures.push(file);
    else if (PACK_ARCHIVE_FORMATS.includes(extension)) archives.push(file);
    else unsupported.push(filename);
  }
  if (archives.length) await packAction(() => importPacks(archives));
  if (structures.length && await openEditorProjects(() => structures)) {
    byId('pack-dialog').close();
    byId('project-dialog').close();
  }
  if (unsupported.length) {
    handleError(new Error(`无法处理 ${unsupported.join('、')}。支持 ZIP、JAR、NBT、Litematic 和 MCStructure。`));
  }
}

async function registerFileDrop() {
  if (!desktop) return;
  const hint = byId('file-drop-hint');
  const formats = STRUCTURE_FORMATS.map(format => '.' + format).join(' / ');
  byId('file-drop-formats').textContent = '.zip / .jar · ' + formats;
  let queue = Promise.resolve();
  const drop = files => {
    hint.hidePopover();
    if (files.length) queue = queue.then(() => openDroppedFiles(files)).catch(handleError);
  };
  await getCurrentWindow().onDragDropEvent(({ payload }) => {
    if (payload.type === 'enter') hint.showPopover();
    if (payload.type === 'leave') hint.hidePopover();
    if (payload.type === 'drop') drop(payload.paths);
  });
}

byId('tools').addEventListener('click', event => {
  const button = event.target.closest('[data-tool]');
  if (button) toggleTool(button.dataset.tool);
});
byId('palette-filters').addEventListener('click', event => {
  const button = event.target.closest('[data-category]');
  if (!button) return;
  category = button.dataset.category;
  for (const filter of byId('palette-filters').children) filter.setAttribute('aria-pressed', String(filter === button));
  resetPalette();
});
paletteSearch.addEventListener('input', resetPalette);
paletteHighlight.addEventListener('change', updateSearchHighlight);
paletteFavorites.addEventListener('click', () => {
  favoritesOnly = !favoritesOnly;
  paletteFavorites.setAttribute('aria-pressed', String(favoritesOnly));
  resetPalette();
});
modIdFilter.addEventListener('change', resetPalette);
byId('block-language').addEventListener('change', event => {
  try { saveAppSettings({ ...appSettings, locale: event.target.value }); }
  catch (error) { handleError(error); }
});
palette.addEventListener('click', event => {
  const favorite = event.target.closest('.tile-favorite');
  if (favorite) {
    const block = catalog.blocks.get(favorite.previousElementSibling.dataset.block);
    const updated = new Set(favoriteBlocks);
    if (!updated.delete(block.name)) updated.add(block.name);
    try {
      localStorage.setItem(FAVORITES_KEY, JSON.stringify([...updated]));
    } catch (error) {
      handleError(new Error('无法保存方块收藏。' + errorMessage(error)));
      return;
    }
    favoriteBlocks = updated;
    if (!favoritesOnly) {
      updateFavoriteButton(favorite, block);
      return;
    }
    const focused = document.activeElement === favorite;
    renderPalette(false);
    if (focused && !favorite.isConnected) paletteFavorites.focus({ preventScroll: true });
    return;
  }
  const tile = event.target.closest('[data-block]');
  if (!tile) return;
  const block = catalog.blocks.get(tile.dataset.block);
  if (brush?.name !== block.name) chooseBrush(block.state, true);
  if (brushPopoverTile === tile) brushPopover.hidePopover();
  else showBrushPopover(tile, block, event.detail === 0);
});
brushPopover.addEventListener('beforetoggle', event => {
  if (event.newState !== 'closed') return;
  brushPopoverTile?.setAttribute('aria-expanded', 'false');
  brushPopoverTile = undefined;
});
byId('close-brush-popover').addEventListener('click', () => brushPopover.hidePopover());
paletteScroll.addEventListener('scroll', positionBrushPopover);
window.addEventListener('resize', positionBrushPopover);

for (const button of document.querySelectorAll('[data-close]')) button.addEventListener('click', () => button.closest('dialog').close());
for (const button of presetButtons) button.addEventListener('click', () => {
  const preset = button.dataset.preset;
  viewport?.rotateToPreset(preset);
  focusPreset = preset;
});
for (const button of projectionButtons) button.addEventListener('click', () => setProjection(button.dataset.projection));
for (const [view, endpoint] of compassEndpoints) endpoint.addEventListener('click', () => frame(view, viewport?.projection));
for (const button of document.querySelectorAll('[data-rotation]')) button.addEventListener('click', () => {
  try { build.transform({ rotation: Number(button.dataset.rotation) }); }
  catch (error) { handleError(error); }
});
byId('work-layer').addEventListener('change', event => {
  const input = event.target;
  if (!input.checkValidity() || !Number.isInteger(input.valueAsNumber)) {
    input.value = viewport?.layer ?? 0;
    handleError(new Error('工作层需要整数 Y 坐标。'));
    return;
  }
  viewport?.setLayer(input.valueAsNumber);
});
byId('transform').addEventListener('submit', event => {
  event.preventDefault();
  try { build.transform({ origin: originFields.map(input => input.valueAsNumber), size: sizeFields.map(input => input.valueAsNumber) }); }
  catch (error) { handleError(error); }
});
byId('project-form').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const version = byId('edit-minecraft-version').value;
    build.setMetadata(byId('edit-name').value, dataVersionFor(version) ?? Number(version));
    byId('project-dialog').close();
  } catch (error) { handleError(error); }
});
settingsLimit.max = String(Number.MAX_SAFE_INTEGER);
settingsLimit.addEventListener('input', updateLimitWarning);
onClick('reset-block-limit', () => {
  settingsLimit.value = DEFAULT_BLOCK_LIMIT;
  updateLimitWarning();
});
byId('app-settings-form').addEventListener('submit', event => {
  event.preventDefault();
  try {
    saveAppSettings({ blockLimit: settingsLimit.valueAsNumber, locale: settingsLanguage.value, minecraftVersion: settingsVersion.value });
    settingsDialog.close();
    status('已应用设置');
  } catch (error) {
    settingsError.textContent = errorMessage(error);
    settingsError.hidden = false;
  }
});

onClick('project-new', () => projectAction(() => newProject()));
onClick('project-open', () => openEditorProjects(chooseStructureFiles));
onClick('project-workspace', showWorkspacePicker);
byId('workspace-form').addEventListener('submit', event => {
  event.preventDefault();
  const ids = new Set([...byId('workspace-files').querySelectorAll('input:checked')].map(input => input.value));
  projectAction(() => openWorkspace(projectTabs.filter(project => ids.has(project.id))))
    .then(() => byId('workspace-dialog').close()).catch(error => {
      const message = byId('workspace-error');
      message.textContent = errorMessage(error);
      message.hidden = false;
    });
});
onClick('open-jigsaw-test', bindJigsawTest({
  currentTemplate: () => currentJigsawTemplate(activeProject),
  showResult: result => projectAction(() => showJigsawResult(result)),
}));
onClick('jigsaw-test-reroll', () => projectAction(() => withFileProgress('正在重掷结构预览', async report => {
  const project = activeProject;
  await report(project.scene.name, '用新种子拼接模板');
  const result = await rerollJigsaw(project, undefined, AbortSignal.timeout(105_000));
  showJigsawResult(result, undefined, project);
})));
onClick('project-save', () => saveProject());
onClick('project-close', () => closeProjectTab(activeProject));
onClick('project-settings', projectSettings);
onClick('app-settings', showAppSettings);
onClick('scene-settings', projectSettings);
onClick('search-blocks', () => paletteSearch.focus());
for (const button of byId('export-menu').querySelectorAll('[data-format]')) button.addEventListener('click', () => {
  saveProject(button.dataset.format).catch(handleError);
});
document.addEventListener('click', event => {
  if (brushPopoverTile && !brushPopover.contains(event.target) && !brushPopoverTile.contains(event.target)) {
    brushPopover.hidePopover();
  }
});
onClick('undo', () => applyHistory('undo'));
onClick('redo', () => applyHistory('redo'));
onClick('record-edits', () => recording ? stopRecording() : startRecording());
onClick('replay-edits', togglePlayback);
onClick('copy-selection', copySelection);
onClick('grid-toggle', event => event.currentTarget.setAttribute('aria-pressed', String(viewport?.toggleGrid() ?? false)));
onClick('frame', () => frame());
onClick('export-image', saveViewportImage);
onClick('select-all', () => { toggleTool('select'); build.select(build.blocks.keys()); });
onClick('delete-selection', () => { if (build.removeSelection()) status('已删除选区'); });
onClick('pack-manager', () => { renderPacks(); byId('pack-dialog').showModal(); });
for (const button of packImportButtons) {
  button.addEventListener('click', () => packAction(async () => {
    await importPacks(await packsOnDisk.choose(button.dataset.packType));
  }));
}

onClick('help', () => byId('help-dialog').showModal());

function renderMcpSessions() {
  for (const project of projectTabs) if (project.controls) updateProjectTab(project);
  const sessions = mcpSessions.all;
  byId('mcp-session-count').textContent = sessions.length.toLocaleString();
  byId('mcp-session-empty').hidden = Boolean(sessions.length);
  const list = byId('mcp-session-list');
  list.replaceChildren(...sessions.map(session => {
    const row = document.createElement('li');
    const details = document.createElement('div');
    const name = document.createElement('strong');
    name.textContent = session.name;
    name.title = [session.name, session.version].filter(Boolean).join(' ');
    const summary = document.createElement('small');
    const { project } = session;
    summary.textContent = [session.id.slice(0, 8), project ? (project.file?.path ? fileInfo(project.file.path).filename : project.scene.name) : '未接管项目'].join(' · ');
    summary.title = [session.id, project?.file?.path ?? project?.scene.name].filter(Boolean).join('\n');
    details.append(name, summary);
    row.append(details);
    if (project) {
      const release = document.createElement('button');
      release.className = 'button subtle';
      release.type = 'button';
      release.textContent = '释放接管';
      release.setAttribute('aria-label', `释放 ${session.name} 的接管`);
      release.addEventListener('click', () => {
        mcpSessions.release(session);
        list.focus();
      });
      row.append(release);
    }
    return row;
  }));
}

function renderMcp(resetPort = false) {
  const online = Boolean(mcp.url && !mcp.error);
  const accessMode = mcpAccessModes[mcpAccess];
  const stateLabel = online ? accessMode.label : mcp.error ? '不可用' : '启动中';
  const description = mcp.error || (online ? 'MCP 服务正在监听本机连接。' : '正在启动 MCP 服务…');
  for (const id of ['mcp-status', 'mcp-statusbar']) {
    const indicator = byId(id);
    indicator.classList.toggle('online', online && mcpAccess !== 'disabled');
    indicator.classList.toggle('offline', Boolean(mcp.error));
    indicator.title = online ? `${description}\n${mcp.url}` : description;
  }
  byId('mcp-status-label').textContent = `MCP ${stateLabel}`;
  byId('mcp-dialog-status').textContent = description;
  byId('mcp-address').value = mcp.url;
  byId('copy-mcp').disabled = !online;
  const port = byId('mcp-port');
  byId('mcp-port-form').hidden = !desktop;
  if (resetPort) port.value = mcp.port ?? '';
  port.disabled = byId('mcp-apply-port').disabled = !mcp.port || mcpSettingsBusy;
  const access = byId('mcp-access');
  access.value = mcpAccess;
  access.disabled = !mcp.url || mcpSettingsBusy;
  byId('mcp-access-note').textContent = accessMode.note;
  const permission = byId('mcp-allow-pack-import');
  permission.checked = allowMcpPackImport;
  permission.disabled = !online || mcpAccess !== 'read_write' || mcpSettingsBusy;
  renderMcpSessions();
}

function receiveMcpStatus(current) {
  mcp = current;
  mcpAccess = current.access ?? mcpAccess;
  allowMcpPackImport = current.allowPackImport ?? allowMcpPackImport;
}

async function applyMcpSettings(update) {
  if (mcpSettingsBusy) return;
  const feedback = byId('mcp-settings-result');
  const previousPort = mcp.port;
  mcpSettingsBusy = true;
  feedback.hidden = true;
  renderMcp();
  try {
    if (desktop) receiveMcpStatus(await configureMcp(update));
    else {
      if (update.access !== undefined) {
        localStorage.setItem(MCP_ACCESS_KEY, update.access);
        mcpAccess = update.access;
      }
      allowMcpPackImport = mcpAccess === 'read_write' && (update.allowPackImport ?? allowMcpPackImport);
    }
    if (update.port !== undefined) {
      byId('mcp-port').value = mcp.port;
      feedback.textContent = previousPort === mcp.port ? '端口已应用。' : '端口已切换，请用新地址重新连接 MCP 客户端。';
      feedback.classList.remove('error');
      feedback.hidden = false;
    }
    if (mcpAccess !== 'read_write') mcpSessions.releaseAll();
  } catch (error) {
    feedback.textContent = errorMessage(error);
    feedback.classList.add('error');
    feedback.hidden = false;
  } finally {
    mcpSettingsBusy = false;
    renderMcp();
  }
}

byId('mcp-port-form').addEventListener('submit', event => {
  event.preventDefault();
  if (event.isTrusted) void applyMcpSettings({ port: byId('mcp-port').valueAsNumber });
});
byId('mcp-access').addEventListener('change', event => {
  if (event.isTrusted) void applyMcpSettings({ access: event.target.value });
  else renderMcp();
});
byId('mcp-allow-pack-import').addEventListener('change', event => {
  if (event.isTrusted) void applyMcpSettings({ allowPackImport: event.target.checked });
  else renderMcp();
});

function showMcpSettings() {
  byId('mcp-settings-result').hidden = true;
  renderMcp(true);
  byId('mcp-dialog').showModal();
}
onClick('mcp-status', showMcpSettings);
onClick('mcp-statusbar', showMcpSettings);
onClick('app-settings-mcp', showMcpSettings);
onClick('copy-mcp', async () => {
  const input = byId('mcp-address');
  input.select();
  if (!document.execCommand('copy')) await navigator.clipboard.writeText(mcp.url);
  byId('mcp-dialog-status').textContent = '已复制连接地址。';
});

const menuShortcuts = {
  n: 'project-new', o: 'project-open', s: 'project-save', w: 'project-close', ',': 'app-settings',
  'shift+e': 'export-menu-button', 'shift+s': 'export-menu-button', 'shift+m': 'mcp-status', 'shift+p': 'pack-manager',
};
const clipboardShortcuts = { c: 'copy-selection', v: 'paste-selection' };

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || document.querySelector('dialog[open]')) return;
  const editing = event.target.isContentEditable || event.target.matches?.('input, select, textarea');
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey) {
    const chord = event.shiftKey ? 'shift+' + key : key;
    if (Object.hasOwn(menuShortcuts, chord)) {
      const command = menuShortcuts[chord];
      event.preventDefault();
      if (!event.repeat) {
        if (command !== 'export-menu-button') headerMenus.close(true);
        byId(command).click();
      }
      return;
    }
    if (replayViewLocked()) return;
    if (!editing && Object.hasOwn(clipboardShortcuts, chord)) {
      const button = byId(clipboardShortcuts[chord]);
      if (button.disabled || (chord === 'c' && window.getSelection()?.isCollapsed === false)) return;
      event.preventDefault();
      headerMenus.close(true);
      if (!event.repeat) button.click();
    } else if ((!editing || event.target.matches?.('#selection-state-fields select')) && ['z', 'shift+z', 'y'].includes(chord)) {
      event.preventDefault();
      headerMenus.close(true);
      byId(chord === 'z' ? 'undo' : 'redo').click();
    } else if (!editing && chord === 'a') {
      event.preventDefault();
      headerMenus.close(true);
      byId('select-all').click();
    }
    return;
  }
  if (key === 'f1' && !event.altKey) {
    event.preventDefault();
    headerMenus.close(true);
    if (!event.repeat) byId('help').click();
    return;
  }
  if (key === 'escape' && !event.altKey && !event.repeat) {
    if (headerMenus.close(true)) {
      event.preventDefault();
    } else if (replayViewLocked()) {
      event.preventDefault();
      togglePlayback();
    } else if (brushPopover.matches(':popover-open')) {
      event.preventDefault();
      brushPopover.hidePopover();
    } else if (tool === 'paste') {
      toggleTool('select');
    } else if (!editing) {
      firstCorner = null;
      build.select([]);
      status(tools[tool]);
    }
    return;
  }
  if (replayViewLocked() || editing || event.altKey) return;
  const shortcut = { v: 'select', p: 'place', r: 'replace', e: 'erase', b: 'box', g: 'fill', i: 'pick' };
  if (Object.hasOwn(shortcut, key) || ['f', 'delete', '/'].includes(key)) headerMenus.close(true);
  if (shortcut[key]) toggleTool(shortcut[key]);
  if (key === 'f') frame();
  if (key === 'delete') build.removeSelection();
  if (key === '/') { event.preventDefault(); byId('search-blocks').click(); }
});

let compassOrientation;
try {
  viewport = new Viewport(byId('viewport'), build, catalog, {
    click: clickScene,
    hover,
    fps: rate => {
      const label = `${rate} FPS`;
      if (viewportFps.textContent !== label) viewportFps.textContent = label;
    },
    orientation: quaternion => {
      if (compassOrientation?.equals(quaternion)) return;
      compassOrientation = quaternion.clone();
      drawCompass(compass, quaternion, compassEndpoints);
    },
  });
} catch (error) {
  byId('view-error').textContent = `无法启动 WebGL 2。${errorMessage(error)}`;
  byId('view-error').hidden = false;
  paletteHighlight.disabled = true;
  for (const button of [...projectionButtons, ...presetButtons, ...compassEndpoints.values()]) button.disabled = true;
  console.error(error);
}
observeScene();
renderProjectTabs();
updateReplayControls();
updateScene();
renderPalette();
renderLanguages();
renderPacks();
renderMcp();

await guardWindowClose().catch(handleError);
const restoringPacks = loadPacks();
await registerFileDrop().catch(handleError);
await restoringPacks;
if (desktop) {
  try {
    const editor = {
      projectInfo,
      openProjects: () => projectTabs.map(project => ({ ...projectInfo(project), active: project === activeProject })),
      access: () => mcpAccess,
      replayLocked: projectReplayLocked,
      importResourcePack: importMcpResourcePack,
      applyHistory,
      startRecording,
      stopRecording,
      exportReplay: (args, project) => projectAction(() => {
        activateMcpProject(project);
        return exportReplay(args);
      }),
      getReplayExport,
      claimProject: ({ project_id }, session) => {
        if (projectBusy) throw new Error('Another project file operation is in progress.');
        const project = project_id === undefined ? activeProject : projectTabs.find(tab => tab.id === project_id);
        if (!project) throw new Error('Unknown project_id. Use get_scene to list the open projects.');
        mcpSessions.claim(session, project);
        return projectInfo(project);
      },
      releaseProject: session => ({ released: mcpSessions.release(session) }),
      newProject: ({ name, minecraft_version, data_version, discard_unsaved = false }, session) => projectAction(() => {
        if (typeof discard_unsaved !== 'boolean') throw new Error('discard_unsaved must be a boolean.');
        checkMcpViewSwitch();
        const dataVersion = minecraft_version === undefined ? data_version ?? session.project?.scene.dataVersion : dataVersionFor(minecraft_version);
        if (minecraft_version !== undefined && dataVersion === undefined) {
          throw new Error('Choose a supported Minecraft Java release, e.g. 1.21.1.');
        }
        return newProject(name, dataVersion, session, discard_unsaved);
      }),
      openProject: openMcpProject,
      testJigsawGeneration: testMcpJigsawGeneration,
      saveProject: saveMcpProject,
      exportStructure: (scene, format) => projectAction(async () => {
        const { saved } = await writeStructure(scene, null, format, false, { preserveOrigin: false });
        return saved;
      }),
      cameraInfo: project => (project === activeProject ? viewport?.cameraInfo() : project?.camera) ?? null,
      setCamera: (position, target, projection, project) => {
        if (!viewport) throw new Error('The viewport is unavailable.');
        activateMcpProject(project);
        viewport.setCamera(position, target, projection);
        focusPreset = DEFAULT_CAMERA_PRESET;
        updateProjectionButtons();
      },
      setProjection: (projection, project) => {
        if (!viewport) throw new Error('The viewport is unavailable.');
        activateMcpProject(project);
        setProjection(projection);
      },
      frame: (preset, projection, project) => {
        if (!viewport) throw new Error('The viewport is unavailable.');
        activateMcpProject(project);
        frame(preset, projection);
      },
      capture: (width, options, project) => projectAction(() => {
        if (!viewport) throw new Error('The viewport is unavailable.');
        activateMcpProject(project);
        return viewport.capture(width, options);
      }),
      renderBlockStates: (states, followCamera, project) => {
        if (!viewport) throw new Error('The viewport is unavailable.');
        if (followCamera && project !== activeProject) {
          if (projectBusy) throw new Error('Another project file operation is in progress.');
          activateMcpProject(project);
        }
        return modelPreview.renderBlockStates(catalog, states, viewport.blockPreviewCamera(followCamera));
      },
      packs: () => [...packs.values()].map(({ id, name, kind, data }) => ({ id, name, kind, loaded: Boolean(data) })),
      catalog: () => catalog,
      edition: projectEdition,
      status,
    };
    const call = editorMcp(() => build, editor);
    const managesProject = new Set(['claim_project', 'release_project', 'new_project', 'open_project', 'test_jigsaw_generation', 'import_resource_pack']);
    receiveMcpStatus(await connectMcp(async (name, args, sessionId) => {
      const session = mcpSessions.get(sessionId);
      const project = session.project ?? activeProject;
      const write = mcpAccess === 'read_write' && !isReadOnlyMcpTool(name) && !managesProject.has(name);
      if (write) {
        if (projectBusy) throw new Error('Another project file operation is in progress.');
        if (session.requiresClaim) throw new Error('This session needs a project. Call claim_project, open_project, or new_project.');
        mcpSessions.checkAvailable(session, project);
      }
      const result = await call(name, args, { session, project });
      if (write && !session.project && !session.requiresClaim && mcpAccess === 'read_write' &&
        projectTabs.includes(project) && mcpSessions.all.includes(session)) {
        mcpSessions.claim(session, project);
      }
      return result;
    }, entries => mcpSessions.sync(entries)));
    if (mcp.error) mcp.error = `MCP 启动失败。${mcp.error}`;
  } catch (error) { mcp = { url: '', error: errorMessage(error) }; }
  renderMcp(true);
}
