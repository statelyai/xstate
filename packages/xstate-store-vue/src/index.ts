export * from '@xstate/store';

import { readonly, ref, toRaw, watch } from 'vue-demi';
import type { Ref } from 'vue-demi';
import {
  createStore,
  isAtom,
  type AnyAtom,
  type AnyAtomConfig,
  type AtomConfig,
  type AnyStoreConfig,
  type AnyStoreLogicCreator,
  type BaseAtom,
  type InputFromAtomConfig,
  type InputFromStoreLogicCreator,
  type Readable,
  type StoreFromStoreConfig,
  type StoreFromStoreLogicCreator,
  type ValueFromAtomConfig
} from '@xstate/store';

function defaultCompare<T>(a: T, b: T) {
  return a === b;
}

type StoreDefinition = AnyStoreConfig | AnyStoreLogicCreator;

type StoreFromStoreDefinition<TDefinition extends StoreDefinition> =
  TDefinition extends AnyStoreLogicCreator
    ? StoreFromStoreLogicCreator<TDefinition>
    : TDefinition extends AnyStoreConfig
      ? StoreFromStoreConfig<TDefinition>
      : never;

type UseStoreArgs<TDefinition extends StoreDefinition> =
  TDefinition extends AnyStoreLogicCreator
    ? undefined extends InputFromStoreLogicCreator<TDefinition>
      ? [logic: TDefinition, input?: InputFromStoreLogicCreator<TDefinition>]
      : [logic: TDefinition, input: InputFromStoreLogicCreator<TDefinition>]
    : [definition: TDefinition];

type AtomDefinition = BaseAtom<any> | AnyAtomConfig;

type AtomStateFromDefinition<TDefinition extends AtomDefinition> =
  TDefinition extends AnyAtomConfig
    ? readonly [
        value: Readonly<Ref<ValueFromAtomConfig<TDefinition>>>,
        atom: ReturnType<TDefinition['createAtom']>
      ]
    : TDefinition extends BaseAtom<infer TValue>
      ? readonly [value: Readonly<Ref<TValue>>, atom: TDefinition]
      : never;

type UseAtomStateArgs<TDefinition extends AtomDefinition> =
  TDefinition extends AnyAtomConfig
    ? undefined extends InputFromAtomConfig<TDefinition>
      ? [config: TDefinition, input?: InputFromAtomConfig<TDefinition>]
      : [config: TDefinition, input: InputFromAtomConfig<TDefinition>]
    : [atom: TDefinition];

type AtomConfigInput<TInput> = undefined extends TInput
  ? [input?: TInput]
  : [input: TInput];

/**
 * A Vue composable that subscribes to a store and selects a value from the
 * store's snapshot via an optional selector function.
 *
 * @example
 *
 * ```vue
 * <script setup>
 * import { store } from './store';
 * import { useSelector } from '@xstate/store-vue';
 *
 * const count = useSelector(store, (state) => state.context.count);
 * </script>
 *
 * <template>
 *   <div>{{ count }}</div>
 * </template>
 * ```
 *
 * @param store The store, created from `createStore(…)`
 * @param selector An optional function which takes in the snapshot and returns
 *   a selected value
 * @param compare An optional function which compares the selected value to the
 *   previous value
 * @returns A readonly ref of the selected value
 */
export function useSelector<TStore extends Readable<any>, TSelected>(
  store: TStore,
  selector: (state: TStore extends Readable<infer T> ? T : never) => TSelected,
  compare?: (a: TSelected, b: TSelected) => boolean
): Readonly<Ref<TSelected>>;
export function useSelector<TStore extends Readable<any>>(
  store: TStore,
  selector?: undefined,
  compare?: (
    a: TStore extends Readable<infer T> ? T : never,
    b: TStore extends Readable<infer T> ? T : never
  ) => boolean
): Readonly<Ref<TStore extends Readable<infer T> ? T : never>>;
export function useSelector<TStore extends Readable<TSelected>, TSelected>(
  store: TStore,
  selector?: (state: TStore extends Readable<infer T> ? T : never) => TSelected,
  compare?: (a: TSelected, b: TSelected) => boolean
): Readonly<Ref<TSelected>>;
export function useSelector<
  TStore extends Readable<any>,
  TSelector extends
    | ((state: TStore extends Readable<infer T> ? T : never) => unknown)
    | undefined
>(
  store: TStore,
  selector: TSelector,
  compare?: (
    a: TSelector extends (...args: never[]) => infer R
      ? R
      : TStore extends Readable<infer T>
        ? T
        : never,
    b: TSelector extends (...args: never[]) => infer R
      ? R
      : TStore extends Readable<infer T>
        ? T
        : never
  ) => boolean
): Readonly<
  Ref<
    TSelector extends (...args: never[]) => infer R
      ? R
      : TStore extends Readable<infer T>
        ? T
        : never
  >
>;
export function useSelector<TStore extends Readable<any>, TSelected>(
  store: TStore,
  selector: (
    state: TStore extends Readable<infer T> ? T : never
  ) => TSelected = (d) => d,
  compare: (a: TSelected, b: TSelected) => boolean = defaultCompare
): Readonly<Ref<TSelected>> {
  let current = selector(store.get());
  const slice = ref(current) as Ref<TSelected>;

  watch(
    () => store,
    (value, _oldValue, onCleanup) => {
      const unsub = value.subscribe((s) => {
        const data = selector(s);
        // Does not read `slice.value`: this runs inside `store.send(...)`, so an
        // effect that sends an event would track the ref and rerun when it changes.
        if (compare(toRaw(current), data)) {
          return;
        }
        current = data;
        slice.value = data;
      }).unsubscribe;

      onCleanup(() => {
        unsub();
      });
    },
    { immediate: true }
  );

  return readonly(slice) as Readonly<Ref<TSelected>>;
}

/** Creates a store instance for the current Vue setup scope. */
export function useStore<TDefinition extends StoreDefinition>(
  ...[definition, input]: UseStoreArgs<TDefinition>
): StoreFromStoreDefinition<TDefinition> {
  return (
    'createStore' in definition
      ? definition.createStore(input)
      : createStore(definition)
  ) as StoreFromStoreDefinition<TDefinition>;
}

/** Subscribes to an atom and returns its current value as a readonly ref. */
export function useAtom<T>(atom: BaseAtom<T>): Readonly<Ref<T>>;
export function useAtom<TValue, TInput>(
  config: AtomConfig<TValue, TInput>,
  ...input: AtomConfigInput<TInput>
): Readonly<Ref<TValue>>;
export function useAtom<T, S>(
  atom: BaseAtom<T>,
  selector: (value: T) => S,
  compare?: (a: S, b: S) => boolean
): Readonly<Ref<S>>;
export function useAtom(
  definition: AnyAtom | AtomConfig<any, any>,
  selectorOrInput?: any,
  compare = defaultCompare
): Readonly<Ref<any>> {
  return isAtom(definition)
    ? useSelector(
        definition,
        selectorOrInput ?? ((value: any) => value),
        compare
      )
    : useSelector(definition.createAtom(selectorOrInput));
}

/**
 * Creates or subscribes to an atom for the lifetime of a Vue setup scope.
 *
 * Pass an existing atom to receive `[valueRef, atom]`, or pass an atom config
 * created with `createAtomConfig(...)` to create a local atom.
 */
export function useAtomState<TDefinition extends AtomDefinition>(
  ...[definition, input]: UseAtomStateArgs<TDefinition>
): AtomStateFromDefinition<TDefinition> {
  const atom = isAtom(definition) ? definition : definition.createAtom(input);
  const value = useAtom(atom);

  return [value, atom] as unknown as AtomStateFromDefinition<TDefinition>;
}
