import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { assembleReleasePlan } from '@changesets/assemble-release-plan';
import { readConfig } from '@changesets/config';
import { readPreState } from '@changesets/pre';
import { readChangesets } from '@changesets/read';
import { getPackages } from '@manypkg/get-packages';

export async function selectReleaseMode(
  root,
  publishPlan,
  { publishPending = false } = {}
) {
  const publishMode = publishPlan.length > 0 ? 'publish' : 'none';
  if (publishPending) {
    return publishMode;
  }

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
  return releases.length > 0 ? 'version' : publishMode;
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
      publishPending: process.env.CHANGESETS_PUBLISH_PENDING === 'true'
    })
  );
}
