import { GameHost } from '@world/shared';
import { loadServerContent } from './content';
import type { FromWorld, ToWorld } from './ipc';

/**
 * One world instance in its own Node process (DESIGN.md §7.1, §7.8). Forked by the
 * matchmaker (`matchmaker.ts`); talks to it only over IPC. A crash here takes down one
 * world, not the server.
 */
const send = (m: FromWorld, done?: () => void): void => {
  process.send?.(m, undefined, {}, () => done?.());
};
const content = await loadServerContent(false);
let host: GameHost | null = null;
const pending = new Map<string, { playerId: string; token: string }>();
let lastInfo = '';
/** The connection whose message is being handled (its hello carries `pending` auth). */
let current = '';

function info(): void {
  if (!host) return;
  const m: FromWorld = { t: 'info', players: host.playerCount, names: host.playerNames, minutes: Math.round(host.sim.minutes) };
  const k = JSON.stringify(m);
  if (k !== lastInfo) send(m);
  lastInfo = k;
}

process.on('message', (m: ToWorld) => {
  switch (m.t) {
    case 'init':
      host = new GameHost({
        seed: m.seed,
        db: content.db,
        scripts: content.scripts,
        dev: m.dev,
        world: m.world,
        save: m.save ?? undefined,
        persistent: true,
        // The matchmaker verified the token; the identity comes with the hello.
        auth: () => pending.get(current) ?? null,
        autosave: (data) => send({ t: 'autosave', data: data as never }),
        autosaveMinutes: 5,
        // Region shards (DESIGN.md §7.8): only when the matchmaker splits this world.
        ...(m.regions ? { regions: m.regions, onHandoff: (h) => send({ t: 'handoff', h }), onGlobal: (g) => send({ t: 'global', g }) } : {}),
      });
      host.recording = false;
      host.start();
      setInterval(info, 1000).unref();
      send({ t: 'ready', pid: process.pid });
      return;
    case 'connect':
      host?.connect(m.conn, { send: (msg) => send({ t: 'send', conn: m.conn, msg }), close: (reason) => send({ t: 'close', conn: m.conn, reason }) });
      return;
    case 'msg':
      if (!host) return;
      if (m.auth) pending.set(m.conn, m.auth);
      current = m.conn;
      host.receive(m.conn, m.msg);
      pending.delete(m.conn);
      if (m.msg.t === 'hello') info();
      return;
    case 'handoff':
      host?.acceptHandoff(m.h);
      return;
    case 'global':
      host?.applyGlobal(m.g);
      return;
    case 'globalFull':
      if (host) send({ t: 'global', g: host.globalState(), full: true });
      return;
    case 'disconnect':
      host?.disconnect(m.conn);
      info();
      return;
    case 'hashes':
      if (host) send({ t: 'hashes', req: m.req, seed: host.sim.seed, hashes: Object.fromEntries([...host.sim.regions].map(([r, w]) => [r, w.hash])) });
      return;
    case 'stop':
      if (host) {
        host.stop();
        host.saveNow();
      }
      // Exit only once the final autosave and the reply have reached the matchmaker.
      send({ t: 'stopped' }, () => process.exit(0));
      return;
  }
});
// Signals go to the matchmaker, which stops its worlds in order (each saves first).
process.on('SIGINT', () => {});
process.on('SIGTERM', () => {});
// The matchmaker is gone (restart, crash): a world never outlives it.
process.on('disconnect', () => {
  if (host) {
    host.stop();
  }
  process.exit(0);
});
