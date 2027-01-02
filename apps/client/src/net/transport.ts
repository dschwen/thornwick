import { decode, encode, type ClientMsg, type LogEntry, type ServerMsg } from '@world/shared';

export interface Transport {
  readonly kind: 'local' | 'remote' | 'replay';
  send(msg: ClientMsg): void;
  onMessage(cb: (msg: ServerMsg) => void): void;
  onClose(cb: (reason: string) => void): void;
  close(): void;
  /** Local only: fetch the command log of this session for the replay viewer. */
  requestLog?(): Promise<{ log: LogEntry[]; ticks: number; party?: string; start?: 'leader' | 'company' }>;
  /** Replay only: playback speed multiplier. */
  setSpeed?(speed: number): void;
}

export type WorkerInit =
  | { t: 'init'; mode: 'new' | 'load'; save?: string; dev: boolean; seed: number; party?: string; start?: 'leader' | 'company' }
  | { t: 'init'; mode: 'replay'; log: LogEntry[]; ticks: number; dev: boolean; seed: number; speed: number; save?: string; party?: string; start?: 'leader' | 'company' };

export type ToWorker = WorkerInit | { t: 'client'; msg: ClientMsg } | { t: 'getLog' } | { t: 'replaySpeed'; speed: number };
export type FromWorker = { t: 'server'; msg: ServerMsg } | { t: 'log'; log: LogEntry[]; ticks: number; party?: string; start?: 'leader' | 'company' } | { t: 'error'; message: string };

/** Single-player: the authoritative host runs in a Web Worker (DESIGN.md §6.1). */
export function workerTransport(init: WorkerInit): Transport {
  const worker = new Worker(new URL('../sim.worker.ts', import.meta.url), { type: 'module' });
  let handler: (m: ServerMsg) => void = () => {};
  let closeHandler: (r: string) => void = () => {};
  let logWaiter: ((v: { log: LogEntry[]; ticks: number; party?: string; start?: 'leader' | 'company' }) => void) | null = null;
  worker.onmessage = (ev: MessageEvent<FromWorker>) => {
    const d = ev.data;
    if (d.t === 'server') handler(d.msg);
    else if (d.t === 'log') logWaiter?.({ log: d.log, ticks: d.ticks, ...(d.party ? { party: d.party } : {}), ...(d.start ? { start: d.start } : {}) });
    else if (d.t === 'error') closeHandler(d.message);
  };
  worker.onerror = (e) => closeHandler(e.message || 'Simulation worker crashed');
  worker.postMessage(init satisfies ToWorker);
  return {
    kind: init.mode === 'replay' ? 'replay' : 'local',
    send: (msg) => worker.postMessage({ t: 'client', msg } satisfies ToWorker),
    onMessage: (cb) => (handler = cb),
    onClose: (cb) => (closeHandler = cb),
    close: () => worker.terminate(),
    setSpeed: (speed) => worker.postMessage({ t: 'replaySpeed', speed } satisfies ToWorker),
    requestLog: () =>
      new Promise((ok) => {
        logWaiter = ok;
        worker.postMessage({ t: 'getLog' } satisfies ToWorker);
      }),
  };
}

/** Co-op: binary WebSocket to the Node server (DESIGN.md §7). */
export function socketTransport(world: string): Promise<Transport> {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws?world=${encodeURIComponent(world)}`);
  ws.binaryType = 'arraybuffer';
  let handler: (m: ServerMsg) => void = () => {};
  let closeHandler: (r: string) => void = () => {};
  ws.onmessage = (ev) => {
    const msg = (typeof ev.data === 'string' ? JSON.parse(ev.data) : decode(new Uint8Array(ev.data as ArrayBuffer))) as ServerMsg;
    handler(msg);
  };
  ws.onclose = (ev) => closeHandler(ev.reason || `Connection closed (${ev.code})`);
  return new Promise((ok, fail) => {
    ws.onopen = () =>
      ok({
        kind: 'remote',
        // hello goes as JSON (it negotiates binary); everything after as msgpack.
        send: (msg) => {
          if (ws.readyState !== ws.OPEN) return;
          if (msg.t === 'hello') ws.send(JSON.stringify(msg));
          else ws.send(encode(msg));
        },
        onMessage: (cb) => (handler = cb),
        onClose: (cb) => (closeHandler = cb),
        close: () => ws.close(),
      });
    ws.onerror = () => fail(new Error('Could not reach the game server'));
  });
}
