import { createHash } from 'node:crypto';
import { globSync, lstatSync, readFileSync, readlinkSync } from 'node:fs';

// Preconstruct replaces ignored dist files with source redirects in dev mode.
const hash = createHash('sha256');
hash.update(process.version);
for (const path of globSync('packages/*/dist/**/*').sort()) {
  const stat = lstatSync(path);
  if (stat.isDirectory()) continue;
  const link = stat.isSymbolicLink() ? readlinkSync(path) : null;
  hash.update(JSON.stringify([path, link, stat.size]));
  if (link === null) hash.update(readFileSync(path));
}
console.log(hash.digest('hex'));
