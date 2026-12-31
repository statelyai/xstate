import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const packagesDir = join(root, 'packages');
const errors = [];

function collectExportTargets(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(collectExportTargets);
  if (value && typeof value === 'object') {
    return Object.values(value).flatMap(collectExportTargets);
  }
  return [];
}

function collectManifestTargets(pkg) {
  const candidates = [
    pkg.main,
    pkg.module,
    pkg.types,
    ...collectExportTargets(pkg.exports)
  ];
  const seen = new Set();
  const targets = [];
  for (const target of candidates) {
    if (typeof target !== 'string' || !target || target.includes('*')) continue;
    const key = normalize(target);
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push(target);
  }
  return targets;
}

for (const dir of readdirSync(packagesDir)) {
  const pkgPath = join(packagesDir, dir, 'package.json');
  if (!existsSync(pkgPath)) continue;
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  if (pkg.name === '@xstate/effect') {
    for (const field of ['dependencies', 'optionalDependencies']) {
      if (Object.keys(pkg[field] ?? {}).length) {
        errors.push(`${pkg.name}: ${field} must stay empty`);
      }
    }
    for (const name of ['effect', 'xstate']) {
      if (
        !pkg.peerDependencies?.[name] ||
        pkg.peerDependenciesMeta?.[name]?.optional
      ) {
        errors.push(`${pkg.name}: ${name} must remain a required peer`);
      }
    }
    for (const name of Object.keys(pkg.peerDependencies ?? {})) {
      if (
        name !== 'effect' &&
        name !== 'xstate' &&
        pkg.peerDependenciesMeta?.[name]?.optional !== true
      ) {
        errors.push(`${pkg.name}: ${name} must be an optional peer`);
      }
    }
  }
  if (pkg.private || !pkg.files) continue;

  const exportKeys = new Set(Object.keys(pkg.exports ?? {}));
  const bins =
    typeof pkg.bin === 'string' ? [pkg.bin] : Object.values(pkg.bin ?? {});
  const binDirs = new Set(bins.map((bin) => normalize(dirname(bin))));

  for (const entry of pkg.files) {
    const name = normalize(entry).replace(/\/$/, '');
    const fullPath = join(packagesDir, dir, name);
    const generated =
      name === 'dist' || (pkg.name === 'xstate' && name === 'docs');
    if (!/[*?[\]{}!]/.test(name) && !generated && !existsSync(fullPath)) {
      errors.push(
        `${pkg.name}: "files" includes "${name}" but it does not exist`
      );
      continue;
    }
    if (name === 'dist' || name === 'docs' || binDirs.has(name)) continue;
    if (!existsSync(fullPath) || !statSync(fullPath).isDirectory()) continue;
    if (!exportKeys.has(`./${name}`) && !exportKeys.has(`./${name}/*`)) {
      errors.push(
        `${pkg.name}: "files" includes "${name}/" but "exports" has no "./${name}" entry`
      );
    }
  }

  if (existsSync(join(packagesDir, dir, 'dist', 'declarations'))) {
    for (const target of collectManifestTargets(pkg)) {
      if (!existsSync(join(packagesDir, dir, target))) {
        errors.push(`${pkg.name}: missing built target "${target}"`);
      }
    }
  }
}

if (errors.length) {
  console.error(errors.join('\n'));
  process.exit(1);
}
console.log('package files check passed');
