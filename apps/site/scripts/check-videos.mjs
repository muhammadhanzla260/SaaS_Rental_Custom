// Build guard: every demo video in src/data/videos.ts must exist in public/video/ (the .mp4s are git-ignored,
// so a fresh checkout has only the posters). A build without them would wipe the live videos on upload.
import { existsSync, readFileSync, statSync } from 'node:fs';

// CI builds from a clean checkout (no .mp4s) and never uploads, so the guard only matters for a real deploy build.
if (process.env.CI === 'true' || process.env.CI === '1') {
  console.log('CI: demo video check skipped (the .mp4s are git-ignored).');
  process.exit(0);
}

// Videos marked optional: true may be uploaded later (the demo page hides them until their file answers).
const ids = [...readFileSync(new URL('../src/data/videos.ts', import.meta.url), 'utf8').matchAll(/\{ id: '([^']+)'[^\n]*/g)].filter((m) => !/optional: true/.test(m[0])).map((m) => m[1]);
const missing = ids.filter((id) => {
  const f = new URL(`../public/video/${id}.mp4`, import.meta.url);
  return !existsSync(f) || statSync(f).size < 100_000;
});
const noCaptions = ids.filter((id) => !existsSync(new URL(`../public/video/${id}.vtt`, import.meta.url)));
if (noCaptions.length) {
  console.error(`Missing captions in apps/site/public/video/: ${noCaptions.map((m) => `${m}.vtt`).join(', ')}.`);
  process.exit(1);
}
if (missing.length) {
  console.error(`Missing demo videos in apps/site/public/video/: ${missing.map((m) => `${m}.mp4`).join(', ')}.\nSee README "Product videos" to restore them before building.`);
  process.exit(1);
}
console.log(`Demo videos present: ${ids.length}.`);
