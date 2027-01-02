import { GameHost, PROTOCOL_VERSION, type Command, type Entity, type HostOptions, type ServerMsg, type Simulation } from '@world/shared';
import { createContent } from '../src/index';

export const SEED = 1337;

export interface TestClient {
  conn: string;
  msgs: ServerMsg[];
  playerId: string;
  cmd(c: Command): void;
  last<T extends ServerMsg['t']>(t: T): Extract<ServerMsg, { t: T }> | undefined;
}

export function makeHost(extra: Partial<HostOptions> = {}): GameHost {
  const { db, scripts } = createContent();
  // Most tests play the written company of four (ROADMAP 5); leader starts opt in.
  return new GameHost({ seed: SEED, db, scripts, dev: true, start: 'company', ...extra });
}

export function join(host: GameHost, conn: string, name = 'Tester', locale?: string): TestClient {
  const msgs: ServerMsg[] = [];
  host.connect(conn, { send: (m) => msgs.push(m) });
  host.receive(conn, { t: 'hello', protocol: PROTOCOL_VERSION, name, ...(locale ? { locale } : {}) });
  const welcome = msgs.find((m) => m.t === 'welcome');
  if (!welcome || welcome.t !== 'welcome') throw new Error(`no welcome: ${JSON.stringify(msgs[0])}`);
  return {
    conn,
    msgs,
    playerId: welcome.playerId,
    cmd: (c) => host.receive(conn, { t: 'cmd', cmd: c }),
    last: (t) => [...msgs].reverse().find((m) => m.t === t) as never,
  };
}

export function run(host: GameHost, seconds: number): void {
  const n = Math.round(seconds * 20);
  for (let i = 0; i < n; i++) host.update();
}

/** Run until `pred` holds or `max` seconds elapse; returns whether it held. */
export function until(host: GameHost, pred: () => boolean, max = 60): boolean {
  for (let i = 0; i < max * 20; i++) {
    if (pred()) return true;
    host.update();
  }
  return pred();
}

export function authored(sim: Simulation, id: string): Entity {
  const e = sim.authoredIndex.get(id);
  if (e === undefined) throw new Error(`no authored entity ${id}`);
  return e;
}

export function dist(sim: Simulation, a: Entity, b: Entity): number {
  const pa = sim.posOf(a)!;
  const pb = sim.posOf(b)!;
  return Math.hypot(pa.x - pb.x, pa.z - pb.z);
}
