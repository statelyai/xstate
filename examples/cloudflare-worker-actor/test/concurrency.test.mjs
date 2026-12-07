import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { unstable_dev } from 'wrangler';

test(
  'a slow shipment cannot overwrite a completed cancellation',
  { timeout: 20_000 },
  async (t) => {
    const worker = await unstable_dev('test/worker.ts', {
      config: 'wrangler.jsonc',
      port: 0,
      local: true,
      persist: false,
      inspect: false,
      logLevel: 'error',
      experimental: {
        disableExperimentalWarning: true
      }
    });
    t.after(() => worker.stop());

    const url = new URL(
      '/orders/order-1',
      `http://${worker.address}:${worker.port}`
    );
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(10_000)]);
    const post = (event) =>
      fetch(url, { method: 'POST', body: JSON.stringify(event), signal });

    const paid = await post({ type: 'pay', amount: 4200 });
    assert.equal(paid.status, 200);
    assert.equal((await paid.json()).state, 'paid');

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const ship = fetch(url, {
      method: 'POST',
      headers: { 'x-test-slow-body': '1' },
      body: readable,
      duplex: 'half',
      signal
    });
    ship.catch(() => {});

    try {
      const encoder = new TextEncoder();
      await writer.write(encoder.encode('{"type":"ship",'));
      for (;;) {
        const probe = await fetch(url, {
          headers: { 'x-test-body-started': '1' },
          signal
        });
        if (probe.status === 204) break;
        assert.equal(probe.status, 425);
        await delay(10, undefined, { signal });
      }

      const cancel = await post({ type: 'cancel', reason: 'customer request' });
      assert.equal(cancel.status, 200);
      assert.equal((await cancel.json()).state, 'cancelled');

      await writer.write(encoder.encode('"carrier":"dhl"}'));
      await writer.close();
      const shipment = await ship;
      assert.equal(shipment.status, 409);
      await shipment.body.cancel();

      const current = await fetch(url, { signal });
      assert.equal((await current.json()).state, 'cancelled');
    } finally {
      abort.abort();
    }
  }
);
