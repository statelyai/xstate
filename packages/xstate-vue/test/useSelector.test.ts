import { effectScope, nextTick, ref, watchEffect } from 'vue';
import { createActor, createMachine, types } from 'xstate';
import { useSelector } from '../src/useSelector.ts';
import { fireEvent, render } from '@testing-library/vue';
import UseSelector from './UseSelector.vue';
import useSelectorActorChange from './UseSelectorActorChange.vue';
import useSelectorCustomFn from './UseSelectorCustomFn.vue';
import UseSelectorWithCustomLogic from './UseSelectorWithCustomLogic.vue';
import useSelectorMaybe from './UseSelectorMaybe.vue';

describe('useSelector', () => {
  it('actor should provide snapshot value immediately', () => {
    const { getByTestId } = render(UseSelectorWithCustomLogic);

    expect(getByTestId('selected').textContent).toEqual('42');
  });

  it('only rerenders for selected values', async () => {
    const { getByTestId, emitted } = render(UseSelector);

    const countButton = getByTestId('count');
    const otherButton = getByTestId('other');
    const incrementEl = getByTestId('increment');

    await fireEvent.click(incrementEl);
    expect(countButton.textContent).toBe('1');

    await fireEvent.click(otherButton);
    await fireEvent.click(otherButton);
    await fireEvent.click(otherButton);
    await fireEvent.click(otherButton);

    await fireEvent.click(incrementEl);
    expect(countButton.textContent).toBe('2');

    expect((emitted() as any).rerender.length).toBe(3);
  });

  it('should work with a custom comparison function', async () => {
    const { getByTestId } = render(useSelectorCustomFn);

    const nameEl = getByTestId('name');
    const sendUpperButton = getByTestId('sendUpper');
    const sendOtherButton = getByTestId('sendOther');

    expect(nameEl.textContent).toEqual('david');

    await fireEvent.click(sendUpperButton);

    // unchanged due to comparison function
    expect(nameEl.textContent).toEqual('david');

    await fireEvent.click(sendOtherButton);

    expect(nameEl.textContent).toEqual('other');

    await fireEvent.click(sendUpperButton);

    expect(nameEl.textContent).toEqual('DAVID');
  });

  it('should render snapshot state when actor changes', async () => {
    const { getByTestId, container } = render(useSelectorActorChange);
    expect(container.textContent).toEqual('foo');

    await fireEvent.click(getByTestId('changeActor'));

    expect(container.textContent).toEqual('bar');
  });

  it('should work with an optional actor', async () => {
    const { getByTestId, container } = render(useSelectorMaybe);
    expect(container.textContent).toEqual('nothing');

    await fireEvent.click(getByTestId('changeActor'));

    expect(container.textContent).toEqual('foo');
  });

  it('should not rerun an effect that sends an event when the selected value changes', async () => {
    const actor = createActor(
      createMachine({
        schemas: {
          context: types<{ query: string; page: number }>(),
          events: {
            SEARCH: types<{ query: string }>(),
            NEXT_PAGE: types<{}>()
          }
        },
        context: { query: '', page: 1 },
        on: {
          SEARCH: ({ event }) => ({ context: { query: event.query, page: 1 } }),
          NEXT_PAGE: ({ context }) => ({
            context: { ...context, page: context.page + 1 }
          })
        }
      })
    ).start();
    const query = ref('a');
    const scope = effectScope();
    try {
      const context = scope.run(() => {
        const selected = useSelector(actor, (s) => s.context);
        watchEffect(() => actor.send({ type: 'SEARCH', query: query.value }));
        return selected;
      })!;

      actor.send({ type: 'NEXT_PAGE' });
      await nextTick();
      expect(context.value).toEqual({ query: 'a', page: 2 });

      query.value = 'b';
      await nextTick();
      expect(context.value).toEqual({ query: 'b', page: 1 });
    } finally {
      scope.stop();
    }
  });
});

it.each([false, true])(
  'exposes terminal error snapshots, initially errored: %s',
  (initiallyErrored) => {
    const actor = createActor(
      createMachine({
        on: {
          FAIL: () => {
            throw new Error('failed');
          }
        }
      })
    );
    actor.subscribe({ error: () => {} });
    actor.start();
    if (initiallyErrored) actor.send({ type: 'FAIL' });
    const scope = effectScope();
    try {
      const selected = scope.run(() => useSelector(actor, (s) => s.status))!;
      if (!initiallyErrored) actor.send({ type: 'FAIL' });
      expect(selected.value).toBe('error');
    } finally {
      scope.stop();
    }
  }
);
