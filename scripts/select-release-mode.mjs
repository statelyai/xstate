import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assembleReleasePlan } from '@changesets/assemble-release-plan';
import { readConfig } from '@changesets/config';
import { readPreState } from '@changesets/pre';
import { readChangesets } from '@changesets/read';
import { getPackages } from '@manypkg/get-packages';

export async function selectReleaseMode(
  root,
  publishPlan,
  { recover = false } = {}
) {
  const packages = await getPackages(root);
  const [changesets, preState, { config, errors }] = await Promise.all([
    readChangesets(packages.rootDir),
    readPreState(packages.rootDir),
    readConfig(packages.rootDir, packages)
  ]);
  if (errors?.length) {
    throw new Error(errors.join('\n'));
  }
  const { releases } = assembleReleasePlan(
    changesets,
    packages,
    config,
    preState
  );
  if (releases.length > 0) {
    if (recover) {
      throw new Error(
        'The selected release commit has unversioned changesets.'
      );
    }
    return 'version';
  }

  if (recover) {
    const packagesByName = new Map(
      packages.packages.map((pkg) => [pkg.packageJson.name, pkg])
    );
    for (const { name, version } of publishPlan.flat()) {
      const pkg = packagesByName.get(name);
      const manifest = `${relative(packages.rootDir, pkg.dir)}/package.json`;
      const previous = JSON.parse(
        execFileSync('git', ['show', `HEAD^:${manifest}`], {
          cwd: packages.rootDir,
          encoding: 'utf8'
        })
      );
      if (previous.version === version || pkg.packageJson.version !== version) {
        throw new Error(
          `The selected release commit does not version ${name}@${version}.`
        );
      }
    }
  }
  return publishPlan.length > 0 ? 'publish' : 'none';
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { version, plan } = JSON.parse(await readFile(process.argv[2], 'utf8'));
  if (version !== 1 || !Array.isArray(plan)) {
    throw new Error('Invalid Changesets publish plan.');
  }
  console.log(
    await selectReleaseMode(process.cwd(), plan, {
      recover: Boolean(process.argv[3])
    })
  );
}
