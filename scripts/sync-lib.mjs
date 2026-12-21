// Brings the Pet Farm library into this app the way npm would: builds the packages in the pet_farm
// checkout next to this one, packs them into vendor/, and installs the packs.
//
//   pnpm lib:sync                 build, pack, install
//   pnpm lib:sync --no-build      pack what is already built
//   PETFARM_LIB=/path/to/pet_farm pnpm lib:sync
//
// Once the packages are on npm, depend on their versions instead and delete this script.
import { execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lib = resolve(root, process.env.PETFARM_LIB ?? '../pet_farm');
const vendor = join(root, 'vendor');
const PACKAGES = ['core', 'assets', 'overlay', 'react'];

if (!existsSync(join(lib, 'packages', 'core', 'package.json'))) {
  console.error(`No Pet Farm library at ${lib}. Clone it next to this repo, or set PETFARM_LIB.`);
  process.exit(1);
}

const run = (cmd, cwd = root) => execSync(cmd, { cwd, stdio: 'inherit' });

if (!process.argv.includes('--no-build')) {
  // In dependency order: core, then assets and overlay, then react.
  run(`pnpm ${PACKAGES.map((p) => `--filter @petfarm/${p}`).join(' ')} run build`, lib);
}

mkdirSync(vendor, { recursive: true });
for (const f of readdirSync(vendor)) if (f.endsWith('.tgz')) rmSync(join(vendor, f));
// `pnpm pack` writes real versions in place of the workspace:* links, as a publish would.
for (const p of PACKAGES) run(`pnpm pack --pack-destination "${vendor}"`, join(lib, 'packages', p));

// Point the dependencies at the packs: the app's own, and the packages' links to each other.
const packs = readdirSync(vendor).filter((f) => f.endsWith('.tgz'));
const pkgPath = join(root, 'package.json');
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
pkg.pnpm ??= {};
pkg.pnpm.overrides ??= {};
for (const p of PACKAGES) {
  const file = packs.find((f) => f.startsWith(`petfarm-${p}-`));
  if (!file) throw new Error(`pnpm pack made no file for @petfarm/${p}`);
  const spec = `file:vendor/${file}`;
  pkg.pnpm.overrides[`@petfarm/${p}`] = spec;
  if (pkg.dependencies?.[`@petfarm/${p}`]) pkg.dependencies[`@petfarm/${p}`] = spec;
}
writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);

// A pack with the same name but new contents: refresh the installed copies.
run('pnpm install --force');
console.log(`\nInstalled from ${lib}: ${readdirSync(vendor).filter((f) => f.endsWith('.tgz')).join(', ')}`);
