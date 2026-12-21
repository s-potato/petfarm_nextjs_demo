// Copies the overlay's art from @petfarm/assets into public/petfarm-assets/, so the site serves it
// itself (the overlay's default, a CDN copy of the published package, isn't there until it's on npm).
import { cpSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(join(root, 'package.json'));
const from = dirname(require.resolve('@petfarm/assets/manifest.json'));
const to = join(root, 'public', 'petfarm-assets');

const manifest = (dir) => (existsSync(join(dir, 'manifest.json')) ? readFileSync(join(dir, 'manifest.json'), 'utf8') : null);
if (manifest(to) !== manifest(from)) {
  rmSync(to, { recursive: true, force: true });
  cpSync(from, to, { recursive: true });
  console.log(`Copied the art to ${to}`);
}
