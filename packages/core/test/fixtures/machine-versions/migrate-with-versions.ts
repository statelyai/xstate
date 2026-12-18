import { machineVersions } from 'xstate';
import { restoreActor } from 'xstate/persist';
import { checkoutV1 } from './checkout.v1';
import { checkoutV2 } from './checkout.v2';

const checkoutVersions = machineVersions([checkoutV1, checkoutV2]);

export async function restoreCheckout(stored: string) {
  const snapshot = await checkoutVersions.migrateSnapshot(JSON.parse(stored), {
    to: '2',
    migrations: {
      // `snapshot` is typed and validated as a version 1 snapshot.
      '1': (snapshot) => ({
        ...snapshot,
        value: snapshot.value === 'payment' ? 'paying' : 'cart',
        context: { quantity: snapshot.context.count, coupon: null }
      })
    }
  });

  return restoreActor(checkoutV2, snapshot).start();
}
