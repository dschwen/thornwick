// Frame-rate benchmark on a real GPU (DESIGN.md §20). Run through tools/gpu/bench.sh, which
// starts it in the 3dworld-gpu-bench image with the host's NVIDIA devices passed in.
//
// For each backend (WebGPU, WebGL2) and quality preset, a new game starts in the village at
// 1920×1080 and the default camera. After a settling period it records:
// - capped: frame times with vsync, as a player sees them (the 60 fps target);
// - uncapped: in a second browser with the frame-rate limit off, showing the headroom.
import { chromium } from 'playwright';

const URL_BASE = process.env.BENCH_URL ?? 'http://localhost:5173/';
const PRESETS = (process.env.BENCH_PRESETS ?? 'low,medium,high,ultra').split(',');
const BACKENDS = (process.env.BENCH_BACKENDS ?? 'webgpu,webgl').split(',');
const SECONDS = Number(process.env.BENCH_SECONDS ?? 10);
// Scenes (ROADMAP 9): the village, the crypt, and Aumen in ruin. `village-nofog` is the
// village with the fog-of-war shroud off, to measure what the shroud pass costs.
const SCENES = (process.env.BENCH_SCENES ?? 'village,village-nofog,crypt,aumen-ruin').split(',');
const SCENE_SETUP = {
  village: null,
  'village-nofog': null,
  crypt: { region: 'crypt' },
  'aumen-ruin': { region: 'aumen', state: 'ruin' },
};
const GPU_ARGS = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--enable-gpu', '--use-angle=vulkan', '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan,WebGPUService'];
const UNCAPPED = ['--disable-gpu-vsync', '--disable-frame-rate-limit'];

async function measure(browser, backend, preset, scene) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${URL_BASE}?quality=${preset}${backend === 'webgl' ? '&webgl' : ''}${scene.endsWith('-nofog') ? '&fog=0' : ''}`);
  await page.getByRole('button', { name: 'New Game' }).click();
  await page.getByRole('button', { name: 'Begin' }).click(); // the leader-creation screen (ROADMAP 2)
  await page.waitForFunction(() => (window.__game?.()?.cw?.party?.().length ?? 0) >= 1, null, { timeout: 120_000 });
  const setup = SCENE_SETUP[scene];
  if (setup) {
    await page.evaluate((s) => {
      const g = window.__game();
      if (s.state) g.send({ t: 'dev', op: { op: 'regionState', region: s.region, state: s.state } });
      const r = g.region(s.region);
      g.send({ t: 'dev', op: { op: 'teleport', region: s.region, x: r.spawn.x, z: r.spawn.z } });
    }, setup);
    await page.waitForFunction((r) => window.__game().world?.region === r, setup.region, { timeout: 120_000 });
  }
  await page.waitForTimeout(8000); // shaders compile, impostors bake, streaming settles
  const r = await page.evaluate(async (seconds) => {
    const g = window.__game();
    const frames = [];
    const cpu = [];
    let last = performance.now();
    const end = last + seconds * 1000;
    await new Promise((done) => {
      const tick = () => {
        const now = performance.now();
        frames.push(now - last);
        // The game's own frame callback time (logic + render submission), this frame.
        if (g.frameCpu?.last) cpu.push(g.frameCpu.last);
        last = now;
        if (now < end) requestAnimationFrame(tick);
        else done();
      };
      requestAnimationFrame(tick);
    });
    const sorted = [...frames].sort((a, b) => a - b);
    const q = (p) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
    const info = g.engine.renderer.info;
    info.autoReset = false;
    info.reset();
    await new Promise((r) => requestAnimationFrame(r));
    const draws = info.render.drawCalls;
    const tris = info.render.triangles;
    info.autoReset = true;
    const total = frames.reduce((a, b) => a + b, 0);
    return {
      backend: g.engine.backendName ?? '?',
      quality: g.engine.quality,
      fps: (frames.length / total) * 1000,
      median: q(0.5),
      p95: q(0.95),
      p99: q(0.99),
      draws,
      tris,
      cpu: (() => { const c = [...cpu].sort((a, b) => a - b); return c.length ? c[c.length >> 1] : null; })(),
      cpu95: (() => { const c = [...cpu].sort((a, b) => a - b); return c.length ? c[Math.floor(c.length * 0.95)] : null; })(),
      renderer: (() => {
        const c = document.createElement('canvas').getContext('webgl2');
        const ext = c?.getExtension('WEBGL_debug_renderer_info');
        return c && ext ? c.getParameter(ext.UNMASKED_RENDERER_WEBGL) : '';
      })(),
    };
  }, SECONDS);
  await page.close();
  return { ...r, errors: errors.slice(0, 3) };
}

// Lineup (ROADMAP 8): BENCH_LINEUP=1 skips the timing and instead stands one of each authored
// body in a row by the Vesk Tor mine carts, then saves a screenshot (lineup.png) to look over.
if (process.env.BENCH_LINEUP) {
  const browser = await chromium.launch({ headless: true, args: GPU_ARGS });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.text().includes('[rig]') && errors.push(m.text()));
  await page.goto(`${URL_BASE}?quality=${PRESETS[0] === 'low' && PRESETS.length > 1 ? 'high' : PRESETS[0]}`);
  await page.getByRole('button', { name: 'New Game' }).click();
  await page.getByRole('button', { name: 'Begin' }).click(); // the leader-creation screen (ROADMAP 2)
  await page.waitForFunction(() => (window.__game?.()?.cw?.party?.().length ?? 0) >= 1, null, { timeout: 120_000 });
  await page.evaluate(() => {
    const g = window.__game();
    g.send({ t: 'dev', op: { op: 'god', on: true } });
    g.send({ t: 'dev', op: { op: 'teleport', region: 'vesk_tor', x: 157, z: 95 } });
  });
  await page.waitForFunction(() => window.__game().world?.region === 'vesk_tor', null, { timeout: 120_000 });
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    const g = window.__game();
    ['edda', 'skeleton', 'hollow_warden', 'rime_shade', 'wolf', 'cellar_rat', 'deep_crawler'].forEach((def, i) =>
      g.send({ t: 'dev', op: { op: 'spawn', kind: 'creature', def, region: 'vesk_tor', x: 152 + i * 1.7, z: 91 } }),
    );
  });
  await page.waitForTimeout(2500);
  await page.screenshot({ path: '/out/lineup.png' });
  console.log(`lineup: /out/lineup.png${errors.length ? ` · ${errors.join(' | ')}` : ''}`);
  await browser.close();
  process.exit(0);
}

const out = [];
for (const mode of ['capped', 'uncapped']) {
  const browser = await chromium.launch({ headless: true, args: [...GPU_ARGS, ...(mode === 'uncapped' ? UNCAPPED : [])] });
  for (const backend of BACKENDS) {
    for (const scene of SCENES) for (const preset of PRESETS) {
      const r = await measure(browser, backend, preset, scene);
      out.push({ mode, scene, ...r });
      console.log(
        `${mode.padEnd(8)} ${scene.padEnd(13)} ${String(r.backend).padEnd(6)} ${String(r.quality).padEnd(6)} ${r.fps.toFixed(1).padStart(6)} fps · median ${r.median.toFixed(2)} ms · p95 ${r.p95.toFixed(2)} · p99 ${r.p99.toFixed(2)} · ${r.draws} draws · ${(r.tris / 1e6).toFixed(2)} M tris · main median ${r.cpu?.toFixed(2)} / p95 ${r.cpu95?.toFixed(2)} ms${r.errors.length ? ` · errors: ${r.errors.join(' | ')}` : ''}`,
      );
    }
  }
  await browser.close();
}
console.log(`renderer: ${out[0]?.renderer}`);
if (process.env.BENCH_JSON) (await import('node:fs')).writeFileSync(process.env.BENCH_JSON, JSON.stringify(out, null, 2));
