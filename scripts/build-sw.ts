// Bundles the service worker with the exact list of files the phone app needs offline.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const dist = join(import.meta.dirname, '..', 'dist');
type Chunk = { file: string; css?: string[]; assets?: string[]; imports?: string[]; dynamicImports?: string[] };
const manifest = JSON.parse(readFileSync(join(dist, 'app-manifest.json'), 'utf8')) as Record<string, Chunk>;
const files = new Set<string>();
const visit = (key: string) => {
  const c = manifest[key];
  if (files.has(c.file)) return;
  files.add(c.file);
  for (const f of [...(c.css ?? []), ...(c.assets ?? [])]) files.add(f);
  for (const k of [...(c.imports ?? []), ...(c.dynamicImports ?? [])]) visit(k);
};
visit('app/index.html');
// Serbian, Croatian and Slovenian need Latin and Latin Extended only.
for (const f of [...files]) if (/figtree.*\.woff2$/.test(f) && !/latin/.test(f)) files.delete(f);
const list = ['/', '/manifest.webmanifest', '/icons/icon.svg', '/icons/icon-192.png', ...[...files].map((f) => `/${f}`)];
const hash = createHash('sha256');
for (const f of ['app/index.html', ...files]) hash.update(readFileSync(join(dist, f)));
await build({
  entryPoints: [join(import.meta.dirname, '..', 'web', 'app', 'sw.ts')], outfile: join(dist, 'sw.js'), bundle: true, minify: true, format: 'iife', target: 'es2022',
  define: { __PRECACHE__: JSON.stringify(list), __VERSION__: JSON.stringify(hash.digest('hex').slice(0, 12)) }, logLevel: 'warning',
});
rmSync(join(dist, 'app-manifest.json'));
console.log(`service worker: ${list.length} files offline`);
