import { reject } from './rejections.ts';
import { diagnoseRemovedSystemId } from './devDiagnostics.ts';
import { cloneJSON } from './serialize';
import {
  AnyActorLogic,
  AnyEventObject,
  AnyStateMachine,
  AnyStateNode,
  MachineContext,
  MetaObject
} from './types';
import { createMachineFromCompiledConfig } from './createMachine';
import type { AnyMachineSchemas } from './types.v6';
import type { ActorLogicValidator } from './validation.types';
import { parseDelayToMilliseconds } from './delay';
import { assertUnreservedSourceName, mapValues, toArray } from './utils';

function delayToMs(delay: string | number): number {
  // Preserve the numeric fallback for saved delay values.
  const parsedDelay = parseDelayToMilliseconds(delay, false);
  if (parsedDelay !== undefined) return parsedDelay;
  if (typeof delay !== 'string') return delay;
  if (/^P/i.test(delay.trim())) {
    throw new Error(`Invalid delay "${delay}": expected a finite ISO duration`);
  }
  return parseFloat(delay) || 0;
}

interface RaiseJSON {
  type: '@xstate.raise';
  event: AnyEventObject;
  id?: string;
  delay?: number;
}

interface CancelJSON {
  type: '@xstate.cancel';
  id: string;
}

interface LogJSON {
  type: '@xstate.log';
  args: any[];
}

interface EmitJSON {
  type: '@xstate.emit';
  event: AnyEventObject;
}

interface AssignJSON {
  type: '@xstate.assign';
  context: MachineContext;
}

type BuiltInActionJSON =
  | RaiseJSON
  | CancelJSON
  | LogJSON
  | EmitJSON
  | AssignJSON;

interface CustomActionJSON {
  type: string;
  params?: unknown;
}

/** @public */
export type ActionJSON =
  | CustomActionJSON
  | BuiltInActionJSON
  | ExpressionJSON
  | CodeJSON;

/** @public */
export interface GuardJSON {
  type: string;
  params?: unknown;
}

interface ExpressionJSON {
  '@expr': string;
  '@lang'?: string;
}

interface CodeJSON {
  '@code': string;
  '@lang'?: string;
}

type ResolvableJSON = ExpressionJSON | CodeJSON;
type ConditionJSON = GuardJSON | ResolvableJSON;

interface ChoiceBranchJSON {
  when?: ConditionJSON;
  target: string | string[];
  context?: MachineContext;
  input?: unknown;
  description?: string;
  reenter?: boolean;
  meta?: MetaObject;
}

/** @public */
export interface InvokeJSON {
  id?: string;
  registryKey?: string;
  src: string;
  input?: unknown;
  onDone?: TransitionConfigJSON | TransitionConfigJSON[];
  onError?: TransitionConfigJSON | TransitionConfigJSON[];
  onSnapshot?: TransitionConfigJSON | TransitionConfigJSON[];
  onRejection?: TransitionConfigJSON | TransitionConfigJSON[];
  timeout?: number | string | ResolvableJSON;
  onTimeout?: TransitionConfigJSON | TransitionConfigJSON[];
}

/** @public */
interface AcceptedTransitionJSON {
  reject?: never;
  target?: string | string[];
  matches?: Record<string, unknown>;
  context?: MachineContext;
  guard?: ConditionJSON;
  description?: string;
  reenter?: boolean;
  meta?: MetaObject;
  input?: unknown;
}

/** @public */
export type TransitionJSON =
  | (AcceptedTransitionJSON &
      (
        | { to: ResolvableJSON; actions?: never }
        | { to?: never; actions?: ActionJSON[] }
      ))
  | {
      reject: readonly [AnyEventObject, ...AnyEventObject[]];
      matches?: Record<string, unknown>;
      guard?: ConditionJSON;
      description?: string;
      meta?: MetaObject;
      target?: never;
      to?: never;
      context?: never;
      actions?: never;
      input?: never;
      reenter?: never;
    };

type TransitionConfigJSON = TransitionJSON | ResolvableJSON;

/** @public */
export interface StateNodeJSON {
  id?: string;
  key?: string;
  type?:
    | 'atomic'
    | 'compound'
    | 'parallel'
    | 'final'
    | 'history'
    | 'choice'
    | 'fork'
    | 'join';
  initial?: string;
  states?: Record<string, StateNodeJSON>;
  on?: Record<string, TransitionConfigJSON | TransitionConfigJSON[]>;
  onDone?: TransitionConfigJSON | TransitionConfigJSON[];
  onError?: TransitionConfigJSON | TransitionConfigJSON[];
  after?: Record<string, TransitionConfigJSON | TransitionConfigJSON[]>;
  always?: TransitionConfigJSON | TransitionConfigJSON[];
  choice?: ChoiceBranchJSON[] | ResolvableJSON;
  route?:
    | {
        description?: string;
        reenter?: boolean;
        meta?: MetaObject;
        guard?: string;
        input?: Record<string, unknown>;
      }
    | ResolvableJSON;
  invoke?: InvokeJSON | InvokeJSON[];
  entry?: ActionJSON | ActionJSON[];
  exit?: ActionJSON | ActionJSON[];
  meta?: MetaObject;
  description?: string;
  tags?: string[];
  input?: unknown;
  timeout?: number | string | ResolvableJSON;
  onTimeout?: TransitionConfigJSON | TransitionConfigJSON[];
  history?: 'shallow' | 'deep';
  target?: string | [string, ...string[]];
  output?: unknown;
  context?: Record<string, unknown>;
}

/**
 * A JSON machine definition. A definition with a `version` must also have an
 * `id`: persisted snapshots record the machine's `{ id, version }`.
 *
 * @public
 */
export type MachineJSON = MachineJSONDefinition &
  ({ id: string; version: string } | { version?: undefined });

interface MachineJSONDefinition extends StateNodeJSON {
  '@exprLang'?: string;
  /** `maxIterations: null` means unbounded, like `Infinity`. */
  options?: { maxIterations?: number | null };
  actions?: Record<string, ActionJSON | ActionJSON[]>;
  guards?: Record<string, { when: ConditionJSON }>;
  actors?: Record<string, unknown>;
  delays?: Record<
    string,
    number | string | { duration: number | string | ResolvableJSON }
  >;
  schemas?: Record<string, unknown>;
  /**
   * Event types that only the machine itself (and its children) may send;
   * external senders are rejected with reason `internalEvent`.
   */
  internalEvents?: string[];
}

type EvaluatorSlot =
  | 'context'
  | 'guard'
  | 'choice'
  | 'action'
  | 'actionParams'
  | 'transition'
  | 'input'
  | 'output'
  | 'delay'
  | 'transitionContext'
  | 'unknown';

type EvaluatorKind = 'expr' | 'code';

interface EvaluatorArgs {
  source: string;
  kind: EvaluatorKind;
  slot: EvaluatorSlot;
  scope: Record<string, unknown>;
  path: string;
}

interface MachineSources {
  actions?: Record<string, (...args: any[]) => unknown>;
  guards?: Record<string, (...args: any[]) => boolean>;
  actors?: Record<string, AnyActorLogic>;
  delays?: Record<string, number | ((...args: any[]) => number)>;
  evaluators?: Record<string, (args: EvaluatorArgs) => unknown>;
  /**
   * Runtime schemas (Standard Schema) for the revived machine. JSON `schemas`
   * in the definition are descriptive and are not used at runtime.
   */
  schemas?: AnyMachineSchemas;
  /**
   * Checks events and results against `schemas`, like `setup({ validator })`.
   */
  validator?: ActorLogicValidator;
}

type ProvidedSources = Required<Omit<MachineSources, 'schemas' | 'validator'>>;

function isExpression(value: unknown): value is ExpressionJSON {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as any)['@expr'] === 'string'
  );
}

function isCode(value: unknown): value is CodeJSON {
  return (
    !!value &&
    typeof value === 'object' &&
    typeof (value as any)['@code'] === 'string'
  );
}

function isResolvable(value: unknown): value is ResolvableJSON {
  return isExpression(value) || isCode(value);
}

function containsResolvable(value: unknown): boolean {
  return (
    isResolvable(value) ||
    (!!value &&
      typeof value === 'object' &&
      Object.values(value).some(containsResolvable))
  );
}

function isBuiltInActionType(type: string): boolean {
  return type.startsWith('@xstate.');
}

function toPath(parent: string, key: string | number): string {
  return typeof key === 'number' ? `${parent}[${key}]` : `${parent}.${key}`;
}

function extractSerializableDelays(
  delays: MachineJSON['delays'] | undefined
): Record<string, number> {
  const result: Record<string, number> = {};
  if (!delays) {
    return result;
  }
  for (const key of Object.keys(delays)) {
    const value = delays[key];
    if (typeof value === 'number') {
      result[key] = value;
    } else if (
      value &&
      typeof value === 'object' &&
      typeof value.duration === 'number'
    ) {
      result[key] = value.duration;
    }
  }
  return result;
}

/**
 * Looks up a named source by own key only, so names like `toString` or
 * `constructor` aren't found on `Object.prototype`.
 */
function getOwnSource<R extends Record<string, unknown>>(
  record: R | undefined,
  key: string
): R[string] | undefined {
  return record && Object.hasOwn(record, key)
    ? (record[key] as R[string])
    : undefined;
}

function mergeSources(
  json: MachineJSON,
  sources: MachineSources
): ProvidedSources {
  return {
    actions: sources.actions ?? {},
    guards: sources.guards ?? {},
    actors: sources.actors ?? {},
    delays: {
      ...extractSerializableDelays(json.delays),
      ...(sources.delays ?? {})
    },
    evaluators: sources.evaluators ?? {}
  };
}

function createExpressionResolver(
  expressionLanguage: string | undefined,
  sources: ProvidedSources
) {
  function getEvaluator(value: ResolvableJSON, path: string) {
    const lang = value['@lang'] ?? expressionLanguage;
    if (!lang) {
      throw new Error(`Missing @exprLang for expression at ${path}`);
    }
    const evaluator = getOwnSource(sources.evaluators, lang);
    if (!evaluator) {
      throw new Error(`Missing evaluator for @lang '${lang}' at ${path}`);
    }
    return evaluator;
  }

  function evaluateResolvable(
    value: ResolvableJSON,
    slot: EvaluatorSlot,
    scope: Record<string, unknown>,
    path: string
  ) {
    const evaluator = getEvaluator(value, path);
    const expression = isExpression(value);
    return evaluator({
      source: expression ? value['@expr'] : value['@code'],
      kind: expression ? 'expr' : 'code',
      slot,
      scope,
      path
    });
  }

  function resolveValue(
    value: unknown,
    slot: EvaluatorSlot,
    scope: Record<string, unknown>,
    path: string
  ): unknown {
    if (isResolvable(value)) {
      return evaluateResolvable(value, slot, scope, path);
    }
    if (Array.isArray(value)) {
      return value.map((item, index) =>
        resolveValue(item, slot, scope, toPath(path, index))
      );
    }
    if (!value || typeof value !== 'object') {
      return value;
    }
    return mapValues(value as Record<string, unknown>, (item, key) =>
      resolveValue(item, slot, scope, toPath(path, key))
    );
  }

  function makeScope(x: any, extra?: Record<string, unknown>) {
    return {
      context: x.context,
      event: x.event,
      input: x.input,
      self: x.self,
      children: x.children,
      params: x.params,
      // Named sources, so revived `@code` can call `guards.name(...)` and
      // `enq(actions.name)` like the code-authored function it came from.
      actions: x.actions,
      actors: x.actors,
      guards: x.guards,
      delays: x.delays,
      reject: x.reject,
      ...extra
    };
  }

  function getDurationConfig(value: unknown, path: string) {
    if (!isResolvable(value)) {
      return value;
    }
    return (args: any) =>
      delayToMs(
        resolveValue(value, 'delay', makeScope(args), path) as string | number
      );
  }

  function assertResolvable(value: unknown, path: string) {
    if (isResolvable(value)) {
      getEvaluator(value, path);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) =>
        assertResolvable(item, toPath(path, index))
      );
      return;
    }
    if (!value || typeof value !== 'object') {
      return;
    }
    for (const key of Object.keys(value)) {
      assertResolvable(
        (value as Record<string, unknown>)[key],
        toPath(path, key)
      );
    }
  }

  return {
    evaluateResolvable,
    resolveValue,
    makeScope,
    getDurationConfig,
    assertResolvable
  };
}

function validateChoiceConfig(choice: ChoiceBranchJSON[], path: string) {
  choice.forEach((branch, index) => {
    if (branch.when === undefined && index !== choice.length - 1) {
      throw new Error(
        `Choice fallback branch at ${path}[${index}] must be last.`
      );
    }
  });
}

const transitionJSONKeys = [
  'reject',
  'target',
  'to',
  'matches',
  'context',
  'actions',
  'guard',
  'description',
  'reenter',
  'meta',
  'input'
];

const stateNodeJSONKeys = [
  'id',
  'key',
  'type',
  'initial',
  'states',
  'on',
  'onDone',
  'onError',
  'after',
  'always',
  'choice',
  'route',
  'invoke',
  'entry',
  'exit',
  'meta',
  'description',
  'tags',
  'input',
  'timeout',
  'onTimeout',
  'history',
  'target',
  'output',
  'context'
];

const machineJSONOnlyKeys = [
  '@exprLang',
  'version',
  'options',
  'actions',
  'guards',
  'actors',
  'delays',
  'schemas',
  'internalEvents'
];

function assertKnownKeys(
  value: object,
  allowedKeys: readonly string[],
  path: string
) {
  for (const key of Object.keys(value)) {
    if (!allowedKeys.includes(key)) {
      throw new Error(`Unknown key "${key}" at ${path}`);
    }
  }
}

function assertMachineJSON(
  json: MachineJSON,
  resolvedSources: ProvidedSources,
  expressionResolver: ReturnType<typeof createExpressionResolver>
) {
  const { assertResolvable } = expressionResolver;
  const stateIdRefs: Array<{ stateId: string; path: string }> = [];

  function assertCondition(
    condition: ConditionJSON | undefined,
    path: string,
    stack: string[] = []
  ) {
    if (!condition) {
      return;
    }
    if (isResolvable(condition)) {
      assertResolvable(condition, path);
      return;
    }
    assertResolvable(condition.params, `${path}.params`);
    const declarativeGuard = getOwnSource(json.guards, condition.type);
    if (declarativeGuard) {
      if (stack.includes(condition.type)) {
        throw new Error(
          `Circular guard reference: ${stack.concat(condition.type).join(' -> ')}`
        );
      }
      assertCondition(
        declarativeGuard.when,
        `$.guards.${condition.type}.when`,
        stack.concat(condition.type)
      );
      return;
    }
    if (getOwnSource(resolvedSources.guards, condition.type)) {
      return;
    }
    const params = condition.params as Record<string, unknown> | undefined;
    if (condition.type === '@xstate.not') {
      if (!params?.guard) {
        throw new Error(`Missing guard at ${path}.params.guard`);
      }
      assertCondition(
        params.guard as ConditionJSON,
        `${path}.params.guard`,
        stack
      );
      return;
    }
    if (condition.type === '@xstate.stateIn') {
      if (typeof params?.stateId === 'string') {
        stateIdRefs.push({
          stateId: params.stateId,
          path: `${path}.params.stateId`
        });
      } else if (!isResolvable(params?.stateId)) {
        throw new Error(`Missing state ID at ${path}.params.stateId`);
      }
      return;
    }
    throw new Error(`Missing guard source "${condition.type}"`);
  }

  function assertAction(
    action: ActionJSON,
    path: string,
    stack: string[] = []
  ) {
    if (isResolvable(action)) {
      assertResolvable(action, path);
      return;
    }
    if (!action || typeof action.type !== 'string') {
      throw new Error(`Invalid action at ${path}`);
    }
    assertResolvable((action as CustomActionJSON).params, `${path}.params`);
    if (isBuiltInActionType(action.type)) {
      assertResolvable(action, path);
      return;
    }
    const definition = getOwnSource(json.actions, action.type);
    if (definition) {
      if (stack.includes(action.type)) {
        throw new Error(
          `Circular action reference: ${stack.concat(action.type).join(' -> ')}`
        );
      }
      const definitions = Array.isArray(definition) ? definition : [definition];
      definitions.forEach((item, index) =>
        assertAction(
          item,
          `${path}.actions.${action.type}${definitions.length > 1 ? `[${index}]` : ''}`,
          stack.concat(action.type)
        )
      );
      return;
    }
    if (!getOwnSource(resolvedSources.actions, action.type)) {
      throw new Error(`Missing action source "${action.type}"`);
    }
  }

  function assertActions(
    actions: ActionJSON | ActionJSON[] | undefined,
    path: string
  ) {
    toArray(actions).forEach((action, index) =>
      assertAction(action, `${path}[${index}]`)
    );
  }

  function assertTransition(
    transition: TransitionConfigJSON | TransitionConfigJSON[] | undefined,
    path: string
  ) {
    const transitions = Array.isArray(transition)
      ? transition
      : transition
        ? [transition]
        : [];
    transitions.forEach((t, index) => {
      const transitionPath = Array.isArray(transition)
        ? `${path}[${index}]`
        : path;
      if (isResolvable(t)) {
        assertResolvable(t, transitionPath);
        return;
      }
      if (!t || typeof t !== 'object') {
        throw new Error(
          typeof t === 'string'
            ? `Invalid transition at ${transitionPath}: use { "target": ${JSON.stringify(t)} } instead of a string`
            : `Invalid transition at ${transitionPath}`
        );
      }
      assertKnownKeys(t, transitionJSONKeys, transitionPath);
      if (t.reject !== undefined) {
        reject(t.reject);
        if (
          t.target !== undefined ||
          t.to !== undefined ||
          t.context !== undefined ||
          t.actions !== undefined ||
          t.input !== undefined ||
          t.reenter !== undefined
        ) {
          throw new Error(
            `Rejecting transition at ${transitionPath} cannot have target, to, context, actions, input, or reenter.`
          );
        }
        assertResolvable(t.reject, `${transitionPath}.reject`);
      }
      if (t.to !== undefined) {
        if (!isResolvable(t.to)) {
          throw new Error(
            `Invalid transition function at ${transitionPath}.to: expected an expression`
          );
        }
        if (t.actions !== undefined) {
          throw new Error(
            `Transition at ${transitionPath} cannot have both to and actions.`
          );
        }
        assertResolvable(t.to, `${transitionPath}.to`);
      }
      assertCondition(t.guard, `${transitionPath}.guard`);
      assertActions(t.actions, `${transitionPath}.actions`);
      assertResolvable(t.context, `${transitionPath}.context`);
      assertResolvable(t.input, `${transitionPath}.input`);
    });
  }

  function assertStateNode(node: StateNodeJSON, path: string) {
    assertKnownKeys(
      node,
      path === '$'
        ? [...stateNodeJSONKeys, ...machineJSONOnlyKeys]
        : stateNodeJSONKeys,
      path
    );
    if (
      (node.type === 'history' || node.history !== undefined) &&
      !(
        (typeof node.target === 'string' && node.target.trim().length > 0) ||
        (Array.isArray(node.target) &&
          node.target.length > 0 &&
          node.target.every((target) => target.trim().length > 0))
      )
    ) {
      throw new Error(
        `History state at ${path} must declare a non-empty target.`
      );
    }
    assertResolvable(node.context, `${path}.context`);
    assertResolvable(node.input, `${path}.input`);
    assertResolvable(node.output, `${path}.output`);
    assertResolvable(node.timeout, `${path}.timeout`);
    assertActions(node.entry, `${path}.entry`);
    assertActions(node.exit, `${path}.exit`);
    if (node.type === 'choice' && !node.choice) {
      throw new Error(`Choice state at ${path} must declare choice.`);
    }
    if (Array.isArray(node.choice)) {
      validateChoiceConfig(node.choice, `${path}.choice`);
    }
    if (node.type === 'choice') {
      if (Array.isArray(node.choice)) {
        node.choice.forEach((branch, index) => {
          assertCondition(branch.when, `${path}.choice[${index}].when`);
          assertResolvable(branch.context, `${path}.choice[${index}].context`);
          assertResolvable(branch.input, `${path}.choice[${index}].input`);
        });
      } else {
        assertResolvable(node.choice, `${path}.choice`);
      }
    }
    if (isResolvable(node.route)) {
      assertResolvable(node.route, `${path}.route`);
    }
    if (node.invoke) {
      const invokes = Array.isArray(node.invoke) ? node.invoke : [node.invoke];
      invokes.forEach((invoke, index) => {
        const invokePath = `${path}.invoke${Array.isArray(node.invoke) ? `[${index}]` : ''}`;
        if (!getOwnSource(resolvedSources.actors, invoke.src)) {
          throw new Error(`Missing actor source "${invoke.src}"`);
        }
        assertResolvable(invoke.input, `${invokePath}.input`);
        assertResolvable(invoke.timeout, `${invokePath}.timeout`);
        assertTransition(invoke.onDone, `${invokePath}.onDone`);
        assertTransition(invoke.onError, `${invokePath}.onError`);
        assertTransition(invoke.onSnapshot, `${invokePath}.onSnapshot`);
        assertTransition(invoke.onRejection, `${invokePath}.onRejection`);
        assertTransition(invoke.onTimeout, `${invokePath}.onTimeout`);
      });
    }
    if (node.on) {
      for (const descriptor of Object.keys(node.on)) {
        assertTransition(node.on[descriptor], `${path}.on.${descriptor}`);
      }
    }
    if (node.after) {
      for (const delay of Object.keys(node.after)) {
        if (
          Number.isNaN(Number(delay)) &&
          parseDelayToMilliseconds(delay) === undefined &&
          !getOwnSource(json.delays, delay) &&
          !getOwnSource(resolvedSources.delays, delay) &&
          getOwnSource(json.delays, delay) !== 0 &&
          (getOwnSource(json.delays, delay) !== undefined ||
            getOwnSource(resolvedSources.delays, delay) !== 0)
        ) {
          throw new Error(`Missing delay source "${delay}"`);
        }
        assertTransition(node.after[delay], `${path}.after.${delay}`);
      }
    }
    assertTransition(node.always, `${path}.always`);
    assertTransition(node.onDone, `${path}.onDone`);
    assertTransition(node.onError, `${path}.onError`);
    assertTransition(node.onTimeout, `${path}.onTimeout`);
    if (node.states) {
      for (const key of Object.keys(node.states)) {
        assertStateNode(node.states[key], `${path}.states.${key}`);
      }
    }
  }

  for (const kind of ['actions', 'guards', 'delays'] as const) {
    for (const key of Object.keys(json[kind] ?? {})) {
      assertUnreservedSourceName(kind, key);
    }
  }
  if (json.actions) {
    for (const key of Object.keys(json.actions)) {
      const actions = Array.isArray(json.actions[key])
        ? json.actions[key]
        : [json.actions[key]];
      actions.forEach((action, index) =>
        assertAction(
          action,
          `$.actions.${key}${actions.length > 1 ? `[${index}]` : ''}`,
          [key]
        )
      );
    }
  }
  if (json.guards) {
    for (const key of Object.keys(json.guards)) {
      assertCondition(json.guards[key].when, `$.guards.${key}.when`, [key]);
    }
  }
  if (json.delays) {
    for (const key of Object.keys(json.delays)) {
      const delay = json.delays[key];
      assertResolvable(
        delay && typeof delay === 'object' && 'duration' in delay
          ? delay.duration
          : delay,
        `$.delays.${key}`
      );
    }
  }
  if (json.options !== undefined) {
    if (
      !json.options ||
      typeof json.options !== 'object' ||
      Array.isArray(json.options)
    ) {
      throw new Error('Invalid options at $.options: expected an object');
    }
    // `JSON.stringify` writes `Infinity` (unbounded) as `null`.
    const maxIterations: unknown = json.options.maxIterations;
    if (
      maxIterations !== undefined &&
      maxIterations !== null &&
      (typeof maxIterations !== 'number' || Number.isNaN(maxIterations))
    ) {
      throw new Error(
        'Invalid maxIterations at $.options.maxIterations: expected a number'
      );
    }
  }
  assertStateNode(json, '$');
  return stateIdRefs;
}

/** @public */
export function machineFromJSON(
  json: MachineJSON,
  sources: MachineSources = {}
): AnyStateMachine {
  // The machine reads its definition at runtime (context, named actions, meta),
  // so it keeps a private copy that later edits to `json` cannot reach.
  json = cloneJSON(json);
  const resolvedSources = mergeSources(json, sources);
  const expressionResolver = createExpressionResolver(
    json['@exprLang'],
    resolvedSources
  );
  const { evaluateResolvable, resolveValue, makeScope, getDurationConfig } =
    expressionResolver;

  type ResolvedCondition = ((args: any) => boolean) | undefined;

  function resolveCondition(
    condition: ConditionJSON | undefined,
    slot: 'guard' | 'choice',
    path: string
  ): ResolvedCondition {
    if (!condition) return undefined;
    if (isResolvable(condition)) {
      return (args: any) =>
        !!evaluateResolvable(condition, slot, makeScope(args), path);
    }
    if (condition.type === '@xstate.not') {
      // The inner guard can be a named guard from `guards` or an expression.
      const guard = resolveCondition(
        (condition.params as { guard?: ConditionJSON } | undefined)?.guard,
        slot,
        `${path}.params.guard`
      );
      return (args: any) => !guard?.(args);
    }
    if (condition.type === '@xstate.stateIn') {
      return (args: any) => {
        const params = resolveValue(
          condition.params,
          slot,
          makeScope(args),
          `${path}.params`
        ) as { stateId?: unknown } | undefined;
        const stateId = params?.stateId;
        // Same check as `snapshot.matches('#id')`.
        return (
          typeof stateId === 'string' &&
          !!args._snapshot?.matches(`#${stateId.replace(/^#/, '')}`)
        );
      };
    }
    return (args: any) => {
      const params = resolveValue(
        condition.params,
        slot,
        makeScope(args),
        `${path}.params`
      );
      const declarativeGuard = getOwnSource(json.guards, condition.type);
      if (declarativeGuard) {
        const guard = resolveCondition(
          declarativeGuard.when,
          'guard',
          `$.guards.${condition.type}.when`
        );
        return !!guard?.({ ...args, params });
      }
      const guardImpl = getOwnSource(args.guards, condition.type);
      if (!guardImpl) {
        throw new Error(
          getMissingGuardMessage(condition.type, args.guards ?? {})
        );
      }
      return guardImpl(args, params);
    };
  }

  function getMissingGuardMessage(type: string, guards: Record<string, any>) {
    return `Guard '${type}' is not implemented in ${json.id ? `machine '${json.id}'` : 'the machine'}. Available guards: ${
      Object.keys(guards)
        .map((key) => `'${key}'`)
        .join(', ') || '(none)'
    }.`;
  }

  function makeChoiceConfig(choice: StateNodeJSON['choice'], path: string) {
    if (!choice) return undefined;
    if (isResolvable(choice)) {
      return (args: any) =>
        evaluateResolvable(choice, 'choice', makeScope(args), path);
    }
    return (args: any) => {
      for (let index = 0; index < choice.length; index++) {
        const branch = choice[index];
        const guard = resolveCondition(
          branch.when,
          'choice',
          `${path}[${index}].when`
        );
        if (!guard || guard(args)) {
          return {
            target: branch.target,
            context: branch.context
              ? resolveValue(
                  branch.context,
                  'transitionContext',
                  makeScope(args),
                  `${path}[${index}].context`
                )
              : undefined,
            input:
              branch.input !== undefined
                ? resolveValue(
                    branch.input,
                    'input',
                    makeScope(args),
                    `${path}[${index}].input`
                  )
                : undefined,
            description: branch.description,
            reenter: branch.reenter,
            meta: branch.meta
          };
        }
      }
      throw new Error(`Choice state at ${path} did not match any branch.`);
    };
  }

  function resolveRouteConfig(route: StateNodeJSON['route'], path: string) {
    if (!route || typeof route === 'function') return route;
    if (isResolvable(route)) {
      return (args: any) =>
        evaluateResolvable(route, 'transition', makeScope(args), path);
    }
    const { guard, ...routeConfig } = route;
    if (!guard) return routeConfig;
    const resolvedGuard = resolveCondition({ type: guard }, 'guard', path);
    return (args: any) => (resolvedGuard!(args) ? routeConfig : undefined);
  }

  function executeActions(
    actions: readonly ActionJSON[],
    x: any,
    enq: any,
    path: string,
    stack: string[] = []
  ) {
    let context: MachineContext | undefined;
    // Each action reads the context written by the actions before it.
    const current = () =>
      context ? { ...x, context: { ...x.context, ...context } } : x;
    for (let index = 0; index < actions.length; index++) {
      const action = actions[index];
      const actionPath = `${path}[${index}]`;
      if (isResolvable(action)) {
        const result = evaluateResolvable(
          action,
          'action',
          makeScope(current(), { params: x.params, enq }),
          actionPath
        );
        if (
          result &&
          typeof result === 'object' &&
          'context' in result &&
          (result as any).context
        ) {
          context = { ...context, ...(result as any).context };
        }
        continue;
      }
      if (isBuiltInActionJSON(action)) {
        switch (action.type) {
          case '@xstate.raise':
            enq.raise(
              resolveValue(
                action.event,
                'actionParams',
                makeScope(current(), { params: x.params }),
                `${actionPath}.event`
              ),
              { id: action.id, delay: action.delay }
            );
            break;
          case '@xstate.cancel':
            enq.cancel(action.id);
            break;
          case '@xstate.log':
            enq.log(...action.args);
            break;
          case '@xstate.emit':
            enq.emit(
              resolveValue(
                action.event,
                'actionParams',
                makeScope(current(), { params: x.params }),
                `${actionPath}.event`
              )
            );
            break;
          case '@xstate.assign':
            // spread, not Object.assign, so a `__proto__` key stays an own key
            context = {
              ...context,
              ...(resolveValue(
                action.context,
                'transitionContext',
                makeScope(current(), { params: x.params }),
                `${actionPath}.context`
              ) as MachineContext)
            };
            break;
        }
        continue;
      }
      const params = resolveValue(
        action.params,
        'actionParams',
        makeScope(current(), { params: x.params }),
        `${actionPath}.params`
      );
      const definition = getOwnSource(json.actions, action.type);
      if (!definition) {
        enq(x.actions[action.type], params);
        continue;
      }
      if (stack.includes(action.type)) {
        throw new Error(
          `Circular action reference: ${stack.concat(action.type).join(' -> ')}`
        );
      }
      const definitions = Array.isArray(definition) ? definition : [definition];
      const result = executeActions(
        definitions,
        { ...x, context: { ...x.context, ...context }, params },
        enq,
        `${actionPath}.actions.${action.type}`,
        stack.concat(action.type)
      );
      if (result.context) {
        context = { ...context, ...result.context };
      }
    }
    return { context };
  }

  function iterActions(actions: ActionJSON | ActionJSON[], path: string) {
    const actionArray = toArray(actions);
    return (x: any, enq: any) => executeActions(actionArray, x, enq, path);
  }

  function resolveTransitionFunction(value: ResolvableJSON, path: string) {
    return (args: Record<string, unknown>, enq: unknown) => {
      // Each transition gets fresh arguments. Preserve lazy actor getters
      // during pure transitions instead of reading them to build a scope.
      args.enq = enq;
      args.params = undefined;
      return evaluateResolvable(value, 'transition', args, path);
    };
  }

  function getTransitionConfig(
    transition: TransitionConfigJSON | TransitionConfigJSON[],
    path: string
  ): any {
    const transitions = Array.isArray(transition) ? transition : [transition];
    return transitions.map((item, index) => {
      const transitionPath = Array.isArray(transition)
        ? `${path}[${index}]`
        : path;
      if (isResolvable(item)) {
        return resolveTransitionFunction(item, transitionPath);
      }
      if (item.reject !== undefined) {
        return {
          description: item.description,
          meta: item.meta,
          matches: item.matches,
          guard: resolveCondition(
            item.guard,
            'guard',
            `${transitionPath}.guard`
          ),
          to: (x: any) =>
            reject(
              resolveValue(
                item.reject,
                'transition',
                makeScope(x),
                `${transitionPath}.reject`
              )
            )
        };
      }
      const context = item.context
        ? (x: any) =>
            resolveValue(
              item.context,
              'transitionContext',
              makeScope(x),
              `${transitionPath}.context`
            ) as MachineContext
        : undefined;
      const input =
        item.input !== undefined
          ? (x: any) =>
              resolveValue(
                item.input,
                'input',
                makeScope(x, { output: x.output }),
                `${transitionPath}.input`
              )
          : undefined;
      if (item.to !== undefined) {
        // As in a code-authored transition, the function result supplies the
        // target, context and reenter; `input` is the fallback.
        return {
          matches: item.matches,
          target: item.target,
          to: resolveTransitionFunction(item.to, `${transitionPath}.to`),
          guard: resolveCondition(
            item.guard,
            'guard',
            `${transitionPath}.guard`
          ),
          description: item.description,
          reenter: item.reenter,
          meta: item.meta,
          input
        };
      }
      const dynamic = !!context || !!item.actions?.length;
      return {
        matches: item.matches,
        // Kept beside `to`, which takes precedence, so that a join can find
        // the regions that lead to it.
        target: item.target,
        to: dynamic
          ? (x: any, enq: any) => {
              const resolvedContext = context?.(x);
              const actionContext = item.actions?.length
                ? executeActions(
                    item.actions,
                    resolvedContext
                      ? { ...x, context: { ...x.context, ...resolvedContext } }
                      : x,
                    enq,
                    `${transitionPath}.actions`
                  ).context
                : undefined;
              return {
                target: item.target,
                context: actionContext
                  ? { ...resolvedContext, ...actionContext }
                  : resolvedContext,
                reenter: item.reenter
              };
            }
          : undefined,
        guard: resolveCondition(item.guard, 'guard', `${transitionPath}.guard`),
        description: item.description,
        reenter: item.reenter,
        meta: item.meta,
        input
      };
    });
  }

  function iterInvokeConfigs(
    invokes: InvokeJSON | InvokeJSON[],
    path: string
  ): any {
    return (Array.isArray(invokes) ? invokes : [invokes]).map((inv, index) => {
      diagnoseRemovedSystemId(inv);
      const invokePath = `${path}.invoke${Array.isArray(invokes) ? `[${index}]` : ''}`;
      return {
        src: inv.src,
        id: inv.id,
        registryKey: inv.registryKey,
        input:
          inv.input !== undefined
            ? (args: any) =>
                resolveValue(
                  inv.input,
                  'input',
                  makeScope(args),
                  `${invokePath}.input`
                )
            : undefined,
        onDone: inv.onDone
          ? getTransitionConfig(inv.onDone, `${invokePath}.onDone`)
          : undefined,
        onError: inv.onError
          ? getTransitionConfig(inv.onError, `${invokePath}.onError`)
          : undefined,
        onSnapshot: inv.onSnapshot
          ? getTransitionConfig(inv.onSnapshot, `${invokePath}.onSnapshot`)
          : undefined,
        onRejection: inv.onRejection
          ? getTransitionConfig(inv.onRejection, `${invokePath}.onRejection`)
          : undefined,
        timeout: getDurationConfig(inv.timeout, `${invokePath}.timeout`),
        onTimeout: inv.onTimeout
          ? getTransitionConfig(inv.onTimeout, `${invokePath}.onTimeout`)
          : undefined
      };
    });
  }

  function iterNode(node: StateNodeJSON, path: string): any {
    return {
      id: node.id,
      initial: node.initial,
      type: node.type,
      history: node.history,
      target: node.target,
      description: node.description,
      tags: node.tags,
      input: node.input,
      timeout: getDurationConfig(node.timeout, `${path}.timeout`),
      states: node.states
        ? mapValues(node.states, (value, key) =>
            iterNode(value, `${path}.states.${key}`)
          )
        : undefined,
      on: node.on
        ? mapValues(node.on, (value, key) =>
            getTransitionConfig(value, `${path}.on.${key}`)
          )
        : undefined,
      always: node.always
        ? getTransitionConfig(node.always, `${path}.always`)
        : undefined,
      onDone: node.onDone
        ? getTransitionConfig(node.onDone, `${path}.onDone`)
        : undefined,
      onError: node.onError
        ? getTransitionConfig(node.onError, `${path}.onError`)
        : undefined,
      choice: makeChoiceConfig(node.choice, `${path}.choice`),
      route: resolveRouteConfig(node.route, `${path}.route`),
      after: node.after
        ? mapValues(node.after, (value, key) =>
            getTransitionConfig(value, `${path}.after.${key}`)
          )
        : undefined,
      onTimeout: node.onTimeout
        ? getTransitionConfig(node.onTimeout, `${path}.onTimeout`)
        : undefined,
      entry: node.entry ? iterActions(node.entry, `${path}.entry`) : undefined,
      exit: node.exit ? iterActions(node.exit, `${path}.exit`) : undefined,
      invoke: node.invoke ? iterInvokeConfigs(node.invoke, path) : undefined,
      meta: node.meta,
      output: containsResolvable(node.output)
        ? ({ context, event, self, input }: any) =>
            resolveValue(
              node.output,
              'output',
              { context, event, self, input },
              `${path}.output`
            )
        : node.output
    };
  }

  if (json.delays) {
    for (const [key, delay] of Object.entries(json.delays)) {
      if (typeof delay === 'number') resolvedSources.delays[key] = delay;
      else if (typeof delay === 'string')
        resolvedSources.delays[key] = delayToMs(delay);
      else if (delay && typeof delay === 'object') {
        resolvedSources.delays[key] = (args: any) =>
          delayToMs(
            resolveValue(
              delay.duration,
              'delay',
              makeScope(args),
              `$.delays.${key}.duration`
            ) as string | number
          );
      }
    }
  }

  const stateIdRefs = assertMachineJSON(
    json,
    resolvedSources,
    expressionResolver
  );
  const contextConfig = json.context
    ? {
        context: (args: any) =>
          resolveValue(
            json.context,
            'context',
            args,
            '$.context'
          ) as MachineContext
      }
    : {};
  const machine = createMachineFromCompiledConfig(
    {
      ...iterNode(json, '$'),
      ...contextConfig,
      version: json.version,
      options: json.options && {
        ...json.options,
        maxIterations:
          json.options.maxIterations === null
            ? Infinity
            : json.options.maxIterations
      },
      ...(sources.schemas && { schemas: sources.schemas })
    },
    sources.validator
  ) as unknown as AnyStateMachine;
  assertInitialStates(machine.root, '$');
  for (const { stateId, path } of stateIdRefs) {
    if (!machine.idMap.has(stateId.replace(/^#/, ''))) {
      throw new Error(`Unknown state ID "${stateId}" at ${path}`);
    }
  }
  if (json.internalEvents?.length) {
    // Restored on the machine, not the config: the top-level author key is
    // gone, so revived names bypass author config entirely.
    (machine as any).internalEventDescriptors = [
      ...(machine as any).internalEventDescriptors,
      ...json.internalEvents
    ];
  }
  const provided = machine.provide({
    actions: resolvedSources.actions,
    actors: resolvedSources.actors,
    guards: resolvedSources.guards,
    delays: resolvedSources.delays
  });
  (provided as any)._json = json;
  return provided;
}

// `initial` is resolved lazily when a state is first entered. Resolve it at
// load time so a bad reference throws here, with its JSON path.
function assertInitialStates(stateNode: AnyStateNode, path: string) {
  if (stateNode.type === 'compound') {
    try {
      void stateNode.initial;
    } catch (err) {
      throw new Error(
        `Invalid initial state at ${path}.initial: ${(err as Error).message}`
      );
    }
  }
  for (const key of Object.keys(stateNode.states)) {
    assertInitialStates(stateNode.states[key], `${path}.states.${key}`);
  }
}

function isBuiltInActionJSON(action: ActionJSON): action is BuiltInActionJSON {
  return !isResolvable(action) && action.type.startsWith('@xstate.');
}
