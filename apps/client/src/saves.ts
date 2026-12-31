/**
 * Single-player saves (DESIGN.md §17). Each save is the sim's JSON diff-save,
 * gzip-compressed with CompressionStream. The compressed data lives in the Origin
 * Private File System (`saves/<id>.json.gz`) where the browser offers it, else in
 * IndexedDB; a small metadata record in IndexedDB lets the load menu list saves
 * without opening them. Saves written before OPFS stay readable from IndexedDB.
 */
export interface SaveMeta {
  id: string;
  name: string;
  created: number;
  minutes: number;
  party: string[];
  bytes: number;
  auto?: boolean;
}

const DB = 'thornwick-saves';

function open(): Promise<IDBDatabase> {
  return new Promise((ok, fail) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('meta', { keyPath: 'id' });
      req.result.createObjectStore('data');
    };
    req.onsuccess = () => ok(req.result);
    req.onerror = () => fail(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((ok, fail) => {
    tx.oncomplete = () => ok();
    tx.onerror = () => fail(tx.error);
  });
}

async function gzip(text: string): Promise<Blob> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}

async function gunzip(blob: Blob): Promise<string> {
  return new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

/** The OPFS folder for saves, or null where OPFS (with writable files) is missing. */
async function opfs(): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage?.getDirectory?.();
    if (!root) return null;
    const dir = await root.getDirectoryHandle('saves', { create: true });
    return 'createWritable' in FileSystemFileHandle.prototype ? dir : null;
  } catch {
    return null;
  }
}

const fileOf = (id: string): string => `${id.replace(/[^a-zA-Z0-9_-]/g, '_')}.json.gz`;

/** Where new saves go: 'opfs' or 'indexeddb' (shown in the load menu's tooltip, used by tests). */
export async function saveBackend(): Promise<'opfs' | 'indexeddb'> {
  return (await opfs()) ? 'opfs' : 'indexeddb';
}

export async function listSaves(): Promise<SaveMeta[]> {
  const db = await open();
  const tx = db.transaction('meta', 'readonly');
  const req = tx.objectStore('meta').getAll();
  await done(tx);
  return (req.result as SaveMeta[]).sort((a, b) => b.created - a.created);
}

export async function writeSave(meta: Omit<SaveMeta, 'bytes' | 'created'> & { created?: number }, data: string): Promise<SaveMeta> {
  const blob = await gzip(data);
  const full: SaveMeta = { ...meta, created: meta.created ?? Date.now(), bytes: blob.size };
  const dir = await opfs();
  let inFile = false;
  if (dir) {
    try {
      const w = await (await dir.getFileHandle(fileOf(full.id), { create: true })).createWritable();
      await w.write(blob);
      await w.close();
      inFile = true;
    } catch {
      inFile = false;
    }
  }
  const db = await open();
  const tx = db.transaction(['meta', 'data'], 'readwrite');
  tx.objectStore('meta').put(full);
  if (inFile) tx.objectStore('data').delete(full.id);
  else tx.objectStore('data').put(blob, full.id);
  await done(tx);
  return full;
}

export async function readSave(id: string): Promise<string | null> {
  const dir = await opfs();
  if (dir) {
    try {
      return await gunzip(await (await dir.getFileHandle(fileOf(id))).getFile());
    } catch {
      // Not in OPFS: an older save, or written where OPFS was unavailable.
    }
  }
  const db = await open();
  const tx = db.transaction('data', 'readonly');
  const req = tx.objectStore('data').get(id);
  await done(tx);
  return req.result ? gunzip(req.result as Blob) : null;
}

export async function deleteSave(id: string): Promise<void> {
  const db = await open();
  const tx = db.transaction(['meta', 'data'], 'readwrite');
  tx.objectStore('meta').delete(id);
  tx.objectStore('data').delete(id);
  await done(tx);
  await (await opfs())?.removeEntry(fileOf(id)).catch(() => undefined);
}
