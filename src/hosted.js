// 在 DSH 侧栏中运行时（由 dsh-builder-mcp 插件以 /builder-mcp/ 路径托管）使用
// 的宿主桥接层：结构文件、导出文件与语言表走插件的 HTTP 接口，资源包保存在
// 浏览器 IndexedDB 中，MCP 请求由插件的 SSE 通道推送过来。

export const hosted = typeof location !== 'undefined' && location.pathname.startsWith('/builder-mcp/');

if (hosted) document.documentElement.classList.add('hosted');

function endpoint(name) {
  return new URL('api/' + name, location.href).href;
}

async function readError(response) {
  const text = await response.text().catch(() => '');
  if (!text) return `请求失败（HTTP ${response.status}）。`;
  try {
    const payload = JSON.parse(text);
    return payload.error || text;
  } catch {
    return text;
  }
}

/** 调用插件的 JSON 接口。 */
export async function hostRequest(method, params = {}) {
  const response = await fetch(endpoint('rpc'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ method, params }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.ok !== true) {
    throw new Error(payload?.error || (await readError(response)));
  }
  return payload.value;
}

/** 读取宿主机器上的文件。 */
export async function readHostFile(path, maxBytes) {
  const response = await fetch(endpoint('file') + '?path=' + encodeURIComponent(path));
  if (!response.ok) throw new Error(await readError(response));
  if (maxBytes !== undefined && Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw new Error('结构生成资源超过允许大小。');
  }
  return new Uint8Array(await response.arrayBuffer());
}

/**
 * 写入宿主机器上的文件。`path` 可以是绝对路径，也可以是文件名；
 * 只给文件名时写入插件的 exports 目录，并返回实际路径。
 */
export async function writeHostFile(bytes, path, overwrite = false) {
  const query = new URLSearchParams();
  if (path) query.set('path', path);
  if (overwrite) query.set('overwrite', '1');
  const response = await fetch(endpoint('file') + '?' + query.toString(), {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: bytes,
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload || payload.ok !== true) {
    throw new Error(payload?.error || (await readError(response)));
  }
  return payload.value;
}

/** 读取 Minecraft 官方语言表（插件侧带缓存，避免浏览器跨域）。 */
export function hostMinecraftTranslations(version, locale) {
  return hostRequest('lang.translations', { version, locale });
}

/** 通过 SSE 接收插件推送的 MCP 调用，并回传结果。 */
export async function connectHostedMcp(dispatch, onSessions) {
  const status = await hostRequest('status');
  const source = new EventSource(new URL('events', location.href).href);
  const queue = [];
  let busy = Promise.resolve();
  source.addEventListener('sessions', event => {
    try { onSessions(JSON.parse(event.data)); }
    catch (error) { console.error('MCP session update failed', error); }
  });
  source.addEventListener('error', () => onSessions([]));
  source.addEventListener('message', event => {
    let request;
    try { request = JSON.parse(event.data); }
    catch { return; }
    queue.push(request);
    busy = busy.then(async () => {
      const current = queue.shift();
      if (!current) return;
      let reply;
      try { reply = { value: await dispatch(current.name, current.arguments, current.sessionId) }; }
      catch (error) { reply = { error: error instanceof Error ? error.message : String(error) }; }
      await hostRequest('mcp.reply', { id: current.id, ...reply }).catch(error => console.error('MCP reply failed', error));
    }).catch(error => console.error('MCP dispatch failed', error));
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('无法连接插件的事件通道。')), 5000);
    source.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    source.addEventListener('error', () => { if (!source.OPEN) { clearTimeout(timer); reject(new Error('无法连接插件的事件通道。')); } }, { once: true });
  });
  window.addEventListener('beforeunload', () => source.close());
  return status;
}

/** IndexedDB 资源包仓库，代替桌面版的 AppData 副本。 */
export const browserPacks = (() => {
  const DATABASE = 'builder-mcp';
  const STORE = 'packs';
  let database;

  function open() {
    if (database) return database;
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open(DATABASE, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'id' });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error('无法打开本地资源包仓库。'));
    });
    return database;
  }

  async function transaction(mode, action) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const store = tx.objectStore(STORE);
      let result;
      const request = action(store);
      if (request) request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error ?? new Error('资源包仓库操作失败。'));
      tx.onabort = () => reject(tx.error ?? new Error('资源包仓库操作已取消。'));
    });
  }

  function all() {
    return transaction('readonly', store => store.getAll());
  }

  return {
    async list() {
      const records = await all();
      return records
        .sort((a, b) => a.order - b.order)
        .map(({ id, name, kind }) => ({ id, name, kind }));
    },
    async setOrder(ids) {
      const records = await all();
      const byId = new Map(records.map(record => [record.id, record]));
      await transaction('readwrite', store => {
        ids.forEach((id, order) => {
          const record = byId.get(id);
          if (record) store.put({ ...record, order });
        });
      });
    },
    async read(id) {
      const record = await transaction('readonly', store => store.get(id));
      if (!record) throw new Error('资源包不存在。');
      return new Uint8Array(await record.blob.arrayBuffer());
    },
    async remove(id) {
      await transaction('readwrite', store => store.delete(id));
    },
    async choose(kind) {
      if (kind !== 'archive') throw new Error('DSH 侧栏模式只支持导入 ZIP 或 JAR 文件，暂不支持文件夹。');
      return await new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.multiple = true;
        input.accept = '.zip,.jar';
        input.addEventListener('change', () => resolve([...input.files]));
        input.addEventListener('cancel', () => resolve([]));
        input.click();
      });
    },
    async import(file) {
      if (!(file instanceof File)) throw new Error('请选择 ZIP 或 JAR 文件。');
      const extension = file.name.split('.').at(-1)?.toLowerCase();
      if (extension !== 'zip' && extension !== 'jar') throw new Error('请选择 ZIP 或 JAR 文件。');
      const records = await all();
      const record = {
        id: `pack-${crypto.randomUUID()}`,
        name: file.name,
        kind: extension,
        order: records.reduce((maximum, item) => Math.max(maximum, item.order), -1) + 1,
        blob: file,
      };
      await transaction('readwrite', store => store.put(record));
      return { id: record.id, name: record.name, kind: record.kind };
    },
  };
})();
