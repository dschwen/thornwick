import { defineConfig, devices } from '@playwright/test';

/**
 * End-to-end tests against a running dev stack (DESIGN.md §18.3).
 *   docker compose up -d && docker compose --profile e2e run --rm e2e
 * Headless Chromium has no GPU here: SwiftShader + `?webgl` (WebGL2 backend).
 */
export default defineConfig({
  testDir: '.',
  // Hosted CI runners are 2-core and render on the CPU: loading a world can take ~1 min.
  timeout: 240_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: '../../.data/e2e-results',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:5173',
    viewport: { width: 1280, height: 720 },
    screenshot: 'only-on-failure',
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
  },
  projects: [
    { name: 'desktop', testIgnore: /mobile\.spec\.ts/ },
    // A Pixel-class phone held sideways (ROADMAP 7): touch, a coarse pointer, a small screen.
    {
      name: 'mobile',
      testMatch: /mobile\.spec\.ts/,
      use: { ...devices['Pixel 5 landscape'], launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] } },
    },
  ],
});
