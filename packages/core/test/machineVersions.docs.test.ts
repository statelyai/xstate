import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// Fixtures import from 'xstate', so create the v1 actor from the same entry.
import { createActor } from 'xstate';
import { checkoutV1 } from './fixtures/machine-versions/checkout.v1.ts';
import { restoreCheckout as restoreWithConfig } from './fixtures/machine-versions/migrate-in-config.ts';
import { restoreCheckout as restoreWithVersions } from './fixtures/machine-versions/migrate-with-versions.ts';

const docs = readFileSync(
  resolve(__dirname, '../../../docs/machine-versions.md'),
  'utf8'
).replaceAll('\r\n', '\n');

it.each([
  'checkout.v1.ts',
  'checkout.v2.ts',
  'migrate-in-config.ts',
  'migrate-with-versions.ts'
])('documents %s verbatim', (file) => {
  const source = readFileSync(
    resolve(__dirname, `fixtures/machine-versions/${file}`),
    'utf8'
  ).replaceAll('\r\n', '\n');
  expect(docs).toContain('```ts\n' + source.trimEnd() + '\n```');
});

function storedV1Checkout() {
  const actor = createActor(checkoutV1).start();
  actor.send({ type: 'pay' });
  const stored = JSON.stringify(actor.getPersistedSnapshot());
  actor.stop();
  return stored;
}

it('migrates a v1 snapshot with the machine migrate option', () => {
  const actor = restoreWithConfig(storedV1Checkout());
  expect(actor.getSnapshot().value).toBe('paying');
  expect(actor.getSnapshot().context).toEqual({ quantity: 1, coupon: null });
  expect(actor.getPersistedSnapshot()).toMatchObject({
    machine: { id: 'checkout', version: '2' }
  });
});

it('migrates a v1 snapshot with machineVersions', async () => {
  const actor = await restoreWithVersions(storedV1Checkout());
  expect(actor.getSnapshot().value).toBe('paying');
  expect(actor.getSnapshot().context).toEqual({ quantity: 1, coupon: null });
  expect(actor.getPersistedSnapshot()).toMatchObject({
    machine: { id: 'checkout', version: '2' }
  });
});

it('rejects a v1 snapshot whose context does not match the v1 schema', async () => {
  const stored = JSON.parse(storedV1Checkout());
  stored.context = { count: 'one' };
  await expect(restoreWithVersions(JSON.stringify(stored))).rejects.toThrow();
});

it('passes a current snapshot through unchanged', async () => {
  const first = await restoreWithVersions(storedV1Checkout());
  const stored = JSON.stringify(first.getPersistedSnapshot());
  const second = await restoreWithVersions(stored);
  expect(second.getSnapshot().value).toBe('paying');
});
