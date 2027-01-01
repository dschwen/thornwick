import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createContent } from '@world/content';
import { PROTOCOL_VERSION, type ServerMsg } from '@world/shared';
import { TokenAuth } from '../src/auth';
import { Matchmaker } from '../src/matchmaker';
import { WorldStore } from '../src/store';

const ENTRY = join(__dirname, '..', 'src', 'main.ts');
const until = async (pred: () => boolean, ms = 20_000): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
};

/** One Node process per world instance, a matchmaker mapping worldId → process (DESIGN.md §7.8, §7.1). */
describe('matchmaker (DESIGN.md §7.8)', () => {
  it('runs every world in its own process, routes players by world, and saves on shutdown', async () => {
    const store = new WorldStore(':memory:');
    const mm = new Matchmaker(store, createContent(), new TokenAuth('mm-secret'), { dev: false, defaultSeed: 1337, entry: ENTRY, execArgv: ['--import', 'tsx'] });
    const second = mm.create('Second', 7);
    const inbox = (): { msgs: ServerMsg[]; link: { send: (m: ServerMsg) => void; close: (r: string) => void }; closed: string[] } => {
      const msgs: ServerMsg[] = [];
      const closed: string[] = [];
      return { msgs, closed, link: { send: (m) => msgs.push(m), close: (r) => closed.push(r) } };
    };
    const a = inbox();
    const b = inbox();
    const la = (await mm.join('thornwick', 'c1', a.link))!;
    const lb = (await mm.join(second.id, 'c2', b.link))!;
    expect(await mm.join('no-such-world', 'c3', inbox().link)).toBeNull();
    la.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ann' });
    lb.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Bo' });
    expect(await until(() => a.msgs.some((m) => m.t === 'welcome') && b.msgs.some((m) => m.t === 'welcome'))).toBe(true);
    // Two worlds, two processes, neither of them this one.
    const pids = mm.processes;
    expect(pids.thornwick).toBeGreaterThan(0);
    expect(pids[second.id]).toBeGreaterThan(0);
    expect(pids.thornwick).not.toBe(pids[second.id]);
    expect(pids.thornwick).not.toBe(process.pid);
    // Each world only hears its own players; the lobby sees them.
    const wa = a.msgs.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
    const wb = b.msgs.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
    expect(wa.playerId).not.toBe(wb.playerId);
    expect(await until(() => mm.list().find((w) => w.id === 'thornwick')!.players === 1)).toBe(true);
    expect(await until(() => mm.list().find((w) => w.id === second.id)!.playerNames.join() === 'Bo')).toBe(true);
    // The matchmaker settled the identity: the token it issued is valid for that world.
    expect(new TokenAuth('mm-secret').verify('thornwick', wa.token)).toBe(wa.playerId);
    // Snapshots flow from the world process to the client.
    expect(await until(() => a.msgs.some((m) => m.t === 'snap'))).toBe(true);
    // Shutdown: every world saves before its process exits.
    expect(store.loadSave(second.id)).toBeNull();
    await mm.shutdown();
    expect(store.loadSave(second.id)).not.toBeNull();
    expect(store.loadSave('thornwick')).not.toBeNull();
    expect(mm.processes).toEqual({});
  }, 60_000);

  it('a world that crashes drops only its own players', async () => {
    const store = new WorldStore(':memory:');
    const mm = new Matchmaker(store, createContent(), new TokenAuth('mm-secret'), { dev: false, defaultSeed: 1337, entry: ENTRY, execArgv: ['--import', 'tsx'] });
    const other = mm.create('Other', 9);
    const a: ServerMsg[] = [];
    const b: ServerMsg[] = [];
    const la = (await mm.join('thornwick', 'c1', { send: (m) => a.push(m), close: () => {} }))!;
    const lb = (await mm.join(other.id, 'c2', { send: (m) => b.push(m), close: () => {} }))!;
    la.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ann' });
    lb.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Bo' });
    expect(await until(() => a.some((m) => m.t === 'welcome') && b.some((m) => m.t === 'welcome'))).toBe(true);
    process.kill(mm.processes.thornwick!, 'SIGKILL');
    expect(await until(() => a.some((m) => m.t === 'error'))).toBe(true);
    const n = b.length;
    expect(await until(() => b.length > n + 5)).toBe(true); // the other world ticks on
    expect(b.some((m) => m.t === 'error')).toBe(false);
    await mm.shutdown();
  }, 60_000);
});
