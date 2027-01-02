import { GameHost, PROTOCOL_VERSION, TICK_RATE, type ClientLink, type LogEntry } from '@world/shared';
import { createContent } from '@world/content';
import type { FromWorker, ToWorker } from './net/transport';

/**
 * Single-player simulation thread: the same GameHost the server runs, with one
 * local link. Also plays back recorded sessions for the replay viewer.
 */
const post = (m: FromWorker): void => postMessage(m);
const link: ClientLink = { send: (msg) => post({ t: 'server', msg }) };
let host: GameHost | null = null;

/** The character file this game started with: part of its replay. */
let party: string | undefined;
/** How the game started (ROADMAP 5): part of its replay too. */
let start: 'leader' | 'company' = 'leader';

function startReplay(log: LogEntry[], ticks: number, seed: number, dev: boolean, speed: number, save?: string, partyFile?: string, how: 'leader' | 'company' = 'company'): void {
  const { db, scripts } = createContent();
  host = new GameHost({ seed, db, scripts, dev, start: how, save: save ? (JSON.parse(save) as Record<string, unknown>) : undefined, party: partyFile ? (JSON.parse(partyFile) as unknown) : undefined, auth: () => ({ playerId: 'local', token: 'local' }) });
  host.recording = false;
  const sink: ClientLink = { send: () => {} };
  let first: string | null = null;
  let i = 0;
  let tick = 0;
  let rate = speed;
  let acc = 0;
  let last = performance.now();
  const h = host;
  onmessage = (ev: MessageEvent<ToWorker>) => {
    if (ev.data.t === 'replaySpeed') rate = ev.data.speed;
  };
  const timer = setInterval(() => {
    const now = performance.now();
    acc = Math.min(acc + (now - last) * rate, 1000);
    last = now;
    while (acc >= 1000 / TICK_RATE) {
      acc -= 1000 / TICK_RATE;
      if (tick >= ticks) {
        clearInterval(timer);
        return;
      }
      while (i < log.length && log[i]!.tick === tick) {
        const e = log[i++]!;
        if (e.k === 'join') {
          first ??= e.conn;
          h.connect(e.conn, e.conn === first ? link : sink);
          h.receive(e.conn, { t: 'hello', protocol: PROTOCOL_VERSION, name: e.name, token: e.token, ...(e.build ? { build: e.build } : {}) });
        } else if (e.k === 'leave') h.disconnect(e.conn);
        else h.receive(first ?? '', { t: 'cmd', cmd: e.cmd });
      }
      h.update();
      tick++;
    }
  }, 1000 / TICK_RATE / 2);
}

onmessage = (ev: MessageEvent<ToWorker>) => {
  const d = ev.data;
  try {
    if (d.t === 'init') {
      // Replays from before ROADMAP 5 carry no start: they began with the company.
      if (d.mode === 'replay') return startReplay(d.log, d.ticks, d.seed, d.dev, d.speed, d.save, d.party, d.start ?? 'company');
      const { db, scripts } = createContent();
      host = new GameHost({
        seed: d.seed,
        db,
        scripts,
        dev: d.dev,
        save: d.save ? (JSON.parse(d.save) as Record<string, unknown>) : undefined,
        party: d.party ? (JSON.parse(d.party) as unknown) : undefined,
        start: d.start ?? 'leader',
        auth: () => ({ playerId: 'local', token: 'local' }),
      });
      party = d.party;
      start = d.start ?? 'leader';
      host.connect('local', link);
      host.start();
    } else if (d.t === 'client') host?.receive('local', d.msg);
    else if (d.t === 'getLog' && host) post({ t: 'log', log: host.log, ticks: host.netTick, party, start });
  } catch (err) {
    post({ t: 'error', message: (err as Error).message });
  }
};
