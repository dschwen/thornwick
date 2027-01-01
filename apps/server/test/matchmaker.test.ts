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

/** Region shards (DESIGN.md §7.8): one world split across processes, hand-off at the border. */
describe('region shards (DESIGN.md §7.8)', () => {
  it('hands a travelling party to the shard that owns its new region, and shares world state', async () => {
    const store = new WorldStore(':memory:');
    const mm = new Matchmaker(store, createContent(), new TokenAuth('mm-secret'), {
      dev: true,
      defaultSeed: 1337,
      entry: ENTRY,
      execArgv: ['--import', 'tsx'],
      shards: [['oljaer', 'crypt', 'tavern_cellar'], ['aumen', 'aumen_deeps', 'aumen_temple']],
    });
    const mk = () => {
      const msgs: ServerMsg[] = [];
      return { msgs, link: { send: (m: ServerMsg) => msgs.push(m), close: () => {} } };
    };
    const a = mk();
    const b = mk();
    const la = (await mm.join('thornwick', 'c1', a.link))!;
    const lb = (await mm.join('thornwick', 'c2', b.link))!;
    la.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ann' });
    lb.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Bo' });
    const welcomes = (x: { msgs: ServerMsg[] }) => x.msgs.filter((m): m is Extract<ServerMsg, { t: 'welcome' }> => m.t === 'welcome');
    expect(await until(() => welcomes(a).length === 1 && welcomes(b).length === 1)).toBe(true);
    const ann = welcomes(a)[0]!.playerId;
    // Both start in Oljaer: the first shard, and only it, is running.
    expect(Object.keys(mm.processes)).toEqual(['thornwick#0']);
    expect(mm.shardOf('thornwick', ann)).toBe(0);
    // Ann travels to Aumen: her party is handed to the second shard, her connection follows.
    la.receive({ t: 'cmd', cmd: { t: 'dev', op: { op: 'teleport', region: 'aumen', x: 224, z: 230 } } as never });
    expect(await until(() => welcomes(a).length === 2)).toBe(true);
    expect(Object.keys(mm.processes).sort()).toEqual(['thornwick#0', 'thornwick#1']);
    expect(mm.processes['thornwick#0']).not.toBe(mm.processes['thornwick#1']);
    expect(mm.shardOf('thornwick', ann)).toBe(1);
    expect(welcomes(a)[1]!.playerId).toBe(ann); // same identity on the new shard
    // Her party arrives whole, in Aumen, in the new shard's full snapshot.
    const after = a.msgs.slice(a.msgs.indexOf(welcomes(a)[1]!));
    expect(await until(() => after.length < a.msgs.length && a.msgs.slice(a.msgs.indexOf(welcomes(a)[1]!)).some((m) => m.t === 'snap' && m.full && m.ents.filter((e) => e.owner === ann).length >= 4))).toBe(true);
    const full = a.msgs.slice(a.msgs.indexOf(welcomes(a)[1]!)).find((m): m is Extract<ServerMsg, { t: 'snap' }> => m.t === 'snap' && m.full)!;
    for (const e of full.ents.filter((x) => x.owner === ann)) expect(e.region).toBe('aumen');
    // A world flag set on Ann's shard reaches Bo's shard.
    la.receive({ t: 'cmd', cmd: { t: 'dev', op: { op: 'flag', name: 'shard_test', value: 7 } } as never });
    expect(await until(() => b.msgs.some((m) => m.t === 'journal' && m.flags.shard_test === 7))).toBe(true);
    // The lobby counts players across shards; one save holds both shards.
    expect(await until(() => mm.list().find((w) => w.id === 'thornwick')!.players === 2)).toBe(true);
    await mm.shutdown();
    const save = store.loadSave('thornwick') as { shards: unknown[]; directory: Record<string, number> };
    expect(save.shards).toHaveLength(2);
    expect(save.shards.every(Boolean)).toBe(true);
    expect(save.directory[ann]).toBe(1);
    // After a restart Ann's token brings her back to the shard that has her party.
    const mm2 = new Matchmaker(store, createContent(), new TokenAuth('mm-secret'), {
      dev: true,
      defaultSeed: 1337,
      entry: ENTRY,
      execArgv: ['--import', 'tsx'],
      shards: [['oljaer', 'crypt', 'tavern_cellar'], ['aumen', 'aumen_deeps', 'aumen_temple']],
    });
    const again = mk();
    const l2 = (await mm2.join('thornwick', 'c9', again.link))!;
    l2.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ann', token: welcomes(a)[1]!.token });
    expect(await until(() => again.msgs.some((m) => m.t === 'snap' && m.full && m.ents.some((e) => e.owner === ann && e.region === 'aumen')))).toBe(true);
    expect(Object.keys(mm2.processes)).toEqual(['thornwick#1']);
    await mm2.shutdown();
    // Run whole again: the shards' saves merge into one; Ann's party is still in Aumen,
    // Bo's in Oljaer, and the flag the shards shared is kept.
    const whole = new Matchmaker(store, createContent(), new TokenAuth('mm-secret'), { dev: true, defaultSeed: 1337, entry: ENTRY, execArgv: ['--import', 'tsx'], shards: null });
    const merged = store.loadSave('thornwick');
    const w = mk();
    const lw = (await whole.join('thornwick', 'c10', w.link))!;
    expect((store.loadSave('thornwick') as { shards?: unknown; v?: number }).shards).toBeUndefined();
    expect(merged).not.toEqual(store.loadSave('thornwick'));
    lw.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ann', token: welcomes(a)[1]!.token });
    expect(await until(() => w.msgs.some((m) => m.t === 'snap' && m.full && m.ents.filter((e) => e.owner === ann && e.region === 'aumen').length >= 4))).toBe(true);
    expect(await until(() => w.msgs.some((m) => m.t === 'journal' && m.flags.shard_test === 7))).toBe(true);
    const bo = welcomes(b)[0]!;
    const w2 = mk();
    const lb2 = (await whole.join('thornwick', 'c11', w2.link))!;
    lb2.receive({ t: 'hello', protocol: PROTOCOL_VERSION, name: 'Bo', token: bo.token });
    expect(await until(() => w2.msgs.some((m) => m.t === 'snap' && m.full && m.ents.filter((e) => e.owner === bo.playerId && e.region === 'oljaer').length >= 4))).toBe(true);
    // Exactly one copy of each party: nobody was duplicated by the merge.
    const snap = w2.msgs.find((m): m is Extract<ServerMsg, { t: 'snap' }> => m.t === 'snap' && m.full)!;
    expect(snap.ents.filter((e) => e.owner === bo.playerId && e.t === 'actor')).toHaveLength(4);
    await whole.shutdown();
  }, 90_000);
});
