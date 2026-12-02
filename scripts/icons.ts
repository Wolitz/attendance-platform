// Renders the PNG icons from icon.svg. Run once after changing the mark (needs Chrome or Edge installed).
import { chromium } from 'playwright-core';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = join(import.meta.dirname, '..', 'web', 'public', 'icons');
const svg = readFileSync(join(dir, 'icon.svg'), 'utf8');
const b = await chromium.launch({ channel: 'chrome' });
for (const [name, size, full] of [['icon-192', 192, false], ['icon-512', 512, false], ['icon-maskable', 512, true], ['apple-touch-icon', 180, true]] as const) {
  const p = await b.newPage({ viewport: { width: size, height: size } });
  await p.setContent(`<style>body{margin:0}svg{width:100vw;height:100vh;display:block}</style>${full ? svg.replace('rx="28"', '').replace('viewBox="-64 -64 128 128"', 'viewBox="-64 -64 128 128"') : svg}`);
  await p.screenshot({ path: join(dir, `${name}.png`), omitBackground: true });
  await p.close();
}
await b.close();
