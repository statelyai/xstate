import { Ref, isRef, shallowRef, watch } from 'vue';
import { AnyActorRef } from 'xstate';

function defaultCompare<T>(a: T, b: T) {
  return a === b;
}

const noop = () => {
  /* ... */
};

/** @public */
export function useSelector<
  TActor extends Pick<AnyActorRef, 'getSnapshot' | 'subscribe'> | undefined,
  T
>(
  actor: TActor | Ref<TActor>,
  selector: (
    snapshot: TActor extends { getSnapshot(): infer TSnapshot }
      ? TSnapshot
      : undefined
  ) => T,
  compare: (a: T, b: T) => boolean = defaultCompare
): Ref<T> {
  const actorRefRef: Ref<TActor> = isRef(actor) ? actor : shallowRef(actor);
  let current = selector(actorRefRef.value?.getSnapshot());
  const selected = shallowRef(current);

  // Does not read `selected.value`: this runs inside `actor.send(...)`, so an
  // effect that sends an event would track the ref and rerun when it changes.
  const updateSelectedIfChanged = (nextSelected: T) => {
    if (!compare(current, nextSelected)) {
      current = nextSelected;
    }
    selected.value = current;
  };

  watch(
    actorRefRef,
    (newActor, _, onCleanup) => {
      current = selector(newActor?.getSnapshot());
      selected.value = current;
      if (!newActor) {
        return;
      }
      const sub = newActor.subscribe({
        next: (emitted) => {
          updateSelectedIfChanged(selector(emitted));
        },
        error: () => {
          updateSelectedIfChanged(selector(newActor.getSnapshot()));
        },
        complete: noop
      });
      onCleanup(() => sub.unsubscribe());
    },
    {
      immediate: true
    }
  );

  return selected;
}
