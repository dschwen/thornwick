import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import type { Store } from './store';

/**
 * Accounts and signed session tokens (DESIGN.md §7.7). Anonymous play stays (world-bound
 * HMAC tokens, `auth.ts`); an account adds a JWT that names the same player in every
 * world, so a party follows its owner to another browser or device.
 *
 * Accounts live in the store's key-value table (`account:<name>`), so the SQLite and the
 * Postgres store both hold them without a schema change.
 */

export interface Account {
  id: string;
  name: string;
  created: number;
}

interface AccountRow extends Account {
  salt: string;
  hash: string;
}

export interface JwtClaims {
  sub: string;
  name: string;
  iat: number;
  exp: number;
  iss: string;
}

const ISSUER = 'thornwick';
/** Session tokens last 30 days. */
export const SESSION_TTL_S = 30 * 24 * 3600;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 _-]{1,22}[A-Za-z0-9]$/;
const MIN_PASSWORD = 8;

const b64 = (s: string | Buffer): string => Buffer.from(s).toString('base64url');

/** Minimal HS256 JWT (RFC 7519): header and claims in base64url, signed with the server secret. */
export class Jwt {
  constructor(private readonly secret: string) {}

  private mac(data: string): string {
    return createHmac('sha256', this.secret).update(data).digest('base64url');
  }

  sign(claims: Omit<JwtClaims, 'iat' | 'exp' | 'iss'>, ttlS = SESSION_TTL_S, now = Date.now()): string {
    const iat = Math.floor(now / 1000);
    const head = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const body = b64(JSON.stringify({ ...claims, iat, exp: iat + ttlS, iss: ISSUER }));
    return `${head}.${body}.${this.mac(`${head}.${body}`)}`;
  }

  /** Claims of a valid, unexpired token this server signed; otherwise null. */
  verify(token: string, now = Date.now()): JwtClaims | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [head, body, sig] = parts as [string, string, string];
    const expected = Buffer.from(this.mac(`${head}.${body}`));
    const got = Buffer.from(sig);
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) return null;
    try {
      const h = JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as { alg?: string };
      if (h.alg !== 'HS256') return null;
      const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Partial<JwtClaims>;
      if (c.iss !== ISSUER || typeof c.sub !== 'string' || typeof c.exp !== 'number' || typeof c.name !== 'string') return null;
      if (c.exp * 1000 <= now) return null;
      return c as JwtClaims;
    } catch {
      return null;
    }
  }
}

export class AccountError extends Error {}

export class AccountService {
  constructor(
    private readonly store: Store,
    readonly jwt: Jwt,
  ) {}

  private key(name: string): string {
    return `account:${name.trim().toLowerCase()}`;
  }

  private row(name: string): AccountRow | null {
    const v = this.store.meta(this.key(name));
    return v ? (JSON.parse(v) as AccountRow) : null;
  }

  private hash(password: string, salt: string): string {
    return scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 }).toString('base64url');
  }

  private session(a: Account): { account: Account; token: string } {
    return { account: { id: a.id, name: a.name, created: a.created }, token: this.jwt.sign({ sub: a.id, name: a.name }) };
  }

  register(name: string, password: string): { account: Account; token: string } {
    name = String(name ?? '').trim();
    if (!NAME_RE.test(name)) throw new AccountError('Names are 3–24 letters, digits, spaces, _ or -');
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw new AccountError(`Passwords need at least ${MIN_PASSWORD} characters`);
    if (password.length > 200) throw new AccountError('Password too long');
    if (this.row(name)) throw new AccountError('That name is taken');
    const salt = randomBytes(16).toString('base64url');
    const row: AccountRow = { id: `a_${randomBytes(6).toString('hex')}`, name, created: Date.now(), salt, hash: this.hash(password, salt) };
    this.store.setMeta(this.key(name), JSON.stringify(row));
    return this.session(row);
  }

  /** A fresh session token for the right password; null otherwise (same answer for unknown names). */
  login(name: string, password: string): { account: Account; token: string } | null {
    const row = typeof name === 'string' ? this.row(name) : null;
    if (typeof password !== 'string' || password.length > 200) return null;
    // Hash even for unknown names, so timing does not reveal which names exist.
    const got = Buffer.from(this.hash(password, row?.salt ?? 'no-such-account'));
    const want = Buffer.from(row?.hash ?? this.hash('\0', 'no-such-account'));
    if (!row || got.length !== want.length || !timingSafeEqual(got, want)) return null;
    return this.session(row);
  }

  /** The account a session token belongs to. */
  verify(token: string): Account | null {
    const c = this.jwt.verify(token);
    if (!c) return null;
    const row = this.row(c.name);
    return row && row.id === c.sub ? { id: row.id, name: row.name, created: row.created } : null;
  }
}

/** Login attempts per client address: at most `max` in `windowMs`. */
export class RateLimit {
  private readonly hits = new Map<string, number[]>();
  constructor(
    private readonly max = 10,
    private readonly windowMs = 60_000,
  ) {}

  allow(key: string, now = Date.now()): boolean {
    const list = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (list.length >= this.max) {
      this.hits.set(key, list);
      return false;
    }
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 10_000) this.hits.clear();
    return true;
  }
}
