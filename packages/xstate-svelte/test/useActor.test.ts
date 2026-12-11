import { fireEvent, render } from '@testing-library/svelte';
import { tick } from 'svelte';
import { createActor, createMachine } from 'xstate';
import UseActor from './UseActor.svelte';
import UseActorReady from './UseActorReady.svelte';
import { restoreActor } from 'xstate/persist';
import UseActorNonPersistentSubscription from './UseActorNonPersistentSubscription.svelte';
import { fetchMachine } from './fetchMachine.ts';

const actorRef = createActor(
  fetchMachine.provide({
    actors: {
      fetchData: createMachine({
        initial: 'done',
        states: {
          done: {
            type: 'final'
          }
        },
        output: 'persisted data'
      }) as any
    }
  })
).start();
actorRef.send({ type: 'FETCH' });

const persistedFetchState = actorRef.getPersistedSnapshot();

const persistedFetchStateConfig = JSON.parse(
  JSON.stringify(persistedFetchState)
);

describe('useActor', () => {
  it('updates the snapshot store when the actor fails', async () => {
    vi.useFakeTimers();
    try {
      const actor = createActor(
        createMachine({
          on: {
            FAIL: () => {
              throw new Error('failed');
            }
          }
        })
      );
      const { getByTestId } = render(UseActorReady, { actor });
      expect(getByTestId('status').textContent).toBe('active');

      actor.send({ type: 'FAIL' });
      expect(actor.getSnapshot().status).toBe('error');
      await tick();
      expect(getByTestId('status').textContent).toBe('error');
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses a ready actor as is, starting it and stopping it on destroy', () => {
    const machine = createMachine({
      initial: 'a',
      states: { a: { on: { NEXT: { target: 'b' } } }, b: {} }
    });
    const source = createActor(machine).start();
    source.send({ type: 'NEXT' });
    const actor = restoreActor(machine, source.getPersistedSnapshot());
    source.stop();
    let received: unknown;

    const { getByTestId, unmount } = render(UseActorReady, {
      actor,
      onActorRef: (actorRef: unknown) => (received = actorRef)
    });
    expect(received).toBe(actor);
    expect(getByTestId('value').textContent).toBe('b');
    expect(actor.getSnapshot().status).toBe('active');

    unmount();
    expect(actor.getSnapshot().status).toBe('stopped');
  });

  it('should work with a component', async () => {
    const { getByText, findByText, getByTestId } = render(UseActor);
    const button = getByText('Fetch');
    await fireEvent.click(button);
    await findByText('Loading...');
    await findByText(/Success/);
    const dataEl = getByTestId('data');
    expect(dataEl.textContent).toBe('some data');
  });

  it('should work with a component with rehydrated state', async () => {
    const { findByText, getByTestId } = render(UseActor, {
      persistedState: persistedFetchState
    });
    await findByText(/Success/);
    const dataEl = getByTestId('data');
    expect(dataEl.textContent).toBe('persisted data');
  });

  it('should work with a component with rehydrated state config', async () => {
    const { findByText, getByTestId } = render(UseActor, {
      persistedState: persistedFetchStateConfig
    });
    await findByText(/Success/);
    const dataEl = getByTestId('data');
    expect(dataEl.textContent).toBe('persisted data');
  });

  it("should not stop the interpreter even if subscribers' count go temporarily to zero", async () => {
    const { findByText, getByTestId } = render(
      UseActorNonPersistentSubscription
    );
    let incButton = await findByText(/Increment/);

    await fireEvent.click(incButton);
    await fireEvent.click(incButton);
    await fireEvent.click(incButton);

    expect(getByTestId('count').textContent).toBe('3');

    const toggleButton = await findByText(/Toggle/);

    await fireEvent.click(toggleButton);
    await fireEvent.click(toggleButton);

    incButton = await findByText(/Increment/);

    await fireEvent.click(incButton);

    expect(getByTestId('count').textContent).toBe('4');
  });
});

it('refreshes the actor snapshot after updates without subscribers', async () => {
  const { getByText, getByTestId } = render(UseActorNonPersistentSubscription);
  await fireEvent.click(getByText('Toggle'));
  await fireEvent.click(getByText('Background increment'));
  await fireEvent.click(getByText('Toggle'));
  expect(getByTestId('count').textContent).toBe('1');
});
