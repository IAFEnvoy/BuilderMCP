import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';

export const desktop = isTauri();
export const PACK_ARCHIVE_FORMATS = ['zip', 'jar'];
export const STRUCTURE_FORMATS = ['nbt', 'litematic', 'mcstructure'];

const types = {
  nbt: 'Minecraft Java 原版结构',
  litematic: 'Litematica 投影',
  mcstructure: 'Minecraft 基岩版结构',
  png: 'PNG 图片',
};

export function safeFilename(name) {
  return name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || 'build';
}

export function fileInfo(path) {
  const filename = path.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1);
  const dot = filename.lastIndexOf('.');
  if (dot < 0) return { filename, name: filename, extension: '' };
  return { filename, name: filename.slice(0, dot), extension: filename.slice(dot + 1).toLowerCase() };
}

export function structureFileInfo(path) {
  if (typeof path !== 'string') throw new Error('请提供结构文件路径。');
  const { name, extension } = fileInfo(path);
  if (!STRUCTURE_FORMATS.includes(extension)) {
    throw new Error(`请选择 ${STRUCTURE_FORMATS.map(format => '.' + format).join('、')} 文件。`);
  }
  return { name, format: extension };
}

export async function chooseStructureFiles() {
  return (await open({ multiple: true, filters: [{ name: 'Minecraft 结构文件', extensions: STRUCTURE_FORMATS }] })) ?? [];
}

function chooseSavePath(name, extension) {
  return save({ defaultPath: `${name}.${extension}`, filters: [{ name: types[extension], extensions: [extension] }] });
}

export async function chooseStructureSavePath(name, format) {
  const path = await chooseSavePath(safeFilename(name), format);
  if (path && structureFileInfo(path).format !== format) throw new Error('文件扩展名需要与保存格式一致。');
  return path;
}

function downloadFile(bytes, name, extension) {
  const url = URL.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `${name}.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return link.download;
}

export async function saveFile(bytes, name, extension) {
  if (!desktop) return downloadFile(bytes, name, extension);
  const path = await chooseSavePath(name, extension);
  if (!path) return null;
  await invoke('save_document', { path, data: encodeBase64(bytes) });
  return path;
}

export function readStructureFile(path) {
  return invoke('read_structure_file', { path });
}

export function resolveStructurePath(path) {
  structureFileInfo(path);
  return invoke('resolve_structure_path', { path });
}

export const chooseJigsawDirectory = () => open({ directory: true });
export const chooseJigsawConfig = () => open({ filters: [{ name: '结构生成配置', extensions: ['json'] }] });

export function jigsawConfigFile(path) {
  return {
    name: fileInfo(path).filename,
    async text() { return new TextDecoder().decode(new Uint8Array(await invoke('read_jigsaw_config', { path }))); },
  };
}

export async function listJigsawFiles(path) {
  const entries = await invoke('list_jigsaw_files', { path });
  const base = path.replace(/[\\/]+$/, '');
  return entries.map(relativePath => {
    const path = base + '/' + relativePath;
    if (relativePath.endsWith('.nbt')) {
      return { relativePath, template: () => invoke('read_jigsaw_template', { path }) };
    }
    return { relativePath, ...jigsawConfigFile(path) };
  });
}

export function saveStructureFile(project, path, format, overwrite, { preserveOrigin = true } = {}) {
  return invoke('save_structure_file', { path, format, overwrite, preserveOrigin, project });
}

export function saveReplayFile(buffer, path, overwrite) {
  return invoke('save_replay_file', { path, overwrite, data: encodeBase64(new Uint8Array(buffer)) });
}

export const packsOnDisk = {
  list: () => invoke('list_resource_packs'),
  setOrder: ids => invoke('set_resource_pack_order', { ids }),
  read: async id => new Uint8Array(await invoke('read_resource_pack', { id })),
  remove: id => invoke('remove_resource_pack', { id }),
  async choose(kind) {
    if (kind === 'folder' || kind === 'archive-folder') {
      const folder = await open({ directory: true });
      if (!folder) return [];
      if (kind === 'folder') return [folder];
      const archives = await invoke('list_resource_pack_archives', { path: folder });
      if (!archives.length) throw new Error('所选文件夹中没有 ZIP 或 JAR 文件。');
      return archives;
    }
    return await open({
      multiple: true,
      filters: [{ name: '资源包 ZIP / Minecraft JAR', extensions: PACK_ARCHIVE_FORMATS }],
    }) ?? [];
  },
  import: path => invoke('import_resource_pack', { path }),
};

export const minecraftTranslations = (version, locale) => invoke('minecraft_translations', { version, locale });

export async function connectMcp(dispatch, onSessions) {
  let queue = Promise.resolve();
  await listen('builder-mcp-sessions', event => onSessions(event.payload));
  await listen('builder-mcp-request', event => {
    const { id, name, arguments: args, sessionId } = event.payload;
    queue = queue.then(async () => {
      // A client can cancel or time out while another request is using the editor.
      if (!await invoke('mcp_request_start', { id })) return;
      let reply;
      try { reply = { value: await dispatch(name, args, sessionId) }; }
      catch (error) { reply = { error: error instanceof Error ? error.message : String(error) }; }
      await invoke('mcp_reply', { id, ...reply });
    }).catch(error => console.error('MCP reply failed', error));
  });
  return invoke('mcp_ready');
}

export const configureMcp = update => invoke('configure_mcp', { update });

export function encodeBase64(bytes) {
  if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
  const parts = [];
  for (let i = 0; i < bytes.length; i += 8192) parts.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  return btoa(parts.join(''));
}

export function decodeBase64(data) {
  return Uint8Array.fromBase64 ? Uint8Array.fromBase64(data) : Uint8Array.from(atob(data), ch => ch.charCodeAt(0));
}
