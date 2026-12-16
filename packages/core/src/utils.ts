import isDevelopment from '#is-development';
import { xstateError } from './xstateError.ts';
import { isMachineSnapshot } from './State.ts';
import type { StateNode } from './StateNode.ts';
import { TARGETLESS_KEY, WILDCARD } from './constants.ts';
import type {
  AnyActor,
  AnyActorLogic,
  AnyEventObject,
  AnyInvokeDefinition,
  AnyMachineSnapshot,
  AnyStateMachine,
  AnyStateNode,
  AnyTransitionConfig,
  AnyTransitionConfigFunction,
  ErrorEvent,
  EventObject,
  MachineContext,
  Mapper,
  Observer,
  OutputArg,
  StateLike,
  StateValue
} from './types.ts';
import type { NonReducibleUnknown, SingleOrArray } from './typeUtils.ts';

export function noop(): void {}

export function fail(message: string): never {
  throw new Error(message);
}

export function isFn(value: unknown): value is (...args: any[]) => any {
  return typeof value === 'function';
}

export function isStr(value: unknown): value is string {
  return typeof value === 'string';
}

export function isObj(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null;
}

export function isPromise(value: unknown): value is PromiseLike<unknown> {
  return (
    (isObj(value) || isFn(value)) && isFn((value as { then?: unknown }).then)
  );
}

export function addSub<T>(set: Set<T>, item: T): { unsubscribe: () => void } {
  set.add(item);
  return { unsubscribe: () => void set.delete(item) };
}

/** @public */
export function matchesState(
  parentStateId: StateValue,
  childStateId: StateValue
): boolean {
  const parent = toStateValue(parentStateId);
  const child = toStateValue(childStateId);
  if (isStr(child)) {
    return isStr(parent) && child === parent;
  }
  if (isStr(parent)) {
    return Object.hasOwn(child, parent);
  }
  return Object.keys(parent).every(
    (k) => Object.hasOwn(child, k) && matchesState(parent[k]!, child[k]!)
  );
}

/**
 * @internal Throws when a user source name (action, guard, actor or delay)
 * enters the `xstate.` / `@xstate.` namespaces, which are reserved for
 * built-in events, effects and source keys.
 */
export function assertUnreservedSourceName(kind: string, name: string): void {
  if (name.startsWith('xstate.') || name.startsWith('@xstate.')) {
    throw new Error(
      isDevelopment
        ? `Invalid ${kind} name '${name}': the 'xstate.' and '@xstate.' prefixes are reserved for built-in names.`
        : xstateError(37, kind, name)
    );
  }
}

/** Whether a state key contains a `.` that is not escaped as `\\.`. */
export function hasUnescapedDot(key: string): boolean {
  for (let i = 0; i < key.length; i++) {
    if (key[i] === '\\') {
      i++;
    } else if (key[i] === '.') {
      return true;
    }
  }
  return false;
}

export function toStatePath(stateId: string | string[]): string[] {
  if (isArray(stateId)) {
    return stateId;
  }
  const result: string[] = [];
  let segment = '';
  for (let i = 0; i < stateId.length; i++) {
    const ch = stateId[i];
    if (ch === '\\') {
      segment += stateId[++i] === '.' ? '\\.' : stateId[i];
    } else if (ch === '.') {
      result.push(segment);
      segment = '';
    } else {
      segment += ch;
    }
  }
  result.push(segment);
  return result;
}

function toStateValue(stateValue: StateLike<any> | StateValue): StateValue {
  if (isMachineSnapshot(stateValue)) {
    return stateValue.value;
  }
  if (!isStr(stateValue)) {
    return stateValue as StateValue;
  }
  const path = toStatePath(stateValue);
  if (path.length === 1) {
    return path[0];
  }
  const value: StateValue = {};
  let marker = value;
  for (let i = 0; i < path.length - 1; i++) {
    const next: any = i === path.length - 2 ? path[i + 1] : {};
    defineOwnProperty(marker, path[i], next);
    marker = next;
  }
  return value;
}

/** @internal Define an own data property even for keys such as `__proto__`. */
export function defineOwnProperty(
  target: object,
  key: string,
  value: unknown
): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true
  });
}

export function mapValues<P, O extends Record<string, unknown>>(
  collection: O,
  iteratee: (item: O[keyof O], key: keyof O, collection: O, i: number) => P
): { [key in keyof O]: P };
export function mapValues(
  collection: Record<string, unknown>,
  iteratee: (
    item: unknown,
    key: string,
    collection: Record<string, unknown>,
    i: number
  ) => unknown
) {
  const result: Record<string, unknown> = {};

  const collectionKeys = Object.keys(collection);
  for (let i = 0; i < collectionKeys.length; i++) {
    const key = collectionKeys[i];
    const value = iteratee(collection[key], key, collection, i);
    if (key === '__proto__') {
      defineOwnProperty(result, key, value);
    } else {
      result[key] = value;
    }
  }

  return result;
}

export function toArray<T>(value: readonly T[] | T | undefined): readonly T[] {
  return value === undefined ? [] : isArray(value) ? value : [value];
}

export function resolveOutput<
  TContext extends MachineContext,
  TExpressionEvent extends EventObject
>(
  mapper:
    | Mapper<TContext, TExpressionEvent, unknown, EventObject>
    | NonReducibleUnknown,
  context: TContext,
  event: TExpressionEvent,
  self: AnyActor,
  input?: Record<string, unknown>
): unknown {
  if (typeof mapper === 'function') {
    const outputMapper = mapper as Mapper<
      TContext,
      TExpressionEvent,
      unknown,
      EventObject
    >;
    const args = {
      context,
      event,
      output: getEventOutput(event),
      self,
      input
    } as unknown as Parameters<typeof outputMapper>[0];

    return outputMapper(args);
  }

  if (
    isDevelopment &&
    !!mapper &&
    typeof mapper === 'object' &&
    Object.values(mapper).some((val) => typeof val === 'function')
  ) {
    console.warn(
      `Dynamically mapping values to individual properties is deprecated. Use a single function that returns the mapped object instead.\nFound object containing properties whose values are possibly mapping functions: ${Object.entries(
        mapper
      )
        .filter(([, value]) => typeof value === 'function')
        .map(
          ([key, value]) =>
            `\n - ${key}: ${(value as () => any)
              .toString()
              .replace(/\n\s*/g, '')}`
        )
        .join('')}`
    );
  }

  return mapper;
}

export function getEventOutput<TEvent extends EventObject>(
  event: TEvent
): OutputArg<TEvent>['output'] {
  return (
    event.type === 'xstate.done.actor' || event.type === 'xstate.done.state'
      ? (event as unknown as EventObject & { output: unknown }).output
      : undefined
  ) as OutputArg<TEvent>['output'];
}

function isArray(value: any): value is readonly any[] {
  return Array.isArray(value);
}

export function isErrorEvent(event: AnyEventObject): event is ErrorEvent {
  return event.type.startsWith('xstate.error.');
}

/**
 * Normalizes authored transitions to config objects. A bare string target is
 * rejected (the types and `machineFromJSON` reject it too): `name` and
 * `stateId` locate it in the error.
 */
export function toTransitionConfigArray(
  configLike: SingleOrArray<AnyTransitionConfig | AnyTransitionConfigFunction>,
  name: string,
  stateId: string
): Array<AnyTransitionConfig> {
  return (isArray(configLike) ? configLike : [configLike]).map(
    (transitionLike) => {
      if (isStr(transitionLike)) {
        fail(
          isDevelopment
            ? `Transition for "${name}" in ${stateId ? `state "${stateId}"` : 'the root state'} is the string "${transitionLike}". Use { target: '${transitionLike}' }. The @xstate/codemod string-targets transform rewrites these.`
            : xstateError(38, name, stateId, transitionLike)
        );
      }
      return transitionLike === undefined
        ? { target: undefined }
        : isFn(transitionLike)
          ? { to: transitionLike }
          : transitionLike;
    }
  );
}

export function normalizeTarget<
  TContext extends MachineContext,
  TEvent extends EventObject
>(
  target: SingleOrArray<string | StateNode<TContext, TEvent>> | undefined
): ReadonlyArray<string | StateNode<TContext, TEvent>> | undefined {
  if (target === undefined || target === TARGETLESS_KEY) {
    return undefined;
  }
  return toArray(target);
}

/** @experimental Used by framework integrations; not part of the stable API. */
export function toObserver<T>(
  nextHandler?: Observer<T> | ((value: T) => void),
  errorHandler?: (error: any) => void,
  completionHandler?: () => void
): Observer<T> {
  const isObserver = typeof nextHandler === 'object';
  const self = isObserver ? nextHandler : undefined;

  return {
    next: (isObserver ? nextHandler.next : nextHandler)?.bind(self),
    error: (isObserver ? nextHandler.error : errorHandler)?.bind(self),
    complete: (isObserver ? nextHandler.complete : completionHandler)?.bind(
      self
    ),
    ...(isObserver && nextHandler.passive ? { passive: true } : {})
  };
}

/**
 * Names a machine in messages: `machine 'shop'`, or `the machine` when it
 * has no id.
 */
export function describeMachine(id: string): string {
  return id ? `machine '${id}'` : 'the machine';
}

/** The implicit id of an invoke: `<stateId>:<index>`, e.g. `loading:0`. */
export function createInvokeId(stateNodeId: string, index: number): string {
  return `${stateNodeId}:${index}`;
}

/** Whether `value` looks like an actor ref (as persisted context detects them). */
export function isActorRefLike(value: object): boolean {
  return 'sessionId' in value && 'send' in value && 'ref' in value;
}

/**
 * Resolves the logic of a persisted child that has no source key: an inline
 * invoke, identified by its id among the invoke definitions of the active
 * state nodes.
 */
export function resolveInvokedActorLogic(
  machine: AnyStateMachine,
  nodes: Iterable<AnyStateNode>,
  childId: string
): AnyActorLogic {
  const definitions: AnyInvokeDefinition[] = [];
  for (const node of nodes) {
    for (const definition of node.invoke) {
      if (definition.id === childId) {
        definitions.push(definition);
      }
    }
  }
  if (definitions.length !== 1) {
    throw new Error(
      isDevelopment
        ? `Unable to restore child actor '${childId}': it has no source key, and ${definitions.length ? 'several active states' : 'no active state'} of ${describeMachine(machine.id)} ${definitions.length ? 'invoke' : 'invokes'} it.`
        : xstateError(39, childId)
    );
  }
  const logic = definitions[0].logic;
  if (typeof logic === 'string') {
    const registered = machine.sources.actors[logic];
    if (!registered) {
      throw new Error(
        isDevelopment
          ? `Unable to restore child actor '${childId}': child source '${logic}' is not provided in ${describeMachine(machine.id)}.`
          : xstateError(29, childId, logic)
      );
    }
    return registered;
  }
  if (typeof logic === 'function') {
    throw new Error(
      isDevelopment
        ? `Unable to restore child actor '${childId}': its invoke resolves \`src\` with a function that returned inline logic. Register the logic in \`actors\` and return its key so the child persists by source key.`
        : xstateError(40, childId)
    );
  }
  return logic;
}

/**
 * Returns one event per transition of the active state nodes of `snapshot`,
 * including the internal events for invoked actors (`xstate.done.actor`,
 * `xstate.error.actor`) and delayed transitions (`xstate.after`). Graph
 * traversal sends these when the `events` option is not given.
 *
 * @public
 */
export function getAllOwnEvents(snapshot: AnyMachineSnapshot) {
  const events = snapshot.nodes.flatMap((stateNode) =>
    [...stateNode.transitions.values()].flatMap((transitions) =>
      transitions.map((transition) => {
        const event: AnyEventObject = {
          type: transition.eventType,
          ...transition.matches
        };
        if (
          'actorId' in event &&
          (event.type === 'xstate.done.actor' ||
            event.type === 'xstate.error.actor' ||
            event.type === 'xstate.snapshot.actor' ||
            event.type === 'xstate.timeout.actor')
        ) {
          event.sessionId = snapshot.children[event.actorId]?.sessionId;
        }
        return event;
      })
    )
  );
  return events.filter(
    (event, index) =>
      events.findIndex((candidate) => {
        const keys = Object.keys(event);
        return (
          keys.length === Object.keys(candidate).length &&
          keys.every((key) => Object.is(event[key], candidate[key]))
        );
      }) === index
  );
}

export function matchesEvent(
  event: EventObject,
  pattern: Record<string, unknown>
): boolean {
  return Object.entries(pattern).every(([key, value]) =>
    Object.is((event as AnyEventObject)[key], value)
  );
}

/**
 * Checks if an event type matches an event descriptor, supporting wildcards.
 * Event descriptors can be:
 *
 * - Exact matches: "event.type"
 * - Wildcard: "*"
 * - Partial matches: "event.*"
 *
 * @param eventType - The actual event type string
 * @param descriptor - The event descriptor to match against
 * @returns True if the event type matches the descriptor
 */
export function matchesEventDescriptor(
  eventType: string,
  descriptor: string
): boolean {
  if (descriptor === eventType || descriptor === WILDCARD) {
    return true;
  }
  if (!descriptor.endsWith('.*')) {
    return false;
  }
  if (isDevelopment && /.*\*.+/.test(descriptor)) {
    console.warn(
      `Wildcards can only be the last token of an event descriptor (e.g., "event.*") or the entire event descriptor ("*"). Check the "${descriptor}" event.`
    );
  }
  const pattern = descriptor.split('.');
  const tokens = eventType.split('.');
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] === '*') {
      const isLast = i === pattern.length - 1;
      if (isDevelopment && !isLast) {
        console.warn(
          `Infix wildcards in transition events are not allowed. Check the "${descriptor}" transition.`
        );
      }
      return isLast;
    }
    if (pattern[i] !== tokens[i]) {
      return false;
    }
  }
  return true;
}
