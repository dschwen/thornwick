import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { AccountService } from './accounts';

/**
 * Stateless player identity (DESIGN.md §15.1). A token is `v1.<playerId>.<sig>` where
 * sig = HMAC-SHA256(secret, world:playerId). The client keeps it in localStorage and
 * presents it on reconnect to get its stored party back. That is anonymous play.
 *
 * With an account (DESIGN.md §7.7, `accounts.ts`) the client presents its session JWT
 * instead: the player id is then the account id, the same in every world.
 */
export class TokenAuth {
  constructor(
    private readonly secret: string,
    private readonly accounts?: AccountService,
  ) {}

  private sign(world: string, playerId: string): string {
    return createHmac('sha256', this.secret).update(`${world}:${playerId}`).digest('base64url').slice(0, 22);
  }

  issue(world: string, playerId = `u_${randomBytes(6).toString('hex')}`): { playerId: string; token: string } {
    return { playerId, token: `v1.${playerId}.${this.sign(world, playerId)}` };
  }

  verify(world: string, token: string): string | null {
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'v1' || !/^u_[0-9a-f]{12}$/.test(parts[1]!)) return null;
    const expected = Buffer.from(this.sign(world, parts[1]!));
    const got = Buffer.from(parts[2]!);
    return expected.length === got.length && timingSafeEqual(expected, got) ? parts[1]! : null;
  }

  /** HostOptions.auth: valid token → same identity; missing or forged → a fresh one. */
  forWorld(world: string): (token: string | undefined) => { playerId: string; token: string } {
    return (token) => {
      if (token && this.accounts && token.split('.').length === 3 && !token.startsWith('v1.')) {
        const account = this.accounts.verify(token);
        if (account) return { playerId: account.id, token };
      }
      const id = token ? this.verify(world, token) : null;
      return id ? { playerId: id, token: token! } : this.issue(world);
    };
  }
}
