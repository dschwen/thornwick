import { watch } from 'node:fs';
import { join } from 'node:path';
import { CONTENT_ROOT, writeBundle } from './build';

function build(): boolean {
  const t0 = performance.now();
  try {
    const b = writeBundle();
    console.log(`[content] bundle ${b.hash}: ${b.items.length} items, ${b.creatures.length} creatures, ${b.quests.length} quests, ${b.regions.length} regions (${(performance.now() - t0).toFixed(0)} ms)`);
    return true;
  } catch (err) {
    console.error(`[content] ${(err as Error).message}`);
    return false;
  }
}

const ok = build();
if (process.argv.includes('--watch')) {
  let timer: NodeJS.Timeout | null = null;
  for (const dir of ['data', 'dialogue', 'locale', 'regions']) {
    watch(join(CONTENT_ROOT, dir), { recursive: true }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(build, 150);
    });
  }
  console.log('[content] watching for changes…');
} else if (!ok) process.exit(1);
