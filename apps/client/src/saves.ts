/**
 * Single-player saves in IndexedDB (DESIGN.md §15.1). Each save is the sim's JSON
 * diff-save, gzip-compressed with CompressionStream, plus a small metadata record
 * so the load menu can list saves without decompressing them.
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
  const db = await open();
  const tx = db.transaction(['meta', 'data'], 'readwrite');
  tx.objectStore('meta').put(full);
  tx.objectStore('data').put(blob, full.id);
  await done(tx);
  return full;
}

export async function readSave(id: string): Promise<string | null> {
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
}
