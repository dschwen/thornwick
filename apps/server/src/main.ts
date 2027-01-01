/**
 * One entry, two roles (DESIGN.md §7.8): the matchmaker and HTTP/WebSocket server, or,
 * when forked with THORNWICK_WORLD_PROCESS set, one world instance. A single entry keeps
 * the esbuild bundle one file in production.
 */
if (process.env.THORNWICK_WORLD_PROCESS) await import('./worldProcess');
else await import('./server');
export {};
