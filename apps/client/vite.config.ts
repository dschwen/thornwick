import { defineConfig } from 'vite';

// In Docker the game server is reachable as http://server:8080; locally on localhost.
const serverUrl = process.env.GAME_SERVER_URL ?? 'http://localhost:8080';

export default defineConfig({
  oxc: {
    jsx: { runtime: 'automatic', importSource: 'preact' },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/ws': { target: serverUrl, ws: true },
      '/healthz': { target: serverUrl },
      '/api': { target: serverUrl },
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 4000,
  },
});
