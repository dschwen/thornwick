import { describe, expect, it } from 'vitest';
import { createContent } from '@world/content';
import { GameHost, LEADER_COLORS, PROTOCOL_VERSION, serializeSave, type ServerMsg } from '@world/shared';
import { AccountService, Jwt, RateLimit } from '../src/accounts';
import { TokenAuth } from '../src/auth';
import { WorldStore } from '../src/store';
import { WorldManager } from '../src/worlds';

describe('token auth', () => {
  const auth = new TokenAuth('test-secret');
  it('issues verifiable, world-bound tokens', () => {
    const { playerId, token } = auth.issue('w1');
    expect(auth.verify('w1', token)).toBe(playerId);
    expect(auth.verify('w2', token)).toBeNull();
    expect(auth.verify('w1', token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBeNull();
    expect(auth.verify('w1', 'v1.u_000000000000.forged')).toBeNull();
  });
  it('gives a fresh identity for a forged token', () => {
    const r = auth.forWorld('w1')('v1.u_aaaaaaaaaaaa.nope');
    expect(r.playerId).not.toBe('u_aaaaaaaaaaaa');
  });
});

describe('accounts and session JWTs (DESIGN.md §7.7)', () => {
  it('registers, signs in and verifies; rejects wrong passwords, forged and expired tokens', () => {
    const store = new WorldStore(':memory:');
    const jwt = new Jwt('s3cret');
    const accounts = new AccountService(store, jwt);
    const { account, token } = accounts.register('Ann Vale', 'correct horse');
    expect(account.id).toMatch(/^a_[0-9a-f]{12}$/);
    expect(token.split('.')).toHaveLength(3);
    const claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString('utf8'));
    expect(claims).toMatchObject({ sub: account.id, name: 'Ann Vale', iss: 'thornwick' });
    expect(accounts.verify(token)).toEqual(account);
    // Names are unique, case-insensitive; weak passwords and odd names are refused.
    expect(() => accounts.register('ann vale', 'another one')).toThrow(/taken/);
    expect(() => accounts.register('Bo', 'long enough')).toThrow(/Names/);
    expect(() => accounts.register('Bob', 'short')).toThrow(/Passwords/);
    // Login.
    expect(accounts.login('ANN VALE', 'correct horse')?.account.id).toBe(account.id);
    expect(accounts.login('Ann Vale', 'wrong horse')).toBeNull();
    expect(accounts.login('Nobody', 'correct horse')).toBeNull();
    // Tampering and expiry.
    const [h, b] = token.split('.');
    const evil = Buffer.from(JSON.stringify({ ...claims, sub: 'a_000000000000' })).toString('base64url');
    expect(accounts.verify(`${h}.${evil}.${token.split('.')[2]}`)).toBeNull();
    expect(new Jwt('other').verify(token)).toBeNull();
    expect(jwt.verify(token, Date.now() + 31 * 24 * 3600 * 1000)).toBeNull();
    const none = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    expect(jwt.verify(`${none}.${b}.`)).toBeNull();
    // Accounts survive a restart of the store (they live in its meta table).
    expect(new AccountService(store, new Jwt('s3cret')).login('Ann Vale', 'correct horse')).not.toBeNull();
  });

  it('makes the account the same player in every world, so the party follows it', () => {
    const store = new WorldStore(':memory:');
    const accounts = new AccountService(store, new Jwt('s'));
    const auth = new TokenAuth('s', accounts);
    const { account, token } = accounts.register('Tess', 'a long password');
    expect(auth.forWorld('w1')(token)).toEqual({ playerId: account.id, token });
    expect(auth.forWorld('w2')(token).playerId).toBe(account.id);
    // Anonymous tokens still work; a forged JWT falls back to a fresh anonymous player.
    const anon = auth.issue('w1');
    expect(auth.forWorld('w1')(anon.token).playerId).toBe(anon.playerId);
    expect(auth.forWorld('w1')(token.slice(0, -2) + 'xx').playerId).toMatch(/^u_/);

    const content = createContent();
    const mgr = new WorldManager(store, content, auth, { dev: false, defaultSeed: 1337 });
    const host = mgr.host('thornwick')!;
    host.stop();
    const msgs: ServerMsg[] = [];
    host.connect('c1', { send: (m) => msgs.push(m) });
    host.receive('c1', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Tess', token });
    const welcome = msgs.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
    expect(welcome.playerId).toBe(account.id);
    host.sim.world.get(host.sim.partyOf(account.id)[0]!, 'actor')!.name = 'Tessaly';
    host.disconnect('c1');
    // Another device, same account: the same party.
    const msgs2: ServerMsg[] = [];
    host.connect('c2', { send: (m) => msgs2.push(m) });
    host.receive('c2', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Tess', token: accounts.login('Tess', 'a long password')!.token });
    expect((msgs2.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>).playerId).toBe(account.id);
    expect(host.sim.world.get(host.sim.partyOf(account.id)[0]!, 'actor')!.name).toBe('Tessaly');
  });

  it('rate-limits sign-in attempts per address', () => {
    const rl = new RateLimit(3, 1000);
    expect([1, 2, 3, 4].map(() => rl.allow('1.2.3.4', 0))).toEqual([true, true, true, false]);
    expect(rl.allow('5.6.7.8', 0)).toBe(true);
    expect(rl.allow('1.2.3.4', 1500)).toBe(true);
  });
});

describe('worlds and persistence', () => {
  it('creates worlds, persists saves and restores parties by token', () => {
    const store = new WorldStore(':memory:');
    const auth = new TokenAuth('s');
    const content = createContent();
    const mgr = new WorldManager(store, content, auth, { dev: false, defaultSeed: 1337 });
    expect(mgr.list().map((w) => w.id)).toEqual(['thornwick']);
    const w = mgr.create('My Keep!', 42);
    expect(w.id).toMatch(/^my-keep-[0-9a-f]{4}$/);
    const host = mgr.host(w.id)!;
    host.stop();
    const msgs: ServerMsg[] = [];
    host.connect('c1', { send: (m) => msgs.push(m) });
    // A new player starts with the leader they built and nobody else (ROADMAP 5).
    const build = { name: 'Ann', cls: 'ranger', color: LEADER_COLORS[1], attrs: { might: 10, finesse: 16, vigor: 12, intellect: 10, spirit: 12, presence: 10 } };
    host.receive('c1', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ann', build });
    const welcome = msgs.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
    expect(welcome.token).toMatch(/^v1\./);
    expect(host.sim.partyOf(welcome.playerId)).toHaveLength(1);
    const leader = host.sim.partyOf(welcome.playerId)[0]!;
    expect(host.sim.world.get(leader, 'stats')!.cls).toBe('ranger');
    expect(host.sim.world.get(leader, 'stats')!.attrs.finesse).toBe(16);
    host.sim.world.get(leader, 'actor')!.name = 'Annika';
    host.sim.markDirty(leader);
    host.sim.touched.add(leader);
    host.disconnect('c1'); // last player out → autosave
    expect(store.loadSave(w.id)).not.toBeNull();
    mgr.shutdown();

    // A new manager on the same store reloads the world from SQLite.
    const mgr2 = new WorldManager(store, content, auth, { dev: false, defaultSeed: 1337 });
    const host2 = mgr2.host(w.id)!;
    host2.stop();
    const msgs2: ServerMsg[] = [];
    host2.connect('c2', { send: (m) => msgs2.push(m) });
    host2.receive('c2', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Ann', token: welcome.token });
    const w2 = msgs2.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
    expect(w2.playerId).toBe(welcome.playerId);
    const party = host2.sim.partyOf(w2.playerId);
    expect(party.length).toBe(1);
    expect(host2.sim.world.get(party[0]!, 'actor')!.name).toBe('Annika');
    mgr2.shutdown();
  });

  it('opens a single-player save to co-op: same party, same token owner, friends beside it', () => {
    const store = new WorldStore(':memory:');
    const auth = new TokenAuth('s');
    const content = createContent();
    const mgr = new WorldManager(store, content, auth, { dev: false, defaultSeed: 1337 });
    // A single-player game, as the browser worker runs it (player id 'local').
    const solo = new GameHost({ seed: 99, db: content.db, scripts: content.scripts, auth: () => ({ playerId: 'local', token: 'local' }) });
    solo.stop();
    solo.connect('w', { send: () => {} });
    solo.receive('w', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Solo' });
    const leader = solo.sim.partyOf('local')[0]!;
    solo.sim.world.get(leader, 'actor')!.name = 'Soloist';
    solo.sim.markDirty(leader);
    solo.sim.touched.add(leader);
    solo.sim.setFlag('crystal_oljaer_seen', true);
    const save = JSON.parse(JSON.stringify(serializeSave(solo.sim))) as Record<string, unknown>;

    expect(() => mgr.importSave('Bad', { seed: 1 })).toThrow();
    const w = mgr.importSave("Solo's world", save);
    expect(w.token).toMatch(/^v1\./);
    const host = mgr.host(w.id)!;
    host.stop();
    expect(host.sim.seed).toBe(99);
    expect(host.sim.flags.crystal_oljaer_seen).toBe(true);
    const msgs: ServerMsg[] = [];
    host.connect('c1', { send: (m) => msgs.push(m) });
    host.receive('c1', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Solo', token: w.token });
    const welcome = msgs.find((m) => m.t === 'welcome') as Extract<ServerMsg, { t: 'welcome' }>;
    expect(welcome.playerId).toMatch(/^u_[0-9a-f]{12}$/);
    expect(host.sim.partyOf(welcome.playerId)).toHaveLength(1);
    expect(host.sim.partyOf(welcome.playerId).map((e) => host.sim.world.get(e, 'actor')!.name)).toContain('Soloist');
    // A friend joins with a party of their own.
    host.connect('c2', { send: () => {} });
    host.receive('c2', { t: 'hello', protocol: PROTOCOL_VERSION, name: 'Friend' });
    expect(host.playerCount).toBe(2);
    // Six at most; the seventh is turned away.
    const errors: ServerMsg[] = [];
    for (let i = 3; i <= 7; i++) {
      host.connect(`c${i}`, { send: (m) => m.t === 'error' && errors.push(m) });
      host.receive(`c${i}`, { t: 'hello', protocol: PROTOCOL_VERSION, name: `P${i}` });
    }
    expect(host.playerCount).toBe(6);
    expect(errors).toHaveLength(1);
    mgr.shutdown();
  });
});

// Runs against a real Postgres when PG_TEST_URL is set (CI and
// `docker compose --profile postgres` set it up; DESIGN.md §17).
describe.skipIf(!process.env.PG_TEST_URL)('Postgres world store', () => {
  it('persists worlds, saves and meta across reopen, behind a synchronous interface', async () => {
    const { PgStore } = await import('../src/pgstore');
    const url = process.env.PG_TEST_URL!;
    const a = await PgStore.open(url);
    for (const w of a.list()) a.delete(w.id);
    a.setMeta('auth_secret', 'pg-secret');
    a.create('w-pg', 'Postgres Keep', 99);
    expect(a.get('w-pg')!.name).toBe('Postgres Keep');
    a.writeSave('w-pg', { minutes: 777, flags: { x: 1 } } as { minutes: number });
    expect(a.loadSave('w-pg')).toEqual({ minutes: 777, flags: { x: 1 } });
    // A whole world manager on top of it, as the server runs it.
    const mgr = new WorldManager(a, createContent(), new TokenAuth('pg-secret'), { dev: false, defaultSeed: 1337 });
    const made = mgr.create('Second', 7);
    mgr.host(made.id)!.stop();
    mgr.shutdown();
    await a.close();
    expect(a.lastError).toBeNull();

    const b = await PgStore.open(url);
    expect(b.meta('auth_secret')).toBe('pg-secret');
    expect(b.get('w-pg')!.minutes).toBe(777);
    expect(b.loadSave('w-pg')).toEqual({ minutes: 777, flags: { x: 1 } });
    expect(b.list().map((w) => w.name)).toContain('Second');
    for (const w of b.list()) b.delete(w.id);
    await b.close();
  });
});
