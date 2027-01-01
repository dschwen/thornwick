import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Copy three's Basis Universal transcoder (for KTX2 textures) into public/basis. */
function basisTranscoder(): Plugin {
  return {
    name: 'basis-transcoder',
    buildStart() {
      // `three` resolves to <pkg>/build/three.cjs; the transcoder lives in examples/.
      const three = join(dirname(createRequire(import.meta.url).resolve('three')), '..');
      const src = join(three, 'examples/jsm/libs/basis');
      const dst = join(import.meta.dirname, 'public/basis');
      if (!existsSync(src)) return;
      mkdirSync(dst, { recursive: true });
      for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) cpSync(join(src, f), join(dst, f));
    },
  };
}

// In Docker the game server is reachable as http://server:8080; locally on localhost.
const serverUrl = process.env.GAME_SERVER_URL ?? 'http://localhost:8080';

export default defineConfig({
  plugins: [basisTranscoder()],
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'preact' },
  },
  // Listen on every interface and accept any hostname, so the dev client can be opened
  // from other machines by name as well as by IP (Vite otherwise answers 403).
  server: {
    host: '0.0.0.0',
    allowedHosts: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/ws': { target: serverUrl, ws: true },
      '/healthz': { target: serverUrl },
      '/api': { target: serverUrl },
    },
  },
  preview: {
    host: '0.0.0.0',
    allowedHosts: true,
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
});
