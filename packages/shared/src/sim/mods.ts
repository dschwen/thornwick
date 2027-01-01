import type { QuickJSContext, QuickJSHandle, QuickJSRuntime, QuickJSWASMModule } from 'quickjs-emscripten-core';
import type { ScriptArgs, ScriptContext, ScriptFn } from './script';

/**
 * Mod packs (DESIGN.md §12.3): user scripts that run inside a QuickJS-WASM sandbox with
 * the same narrow API as the built-in content scripts.
 *
 * A pack is plain JavaScript that calls `register(id, (ctx, args) => …)` at load time.
 * An id that matches a built-in handler replaces it (`ctx.base(args)` still reaches the
 * original); a new id can be reached through `ctx.after`.
 *
 * Inside the sandbox:
 * - There is no network, file system, clock or `Math.random` (so the host stays
 *   deterministic: `ctx.rng()` is the world's own stream).
 * - Memory is capped, and a deterministic instruction budget per call stops runaway
 *   loops.
 * - Everything crossing the boundary is JSON, entities being plain numbers as everywhere
 *   else in the sim.
 */
export interface ModPack {
  id: string;
  /** JavaScript source. */
  source: string;
}

export interface LoadedMods {
  /** The handlers the packs registered, ready to merge over the built-ins. */
  handlers: Record<string, ScriptFn>;
  /** Which pack registered which handler ids. */
  registered: Record<string, string[]>;
  /** Packs that failed to load, with the error. */
  failed: { id: string; error: string }[];
  dispose(): void;
}

export interface ModLimits {
  /** Heap per pack in bytes (default 16 MiB). */
  memoryBytes?: number;
  /** Interrupt checks a single call may use before it is stopped (default 1000: a runaway loop is stopped after ~50 ms). */
  budget?: number;
}

/** The ScriptContext methods a sandboxed script may call, with their names inside. */
const METHODS = [
  'hourIn', 'rng', 'flag', 'setFlag', 'playerFlag', 'setPlayerFlag', 'quest', 'setQuest', 'learn', 'message', 'say', 'party', 'has', 'take', 'give',
  'spawnItem', 'spawnCreature', 'destroy', 'position', 'itemDef', 'authored', 'setLocked', 'setOpen', 'heal', 'hurt', 'effect', 'fx', 'after',
] as const satisfies readonly (keyof ScriptContext)[];
const GETTERS = ['hour', 'minutes', 'time'] as const satisfies readonly (keyof ScriptContext)[];

const PRELUDE = `
'use strict';
(() => {
  const call = globalThis.__host;
  delete globalThis.__host;
  const handlers = Object.create(null);
  const rpc = (m, a) => { const s = call(m, JSON.stringify(a)); return s === '' ? undefined : JSON.parse(s); };
  const ctx = {};
  for (const m of ${JSON.stringify(METHODS)}) ctx[m] = (...a) => rpc(m, a);
  for (const g of ${JSON.stringify(GETTERS)}) Object.defineProperty(ctx, g, { get: () => rpc(g, []), enumerable: true });
  ctx.base = (args) => rpc('base', [args]);
  Object.freeze(ctx);
  globalThis.register = (id, fn) => {
    if (typeof id !== 'string' || !/^[a-z0-9_]+$/.test(id) || typeof fn !== 'function') throw new TypeError('register(id, fn): id is lower_snake_case, fn a function');
    handlers[id] = fn;
  };
  Math.random = () => { throw new Error('Math.random is not available in mods: use ctx.rng()'); };
  delete globalThis.Date;
  globalThis.__dispatch = (id, args) => {
    const h = handlers[id];
    return h(ctx, JSON.parse(args)) === false ? 'false' : 'true';
  };
  globalThis.__ids = () => JSON.stringify(Object.keys(handlers));
})();
`;

let quickjs: Promise<QuickJSWASMModule> | null = null;

/** The QuickJS module, loaded (and its WASM compiled) once, on first use only. */
export function loadQuickJS(): Promise<QuickJSWASMModule> {
  quickjs ??= (async () => {
    const [{ newQuickJSWASMModuleFromVariant }, variant] = await Promise.all([import('quickjs-emscripten-core'), import('@jitl/quickjs-wasmfile-release-sync')]);
    return newQuickJSWASMModuleFromVariant(variant.default);
  })();
  return quickjs;
}

/** What a sandboxed call is running against: the host context and the handler it replaced. */
interface Call {
  ctx: ScriptContext;
  base: ScriptFn | undefined;
}

/**
 * Load mod packs into sandboxes. `builtins` are the handlers the packs may replace (and
 * reach through `ctx.base`). Packs load in order; a later pack's handler wins.
 */
export async function loadMods(packs: ModPack[], builtins: Record<string, ScriptFn>, limits: ModLimits = {}): Promise<LoadedMods> {
  const out: LoadedMods = { handlers: {}, registered: {}, failed: [], dispose: () => undefined };
  if (!packs.length) return out;
  const qjs = await loadQuickJS();
  const sandboxes: { rt: QuickJSRuntime; vm: QuickJSContext }[] = [];
  for (const pack of packs) {
    const rt = qjs.newRuntime();
    rt.setMemoryLimit(limits.memoryBytes ?? 16 * 1024 * 1024);
    rt.setMaxStackSize(512 * 1024);
    let ticks = 0;
    const budget = limits.budget ?? 1000;
    rt.setInterruptHandler(() => ++ticks > budget);
    const vm = rt.newContext();
    let current: Call | null = null;
    const host = vm.newFunction('__host', (nameH: QuickJSHandle, argsH: QuickJSHandle) => {
      const name = vm.getString(nameH);
      const a = JSON.parse(vm.getString(argsH)) as unknown[];
      if (!current) throw new Error('mod API used outside a handler');
      let r: unknown;
      if (name === 'base') r = current.base ? current.base(current.ctx, (a[0] ?? {}) as ScriptArgs) !== false : false;
      else if ((GETTERS as readonly string[]).includes(name)) r = current.ctx[name as (typeof GETTERS)[number]];
      else if ((METHODS as readonly string[]).includes(name)) r = (current.ctx[name as (typeof METHODS)[number]] as (...x: unknown[]) => unknown)(...a);
      else throw new Error(`unknown mod API '${name}'`);
      return vm.newString(r === undefined ? '' : JSON.stringify(r));
    });
    vm.setProp(vm.global, '__host', host);
    host.dispose();
    const loaded = (() => {
      const pre = vm.evalCode(PRELUDE, 'prelude.js');
      if (pre.error) return vm.dump(pre.error) as unknown;
      pre.value.dispose();
      ticks = 0;
      const r = vm.evalCode(pack.source, `${pack.id}.js`);
      if (r.error) {
        const e = vm.dump(r.error) as unknown;
        r.error.dispose();
        return e;
      }
      r.value.dispose();
      return null;
    })();
    if (loaded !== null) {
      out.failed.push({ id: pack.id, error: describe(loaded) });
      vm.dispose();
      rt.dispose();
      continue;
    }
    sandboxes.push({ rt, vm });
    const idsH = vm.getProp(vm.global, '__ids');
    const idsR = vm.callFunction(idsH, vm.undefined);
    idsH.dispose();
    const ids = JSON.parse(vm.getString(vm.unwrapResult(idsR))) as string[];
    out.registered[pack.id] = ids;
    const dispatch = vm.getProp(vm.global, '__dispatch');
    for (const id of ids) {
      const base = out.handlers[id] ?? builtins[id];
      out.handlers[id] = (ctx, args) => {
        const prev = current;
        current = { ctx, base };
        ticks = 0;
        try {
          const idH = vm.newString(id);
          const argsH = vm.newString(JSON.stringify(args ?? {}));
          const r = vm.callFunction(dispatch, vm.undefined, idH, argsH);
          idH.dispose();
          argsH.dispose();
          if (r.error) {
            const e = vm.dump(r.error) as unknown;
            r.error.dispose();
            console.warn(`[mods] ${pack.id}:${id} failed: ${describe(e)}`);
            return base ? base(ctx, args) : false;
          }
          const s = vm.getString(r.value);
          r.value.dispose();
          return s !== 'false';
        } finally {
          current = prev;
        }
      };
    }
    const prevDispose = out.dispose;
    out.dispose = () => {
      prevDispose();
      dispatch.dispose();
      vm.dispose();
      rt.dispose();
    };
  }
  return out;
}

function describe(e: unknown): string {
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message);
  return String(e);
}
