import {
  createReactiveSystem,
  type Link,
  type ReactiveNode,
  ReactiveFlags
} from './alien.ts';
import {
  AnyAtom,
  Atom,
  AtomConfig,
  AtomOptions,
  Observer,
  ReducerAtom,
  ReadonlyAtom,
  Subscription,
  SourceAtomConfig
} from './types.ts';

/** Returns `true` if `value` is an atom (has `get` and `subscribe` methods). */
export function isAtom(value: unknown): value is AnyAtom {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as any).get === 'function' &&
    typeof (value as any).subscribe === 'function'
  );
}

/**
 * Monomorphic reactive node shared by writable atoms, computed atoms,
 * and subscriptions so all graph traversals in `alien.ts` stay monomorphic.
 */
class SignalNode implements ReactiveNode {
  deps: Link | undefined;
  depsTail: Link | undefined;
  subs: Link | undefined;
  subsTail: Link | undefined;
  flags: ReactiveFlags;
  /** Current snapshot (atoms) or target `SignalNode` (subscriptions). */
  _value: any;
  /** Getter function (computed atoms) or observer/callback (subscriptions). */
  _fn: any;
  /** Comparator function (atoms) or `isFn` boolean (subscriptions). */
  _compare: any;

  constructor(flags: ReactiveFlags, value: any, fn: any, compare: any) {
    this.deps = undefined;
    this.depsTail = undefined;
    this.subs = undefined;
    this.subsTail = undefined;
    this.flags = flags;
    this._value = value;
    this._fn = fn;
    this._compare = compare;
  }
}

interface ObservedMeta {
  observers: number;
  observedDeps: Set<SignalNode> | undefined;
  activate: (() => void) | undefined;
  deactivate: (() => void) | undefined;
}

// Observation follows live subscriptions, independently of cached dependency links.
// Stored in a side table allocated only when `createSourceAtom` is used, keeping
// `SignalNode` monomorphic and tree-shaking lifecycle reconciliation for ordinary atoms.
let observedMeta: WeakMap<SignalNode, ObservedMeta>;
let pendingObservedNodes: Set<SignalNode>;
let pendingSources: Set<SignalNode>;
let hasPendingSources = false;
let operationDepth = 0;
let settlingSources = false;
let observeNode: typeof observe | undefined;
let scheduleObservedNode: ((node: SignalNode) => void) | undefined;
let settleObservedGraph: (() => void) | undefined;

function getObservedMeta(node: SignalNode): ObservedMeta {
  let meta = observedMeta.get(node);
  if (meta === undefined) {
    meta = {
      observers: 0,
      observedDeps: undefined,
      activate: undefined,
      deactivate: undefined
    };
    observedMeta.set(node, meta);
  }
  return meta;
}

function observe(node: SignalNode, change: number): void {
  const meta = getObservedMeta(node);
  meta.observers += change;
  pendingObservedNodes.add(node);
}

function settleSources(): void {
  if (operationDepth || settlingSources) {
    return;
  }
  settlingSources = true;
  let didThrow = false;
  let firstError: unknown;
  const failedSources = new Set<SignalNode>();
  try {
    while (pendingObservedNodes.size || pendingSources.size) {
      // Reconcile the entire changed graph before starting or stopping resources.
      for (const node of pendingObservedNodes) {
        pendingObservedNodes.delete(node);
        const meta = getObservedMeta(node);
        const previous = meta.observedDeps;
        const next = new Set<SignalNode>();
        if (meta.observers) {
          for (let link = node.deps; link; link = link.nextDep) {
            next.add(link.dep as SignalNode);
          }
        }
        meta.observedDeps = next.size ? next : undefined;
        for (const dep of previous ?? []) {
          if (!next.has(dep)) {
            observe(dep, -1);
          }
        }
        for (const dep of next) {
          if (!previous?.has(dep)) {
            observe(dep, 1);
          }
        }
        if (meta.activate) {
          pendingSources.add(node);
        }
      }
      const node = pendingSources.values().next().value;
      if (node) {
        pendingSources.delete(node);
        const meta = getObservedMeta(node);
        if (failedSources.has(node) && meta.observers) {
          continue;
        }
        try {
          if (meta.observers) {
            meta.activate!();
          } else {
            meta.deactivate!();
          }
        } catch (error) {
          if (meta.observers) {
            failedSources.add(node);
          }
          if (!didThrow) {
            didThrow = true;
            firstError = error;
          }
        }
      }
    }
  } finally {
    // Keep live failures eligible for the next operation, never this pass.
    for (const node of failedSources) {
      if (getObservedMeta(node).observers) {
        pendingSources.add(node);
      }
    }
    hasPendingSources =
      pendingSources.size > 0 || pendingObservedNodes.size > 0;
    settlingSources = false;
  }
  if (didThrow) {
    throw firstError;
  }
}

// Hold depth even before any source exists: user code can create the first one.
function endOperation(): void {
  if (!--operationDepth && settleObservedGraph !== undefined) {
    settleObservedGraph();
  }
}

function atomOperation<T>(fn: () => T): T {
  ++operationDepth;
  try {
    return fn();
  } finally {
    endOperation();
  }
}

const queuedEffects: (SignalNode | undefined)[] = [];
let cycle = 0;
const { link, unlink, propagateRoot, checkDirty, shallowPropagate } =
  createReactiveSystem({
    update: updateComputed,
    getRefreshCount: () => refreshCount,
    notify(effect: SignalNode): void {
      queuedEffects[queuedEffectsLength++] = effect;
      effect.flags &= ~ReactiveFlags.Watching;
    },
    unwatched(atom: SignalNode): void {
      if (atom.depsTail !== undefined) {
        atom.depsTail = undefined;
        atom.flags = ReactiveFlags.Mutable | ReactiveFlags.Dirty;
        purgeDeps(atom);
      }
    }
  });

let notifyIndex = 0;
let queuedEffectsLength = 0;
let activeSub: SignalNode | undefined;
const UNINITIALIZED: any = Symbol();
let evaluationDepth = 0;
// An unobserved source refreshes once per outermost evaluation, so evaluating
// again always ends, even if every snapshot is different.
let evaluationId = 0;
let refreshCount = 0;
let evaluationRefreshCount = 0;

function startEvaluation(): void {
  ++operationDepth;
  if (!evaluationDepth++) {
    ++evaluationId;
    evaluationRefreshCount = refreshCount;
  }
}

/**
 * Whether a dependency of `node` changed, clears `Pending` if not. Checks again
 * when a source refreshed during the check, because that can change a
 * dependency that was already checked.
 */
function isOutdated(node: SignalNode): boolean {
  while (!(node.flags & ReactiveFlags.Dirty)) {
    const previousRefreshCount = refreshCount;
    if (checkDirty(node.deps!, node)) {
      break;
    }
    if (refreshCount === previousRefreshCount) {
      node.flags &= ~ReactiveFlags.Pending;
      return false;
    }
  }
  return true;
}

/** Like `isOutdated`, but evaluates `atom` again next time if the check throws. */
function isOutdatedAfterRun(atom: SignalNode, oldValue: unknown): boolean {
  let settled = false;
  try {
    const outdated = isOutdated(atom);
    settled = true;
    return outdated;
  } finally {
    if (!settled) {
      atom._value = oldValue;
      atom.flags |= ReactiveFlags.Dirty;
    }
  }
}

function updateComputed(atom: SignalNode): boolean {
  const oldValue = atom._value;
  const prevSub = activeSub;
  let previousRefreshCount: number;
  let changed: boolean;
  let didThrow: boolean;
  let error: unknown;
  // Runs again when a source that refreshed in the getter changed what it
  // already read. Every source can ask for that once, so this must not recurse.
  do {
    previousRefreshCount = refreshCount;
    atom._value = oldValue;
    changed = didThrow = false;
    activeSub = atom;
    ++cycle;
    atom.depsTail = undefined;
    atom.flags = ReactiveFlags.Mutable | ReactiveFlags.RecursedCheck;
    try {
      // Call user callbacks through locals so `this` stays undefined.
      const getter: (prev?: any) => any = atom._fn;
      const compare: ((a: any, b: any) => boolean) | undefined = atom._compare;
      const newValue = getter(
        oldValue === UNINITIALIZED ? undefined : oldValue
      );
      if (
        oldValue === UNINITIALIZED ||
        (compare === undefined
          ? !Object.is(oldValue, newValue)
          : !compare(oldValue, newValue))
      ) {
        atom._value = newValue;
        changed = true;
      }
    } catch (err) {
      didThrow = true;
      error = err;
    } finally {
      activeSub = prevSub;
      atom.flags &= ~ReactiveFlags.RecursedCheck;
      if (
        atom._value === UNINITIALIZED ||
        // Without observers nothing else evaluates an atom again that failed
        // while a source refreshed.
        (didThrow &&
          refreshCount !== evaluationRefreshCount &&
          !observedMeta.get(atom)?.observers)
      ) {
        atom.flags |= ReactiveFlags.Dirty;
      }
      const depsTail = (atom as ReactiveNode).depsTail;
      if (
        depsTail !== undefined
          ? depsTail.nextDep !== undefined
          : atom.deps !== undefined
      ) {
        purgeDeps(atom);
      } else if (scheduleObservedNode !== undefined) {
        scheduleObservedNode(atom);
      }
    }
  } while (
    refreshCount !== previousRefreshCount &&
    atom.flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending) &&
    isOutdatedAfterRun(atom, oldValue)
  );
  if (didThrow) {
    throw error;
  }
  return changed;
}

function purgeDeps(sub: SignalNode): void {
  const depsTail = sub.depsTail;
  let dep = depsTail !== undefined ? depsTail.nextDep : sub.deps;
  while (dep !== undefined) {
    dep = unlink(dep, sub);
  }
  if (scheduleObservedNode !== undefined) {
    scheduleObservedNode(sub);
  }
}

function reconcileComputedInner(atom: SignalNode): void {
  if (isOutdated(atom) && updateComputed(atom)) {
    const subs = atom.subs;
    if (subs !== undefined) {
      shallowPropagate(subs);
    }
  }
}

function reconcileComputed(atom: SignalNode, isRecheck?: boolean): void {
  startEvaluation();
  try {
    reconcileComputedInner(atom);
  } finally {
    endReconcile(atom, isRecheck);
  }
}

/** Notifies subscribers of sources that refreshed during the evaluation. */
function endReconcile(atom: SignalNode, isRecheck?: boolean): void {
  --evaluationDepth;
  try {
    if (queuedEffectsLength > 0 && !notifyIndex && !evaluationDepth) {
      flush();
      // A listener can change what `atom` read. Check only once, so a listener
      // that always changes it cannot loop forever.
      if (
        !isRecheck &&
        atom.flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending)
      ) {
        reconcileComputed(atom, true);
      }
    }
  } finally {
    endOperation();
  }
}

function notifySubscription(sub: SignalNode): void {
  const flags = sub.flags;
  if (flags === ReactiveFlags.None) {
    return;
  }
  let outdated = !!(flags & ReactiveFlags.Dirty);
  if (!outdated && flags & ReactiveFlags.Pending) {
    startEvaluation();
    try {
      outdated = isOutdated(sub);
    } finally {
      --evaluationDepth;
      endOperation();
    }
  }
  if (outdated) {
    const atom = sub._value as SignalNode;
    const prevSub = activeSub;
    activeSub = undefined;
    sub.flags = ReactiveFlags.Watching | ReactiveFlags.RecursedCheck;
    try {
      if (atom.flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending)) {
        reconcileComputed(atom);
      }
      if (sub._compare) {
        const listener: (value: any) => void = sub._fn;
        listener(atom._value);
      } else {
        (sub._fn as Observer<any>).next?.(atom._value);
      }
      if (
        sub.flags !== ReactiveFlags.None &&
        atom.flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending)
      ) {
        reconcileComputed(atom);
      }
    } finally {
      activeSub = prevSub;
      if (sub.flags !== ReactiveFlags.None) {
        sub.flags &= ~ReactiveFlags.RecursedCheck;
        if (observeNode !== undefined && !observedMeta.get(sub)?.observers) {
          observeNode(sub, 1);
        }
      }
    }
  } else {
    sub.flags = ReactiveFlags.Watching;
  }
}

function stopSubscription(sub: SignalNode): void {
  if (sub.flags === ReactiveFlags.None) {
    return;
  }
  if (observeNode !== undefined && observedMeta.get(sub)?.observers) {
    observeNode(sub, -1);
  }
  sub.flags = ReactiveFlags.None;
  sub.depsTail = undefined;
  purgeDeps(sub);
}

function flush(): void {
  let didThrow = false;
  let firstError: unknown;
  try {
    while (notifyIndex < queuedEffectsLength) {
      const effect = queuedEffects[notifyIndex]!;
      queuedEffects[notifyIndex++] = undefined;
      try {
        notifySubscription(effect);
      } catch (error) {
        if (effect.flags !== ReactiveFlags.None) {
          effect.flags |= ReactiveFlags.Watching | ReactiveFlags.Recursed;
        }
        if (!didThrow) {
          didThrow = true;
          firstError = error;
        }
      }
    }
  } finally {
    notifyIndex = 0;
    queuedEffectsLength = 0;
  }
  if (didThrow) {
    throw firstError;
  }
}

/** The current state of an async atom. */
export type AsyncAtomState<Data, Error = unknown> =
  | { status: 'pending' }
  | { status: 'done'; data: Data }
  | { status: 'error'; error: Error };

/** Options passed to an async atom getter. */
export interface AsyncAtomOptions {
  /** Signal aborted when the async atom recomputes before this run settles. */
  signal: AbortSignal;
}

function notifySubscribers(subs: Link, shouldFlush = true): void {
  ++operationDepth;
  try {
    propagateRoot(subs);
    if (shouldFlush && queuedEffectsLength > 0) {
      flush();
    }
  } finally {
    endOperation();
  }
}

function updateNodeSnapshot<T>(
  node: SignalNode,
  nextValue: T,
  compare: (previous: T, next: T) => boolean = Object.is,
  shouldFlush?: boolean
): boolean {
  // Settling changes the value without recollecting the getter's dependencies.
  if (compare(node._value, nextValue)) {
    return false;
  }
  node._value = nextValue;
  const subs = node.subs;
  if (subs !== undefined) {
    notifySubscribers(subs, shouldFlush);
  }
  return true;
}

function stopAndSettle(sub: SignalNode): void {
  ++operationDepth;
  try {
    stopSubscription(sub);
  } finally {
    endOperation();
  }
}

function subscribeNode<T>(
  node: SignalNode,
  get: () => T,
  observerOrFn: Observer<T> | ((value: T) => void)
): Subscription {
  const sub = new SignalNode(
    ReactiveFlags.Watching | ReactiveFlags.RecursedCheck,
    node,
    observerOrFn,
    typeof observerOrFn === 'function'
  );
  const attach = () => {
    const prevSub = activeSub;
    activeSub = sub;
    ++cycle;
    try {
      get();
    } finally {
      activeSub = prevSub;
    }
    sub.flags = ReactiveFlags.Watching;
    if (observeNode !== undefined) {
      observeNode(sub, 1);
      scheduleObservedNode!(sub);
    }
  };
  try {
    ++operationDepth;
    try {
      attach();
    } finally {
      endOperation();
    }
  } catch (error) {
    stopAndSettle(sub);
    throw error;
  }

  return {
    unsubscribe: () => stopAndSettle(sub)
  };
}

function createComputedAtomInternal<T>(
  getter: (prev?: T) => T,
  compare: ((previous: T, next: T) => boolean) | undefined
): { node: SignalNode; atom: ReadonlyAtom<T> } {
  const node = new SignalNode(
    ReactiveFlags.Mutable | ReactiveFlags.Dirty,
    UNINITIALIZED,
    getter,
    compare === Object.is ? undefined : compare
  );
  const get = (): T => {
    if (node.flags & (ReactiveFlags.Dirty | ReactiveFlags.Pending)) {
      reconcileComputed(node);
    }
    if (activeSub !== undefined) {
      link(node, activeSub, cycle);
    }
    const snapshot = node._value;
    if (hasPendingSources && !operationDepth) {
      settleObservedGraph!();
    }
    return snapshot;
  };
  return {
    node,
    atom: {
      get,
      subscribe: (observerOrFn) => subscribeNode(node, get, observerOrFn)
    }
  };
}

/**
 * Creates a read-only atom whose value is loaded from an async getter.
 *
 * The getter receives an `AbortSignal`; when the async atom recomputes, the
 * previous signal is aborted and stale resolutions are ignored.
 */
export function createAsyncAtom<T>(
  getValue: (options: AsyncAtomOptions) => Promise<T>,
  options?: AtomOptions<AsyncAtomState<T>>
): ReadonlyAtom<AsyncAtomState<T>> {
  let currentController: AbortController | undefined;
  let currentRunId = 0;

  const { node, atom } = createComputedAtomInternal<AsyncAtomState<T>>(() => {
    currentController?.abort();

    const controller = new AbortController();
    const runId = ++currentRunId;
    currentController = controller;

    const reportError = (error: unknown) => {
      if (runId !== currentRunId || controller.signal.aborted) {
        return;
      }
      const errorState: AsyncAtomState<T> = {
        status: 'error',
        error: error as Error
      };
      try {
        updateNodeSnapshot(node, errorState, options?.compare);
      } catch {
        // Error delivery must not create another discarded rejection. If the
        // comparator failed before publication, publish without it once.
        if (
          runId === currentRunId &&
          !controller.signal.aborted &&
          node._value !== errorState
        ) {
          try {
            updateNodeSnapshot(node, errorState);
          } catch {
            // The error snapshot is committed before notifying observers.
          }
        }
      }
    };

    getValue({ signal: controller.signal })
      .then((data) => {
        if (runId !== currentRunId || controller.signal.aborted) {
          return;
        }
        updateNodeSnapshot(node, { status: 'done', data }, options?.compare);
      }, reportError)
      .catch(reportError);

    return { status: 'pending' } satisfies AsyncAtomState<T>;
  }, options?.compare ?? Object.is);

  return atom;
}

function setSlow<T>(
  node: SignalNode,
  compare: (previous: T, next: T) => boolean,
  valueOrFn: T | ((prev: T) => T)
): void {
  const apply = () => {
    const oldValue = node._value;
    const prevSub = activeSub;
    activeSub = undefined;
    let newValue: T;
    let changed: boolean;
    try {
      newValue =
        typeof valueOrFn === 'function'
          ? (valueOrFn as (snapshot: T) => T)(oldValue)
          : valueOrFn;
      changed = !compare(oldValue, newValue);
    } finally {
      activeSub = prevSub;
    }
    if (changed) {
      node._value = newValue;
      const subs = node.subs;
      if (subs !== undefined) {
        notifySubscribers(subs);
      }
    }
  };

  ++operationDepth;
  try {
    apply();
  } finally {
    endOperation();
  }
}

/**
 * Creates an atom.
 *
 * Pass a value for a writable atom or a getter for a computed read-only atom.
 */
export function createAtom<T>(
  getValue: (prev?: T) => T,
  options?: AtomOptions<T>
): ReadonlyAtom<T>;
export function createAtom<T>(
  initialValue: T,
  options?: AtomOptions<T>
): Atom<T>;
export function createAtom<T>(
  valueOrFn: T | ((prev?: T) => T),
  optionsOrInput?: AtomOptions<T>
): Atom<T> | ReadonlyAtom<T> {
  const compare = optionsOrInput?.compare ?? Object.is;

  if (typeof valueOrFn === 'function') {
    return createComputedAtomInternal(valueOrFn as (prev?: T) => T, compare)
      .atom;
  }

  const node = new SignalNode(
    ReactiveFlags.Mutable,
    valueOrFn,
    undefined,
    compare
  );
  const isDefaultCompare = compare === Object.is;
  const get = (): T => {
    if (activeSub !== undefined) {
      link(node, activeSub, cycle);
    }
    return node._value;
  };

  return {
    get,
    subscribe: (observerOrFn) => subscribeNode(node, get, observerOrFn),
    set(valueOrFn: T | ((prev: T) => T)): void {
      if (typeof valueOrFn !== 'function' && isDefaultCompare) {
        const oldValue = node._value;
        if (!Object.is(oldValue, valueOrFn)) {
          node._value = valueOrFn;
          const subs = node.subs;
          if (subs !== undefined) {
            notifySubscribers(subs);
          }
        }
        if (hasPendingSources && !operationDepth) {
          settleObservedGraph!();
        }
        return;
      }
      setSlow(node, compare, valueOrFn);
    }
  };
}

/**
 * Creates a read-only atom backed by an external snapshot source.
 *
 * The listener is shared by direct and derived subscriptions. Plain reads do
 * not subscribe; the last consumer leaving synchronously releases the listener.
 */
export function createSourceAtom<T>(
  source: SourceAtomConfig<T>,
  options?: AtomOptions<T>
): ReadonlyAtom<T> {
  observedMeta ??= new WeakMap();
  pendingObservedNodes ??= new Set();
  pendingSources ??= new Set();
  observeNode = observe;
  scheduleObservedNode = (node) => {
    const meta = observedMeta.get(node);
    if (meta !== undefined && (meta.observers || meta.observedDeps)) {
      pendingObservedNodes.add(node);
    }
  };
  settleObservedGraph = settleSources;

  const compare = options?.compare ?? Object.is;
  const node = new SignalNode(
    ReactiveFlags.Mutable,
    undefined,
    undefined,
    compare
  );
  let initialized = false;
  let lastEvaluationId = 0;
  let currentRun: object | undefined;
  let subscription: Subscription | undefined;

  const readSnapshot = (): T => {
    const previous = activeSub;
    activeSub = undefined;
    try {
      return source.getSnapshot();
    } finally {
      activeSub = previous;
    }
  };
  const refresh = (shouldFlush?: boolean): boolean => {
    const value = readSnapshot();
    if (!initialized) {
      initialized = true;
      node._value = value;
      return false;
    }
    return updateNodeSnapshot(node, value, options?.compare, shouldFlush);
  };

  const get = (): T =>
    atomOperation(() => {
      if (!currentRun) {
        if (activeSub === undefined || !evaluationDepth) {
          refresh();
        } else if (lastEvaluationId !== evaluationId) {
          // Notify after the evaluation, when the atoms are up to date.
          if (refresh(false)) {
            ++refreshCount;
          }
          lastEvaluationId = evaluationId;
        }
      }
      if (activeSub !== undefined) {
        link(node, activeSub, cycle);
      }
      return node._value;
    });

  const meta = getObservedMeta(node);
  meta.activate = () => {
    if (currentRun) {
      return;
    }
    const run = {};
    currentRun = run;
    let subscribing = true;
    const previous = activeSub;
    activeSub = undefined;
    try {
      // Attach before reading, so changes during registration cannot be lost.
      const result = source.subscribe(() => {
        if (currentRun === run && !subscribing) {
          atomOperation(refresh);
        }
      });
      subscription =
        typeof result === 'function' ? { unsubscribe: result } : result;
      subscribing = false;
      refresh();
    } catch (error) {
      currentRun = undefined;
      const release = subscription;
      subscription = undefined;
      release?.unsubscribe();
      throw error;
    } finally {
      activeSub = previous;
    }
  };
  meta.deactivate = () => {
    currentRun = undefined;
    const release = subscription;
    subscription = undefined;
    release?.unsubscribe();
  };

  return {
    get,
    subscribe: (observerOrFn) => subscribeNode(node, get, observerOrFn)
  };
}

/**
 * Creates an inert atom config that can be instantiated later.
 *
 * Useful for framework hooks that need to create a stable local atom from
 * component input.
 */
export function createAtomConfig<T, TInput>(
  getInitialValue: (input: TInput) => T,
  options?: AtomOptions<T>
): AtomConfig<T, TInput>;
export function createAtomConfig<T>(
  initialValue: T,
  options?: AtomOptions<T>
): AtomConfig<T, undefined>;
export function createAtomConfig<T, TInput>(
  initialValueOrFn: T | ((input: TInput) => T),
  options?: AtomOptions<T>
): AtomConfig<T, TInput | undefined> {
  return {
    createAtom(input?: TInput) {
      const initialValue =
        typeof initialValueOrFn === 'function'
          ? (initialValueOrFn as (input: TInput) => T)(input as TInput)
          : initialValueOrFn;

      return createAtom(initialValue, options);
    }
  };
}

/** Creates an atom whose updates are handled by a reducer function. */
export function createReducerAtom<TState, TEvent>(
  initialValue: TState,
  reducer: (state: TState, event: TEvent) => TState,
  options?: AtomOptions<TState>
): ReducerAtom<TState, TEvent> {
  const atom = createAtom(initialValue, options);

  return {
    get: atom.get,
    subscribe: atom.subscribe,
    send(event) {
      const prevSub = activeSub;
      activeSub = undefined;
      let nextState: TState;
      try {
        nextState = reducer(atom.get(), event);
      } finally {
        activeSub = prevSub;
      }
      atom.set(nextState);
    }
  };
}
