import {
  _parseDelayToMilliseconds as parseDelayToMilliseconds,
  _createMachineFromCompiledConfig as createMachineFromCompiledConfig,
  type Action,
  type AnyActorLogic,
  type AnyActorRef,
  type AnyEventObject,
  type AnyStateMachine,
  type AnyTransitionDefinition,
  type EventObject,
  type MachineContext,
  type MetaObject
} from 'xstate';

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

export function normalizeScxmlEventType(eventType: string): string {
  return /^error(\.|$)/.test(eventType) ? `xstate.${eventType}` : eventType;
}

function toScxmlEventName(eventType: string): string {
  return eventType.startsWith('xstate.error.')
    ? eventType.slice('xstate.'.length)
    : eventType;
}

/**
 * An SCXML event descriptor. `done.invoke.<id>` and `done.state.<id>` compile
 * to the category event type and the payload fields that identify the source.
 *
 * @internal
 */
export type ScxmlEventDescriptor =
  | string
  | { type: string; matches: Record<string, string> };

function matchesScxmlEventDescriptor(
  descriptor: ScxmlEventDescriptor,
  event: EventObject
): boolean {
  if (typeof descriptor !== 'string') {
    return (
      event.type === descriptor.type &&
      Object.entries(descriptor.matches).every(
        ([key, value]) => (event as any)[key] === value
      )
    );
  }
  if (descriptor === '*') return true;
  if (descriptor.endsWith('.*')) {
    const prefix = descriptor.slice(0, -2);
    return event.type === prefix || event.type.startsWith(`${prefix}.`);
  }
  return event.type === descriptor || event.type.startsWith(`${descriptor}.`);
}

export interface RaiseJSON {
  type: '@xstate.raise';
  event: EventObject;
  id?: string;
  delay?: number;
}

export interface CancelJSON {
  type: '@xstate.cancel';
  id: string;
}

interface LogJSON {
  type: '@xstate.log';
  args: any[];
}

export interface ScxmlLogJSON {
  type: 'scxml.log';
  label?: string;
  expr?: string;
}

interface EmitJSON {
  type: '@xstate.emit';
  event: AnyEventObject;
}

interface AssignJSON {
  type: '@xstate.assign';
  context: MachineContext;
}

interface ScxmlAssignJSON {
  type: 'scxml.assign';
  /** SCXML location attribute - the context property to assign to */
  location: string;
  /** SCXML expr attribute - expression to evaluate */
  expr: string;
}

export interface ScxmlRaiseJSON {
  type: 'scxml.raise';
  /** Event type, or undefined if using eventexpr */
  event?: string;
  /** Expression to evaluate for event type */
  eventexpr?: string;
  /** Params with expressions to evaluate */
  params?: Array<{ name: string; expr?: string; location?: string }>;
  namelist?: string[];
  id?: string;
  idlocation?: string;
  delay?: number;
  /** Expression for delay */
  delayexpr?: string;
  /** Static target (e.g. '#_parent') */
  target?: string;
  /** Expression for target */
  targetexpr?: string;
  processorType?: string;
  content?: ScxmlContentJSON;
}

export interface ScxmlXmlJSON {
  name: string;
  attributes?: Record<string, string>;
  children?: ScxmlXmlJSON[];
}

export interface ScxmlContentJSON {
  expr?: string;
  text?: string;
  xml?: ScxmlXmlJSON;
}

interface ScxmlScriptJSON {
  type: 'scxml.script';
  /** The script code to execute */
  code: string;
  global?: boolean;
}

export interface ScxmlForeachJSON {
  type: 'scxml.foreach';
  array: string;
  item: string;
  index?: string;
  actions: ActionJSON[];
}

export interface ScxmlCancelJSON {
  type: 'scxml.cancel';
  sendidexpr: string;
}

export interface ScxmlDonedataJSON {
  params?: Array<{ name: string; expr: string }>;
  contentExpr?: string;
  contentText?: string;
}

export interface ScxmlDataJSON {
  id: string;
  expr?: string;
  content?: string;
  src?: string;
  xml?: ScxmlXmlJSON;
}

/**
 * Isolated executable-content block. Errors in nested actions stop this block
 * but do not propagate to the surrounding action list. Used to model SCXML's
 * separate <onentry>/<onexit> blocks: each is its own block per spec.
 */
interface ScxmlBlockJSON {
  type: 'scxml.block';
  actions: ActionJSON[];
}

interface ScxmlDatamodelJSON {
  type: 'scxml.datamodel';
  data: ScxmlDataJSON[];
}

interface ScxmlForwardJSON {
  type: 'scxml.forward';
  invokeId: string;
}

interface ScxmlFinalizeJSON {
  type: 'scxml.finalize';
  invokeId: string;
  actions: ActionJSON[];
}

interface ScxmlIfJSON {
  type: 'scxml.if';
  branches: Array<{
    cond?: string;
    actions: ActionJSON[];
  }>;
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

export type ActionJSON =
  | CustomActionJSON
  | RaiseJSON
  | CancelJSON
  | LogJSON
  | EmitJSON
  | AssignJSON
  | ScxmlAssignJSON
  | ScxmlRaiseJSON
  | ScxmlScriptJSON
  | ScxmlIfJSON
  | ScxmlForeachJSON
  | ScxmlCancelJSON
  | ScxmlLogJSON
  | ScxmlBlockJSON
  | ScxmlDatamodelJSON
  | ScxmlForwardJSON
  | ScxmlFinalizeJSON
  | ExpressionJSON
  | CodeJSON;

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

export interface InvokeJSON {
  _nestedScxmlIR?: ScxmlIR;
  id?: string;
  registryKey?: string;
  src: string;
  input?: unknown;
  onDone?: TransitionConfigJSON | TransitionConfigJSON[];
  onError?: TransitionConfigJSON | TransitionConfigJSON[];
  onSnapshot?: TransitionConfigJSON | TransitionConfigJSON[];
  timeout?: number | string | ResolvableJSON;
  onTimeout?: TransitionConfigJSON | TransitionConfigJSON[];
  /** @internal SCXML invocation input expressions. */
  _scxmlInput?: {
    namelist?: string[];
    params?: Array<{ name: string; expr?: string; location?: string }>;
  };
}

export interface TransitionJSON {
  target?: string | string[];
  matches?: Record<string, unknown>;
  context?: MachineContext;
  actions?: ActionJSON[];
  guard?: ConditionJSON;
  description?: string;
  reenter?: boolean;
  meta?: MetaObject;
  input?: unknown;
  /** @internal Strict semantics for transitions produced by the SCXML converter. */
  _scxml?: {
    type?: 'internal' | 'external';
    eventDescriptors?: ScxmlEventDescriptor[];
    finalize?: Array<{ invokeId: string; actions: ActionJSON[] }>;
  };
}

type TransitionConfigJSON = TransitionJSON | ResolvableJSON;

export interface StateNodeJSON {
  id?: string;
  key?: string;
  type?: 'atomic' | 'compound' | 'parallel' | 'final' | 'history' | 'choice';
  initial?: string;
  states?: Record<string, StateNodeJSON>;
  on?: Record<string, TransitionConfigJSON | TransitionConfigJSON[]>;
  onError?: TransitionConfigJSON | TransitionConfigJSON[];
  after?: Record<string, TransitionConfigJSON | TransitionConfigJSON[]>;
  always?: TransitionConfigJSON | TransitionConfigJSON[];
  choice?: ChoiceBranchJSON[] | ResolvableJSON;
  /**
   * JSON route config. Unlike the authoring API (a function), the JSON layer
   * allows an object form whose `guard` may be a named guard reference (string)
   * resolved against the machine's `guards` sources.
   */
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
  _scxmlDonedata?: ScxmlDonedataJSON;
  /** @internal Initial transition emitted by the SCXML converter. */
  _scxmlInitial?: {
    targets: string[];
    actions?: ActionJSON[];
  };
  /** @internal Executable content on an SCXML history default transition. */
  _scxmlHistoryActions?: ActionJSON[];
  /** @internal Datamodel declarations initialized on entry. */
  _scxmlData?: ScxmlDataJSON[];
}
export interface ScxmlIR extends StateNodeJSON {
  '@exprLang'?: string;
  version?: string;
  /** @internal All declared SCXML datamodel identifiers. */
  _scxmlDataIds?: string[];
  actions?: Record<string, ActionJSON | ActionJSON[]>;
  guards?: Record<string, { when: ConditionJSON }>;
  actors?: Record<string, unknown>;
  delays?: Record<
    string,
    number | string | { duration: number | string | ResolvableJSON }
  >;
  schemas?: Record<string, unknown>;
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
}

type ProvidedSources = Required<MachineSources>;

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

function isBuiltInActionType(type: string): boolean {
  return type.startsWith('@xstate.');
}

function isScxmlActionType(type: string): boolean {
  return type.startsWith('scxml.');
}

function toPath(parent: string, key: string | number): string {
  return typeof key === 'number' ? `${parent}[${key}]` : `${parent}.${key}`;
}

function extractSerializableDelays(
  delays: ScxmlIR['delays'] | undefined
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

function mergeSources(json: ScxmlIR, sources: MachineSources): ProvidedSources {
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
    const evaluator = sources.evaluators[lang];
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
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      result[key] = resolveValue(
        (value as Record<string, unknown>)[key],
        slot,
        scope,
        toPath(path, key)
      );
    }
    return result;
  }

  function makeScope(x: any, extra?: Record<string, unknown>) {
    return {
      context: x.context,
      event: x.event,
      input: x.input,
      self: x.self,
      children: x.children,
      params: x.params,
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

function toActionArray(
  actions: ActionJSON | ActionJSON[] | undefined
): ActionJSON[] {
  return actions === undefined
    ? []
    : Array.isArray(actions)
      ? actions
      : [actions];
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

function assertMachineJSON(
  json: ScxmlIR,
  resolvedSources: ProvidedSources,
  expressionResolver: ReturnType<typeof createExpressionResolver>
) {
  const { assertResolvable } = expressionResolver;

  function assertCondition(condition: ConditionJSON | undefined, path: string) {
    if (!condition) {
      return;
    }
    if (isResolvable(condition)) {
      assertResolvable(condition, path);
      return;
    }
    assertResolvable(condition.params, `${path}.params`);
    if (json.guards?.[condition.type]) {
      assertCondition(
        json.guards[condition.type].when,
        `$.guards.${condition.type}.when`
      );
      return;
    }
    if (
      !resolvedSources.guards[condition.type] &&
      !['scxml.cond', '@xstate.stateIn', '@xstate.not'].includes(condition.type)
    ) {
      throw new Error(`Missing guard source "${condition.type}"`);
    }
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
    if (isBuiltInActionType(action.type) || isScxmlActionType(action.type)) {
      assertResolvable(action, path);
      return;
    }
    const definition = json.actions?.[action.type];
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
    if (!resolvedSources.actions[action.type]) {
      throw new Error(`Missing action source "${action.type}"`);
    }
  }

  function assertActions(
    actions: ActionJSON | ActionJSON[] | undefined,
    path: string
  ) {
    toActionArray(actions).forEach((action, index) =>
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
      assertCondition(t.guard, `${transitionPath}.guard`);
      assertActions(t.actions, `${transitionPath}.actions`);
      assertResolvable(t.context, `${transitionPath}.context`);
      assertResolvable(t.input, `${transitionPath}.input`);
    });
  }

  function assertStateNode(node: StateNodeJSON, path: string) {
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
        if (!invoke._nestedScxmlIR && !resolvedSources.actors[invoke.src]) {
          throw new Error(`Missing actor source "${invoke.src}"`);
        }
        assertResolvable(invoke.input, `${invokePath}.input`);
        assertResolvable(invoke.timeout, `${invokePath}.timeout`);
        assertTransition(invoke.onDone, `${invokePath}.onDone`);
        assertTransition(invoke.onError, `${invokePath}.onError`);
        assertTransition(invoke.onSnapshot, `${invokePath}.onSnapshot`);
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
          !json.delays?.[delay] &&
          !resolvedSources.delays[delay] &&
          json.delays?.[delay] !== 0 &&
          (json.delays?.[delay] !== undefined ||
            resolvedSources.delays[delay] !== 0)
        ) {
          throw new Error(`Missing delay source "${delay}"`);
        }
        assertTransition(node.after[delay], `${path}.after.${delay}`);
      }
    }
    assertTransition(node.always, `${path}.always`);
    assertTransition(node.onError, `${path}.onError`);
    assertTransition(node.onTimeout, `${path}.onTimeout`);
    if (node.states) {
      for (const key of Object.keys(node.states)) {
        assertStateNode(node.states[key], `${path}.states.${key}`);
      }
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
      assertCondition(json.guards[key].when, `$.guards.${key}.when`);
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
  assertStateNode(json, '$');
}

const SCXML_SYSTEM_VARIABLES = new Set([
  '_sessionid',
  '_name',
  '_ioprocessors',
  '_event',
  '_xstateScxmlInputKeys'
]);
const scxmlScriptEnvironments = new WeakMap<
  AnyActorRef,
  { declarations: string[] }
>();
const scxmlMachineNames = new WeakMap<AnyActorRef, string>();
const scxmlIoProcessors = new WeakMap<AnyActorRef, object>();
const scxmlEvents = new WeakMap<object, object>();
const scxmlEnteringStates = new WeakMap<AnyActorRef, string[]>();
const scxmlTransitionStates = new WeakMap<AnyActorRef, readonly string[]>();

function getScxmlIoProcessors(self: AnyActorRef, sessionId: string): object {
  let processors = scxmlIoProcessors.get(self);
  if (!processors) {
    const processor = { location: `#_scxml_${sessionId}` };
    processors = {
      scxml: processor,
      'http://www.w3.org/TR/scxml/#SCXMLEventProcessor': processor
    };
    scxmlIoProcessors.set(self, processors);
  }
  return processors;
}

function getFunctionDeclarations(code: string): string[] {
  const declarations: string[] = [];
  const pattern = /\bfunction\s+[$_a-zA-Z][$_a-zA-Z0-9]*\s*\([^)]*\)\s*\{/g;
  for (const match of code.matchAll(pattern)) {
    let depth = 1;
    let index = match.index! + match[0].length;
    while (index < code.length && depth) {
      if (code[index] === '{') depth++;
      if (code[index] === '}') depth--;
      index++;
    }
    declarations.push(code.slice(match.index, index));
  }
  return declarations;
}

function createDataScope(context: MachineContext): MachineContext {
  const scope = { ...context };
  for (const key of SCXML_SYSTEM_VARIABLES) {
    if (Object.hasOwn(scope, key)) delete scope[key];
  }
  return scope;
}

/** Evaluates an SCXML expression with context variables available via `with`. */
function evaluateScxmlExpression(
  context: MachineContext,
  expr: string,
  event: AnyEventObject | null,
  parallelStateIds: ReadonlySet<string>,
  self?: AnyActorRef,
  dataContext = createDataScope(context),
  compiled?: Map<string, (...args: unknown[]) => unknown>
): unknown {
  const normalizedExpr = expr.replace(/;+\s*$/, '');
  const sessionId = (self as any)?.sessionId ?? 'session_scxml';
  const machineName = self ? (scxmlMachineNames.get(self) ?? '') : '';
  const fnBody = `
${self ? (scxmlScriptEnvironments.get(self)?.declarations.join('\n') ?? '') : ''}
with (context) {
  return (${normalizedExpr}
  );
}
  `.trim();
  // A script can add declarations to the expression environment. Cache
  // only the static bodies of assignment expressions.
  const cache =
    self && scxmlScriptEnvironments.has(self) ? undefined : compiled;
  let fn = cache?.get(expr);
  if (!fn) {
    // eslint-disable-next-line @typescript-eslint/no-implied-eval
    fn = new Function(
      'context',
      '_event',
      '_sessionid',
      '_name',
      '_ioprocessors',
      'In',
      fnBody
    ) as (...args: unknown[]) => unknown;
    cache?.set(expr, fn);
  }
  const In = (stateId: string) => {
    if (!self) return false;
    const sanitized = stateId.replace(/\./g, '$');
    const transitionStates = scxmlTransitionStates.get(self);
    if (transitionStates) {
      return transitionStates.some(
        (id) => id === sanitized || id.endsWith('.' + sanitized)
      );
    }
    if (
      scxmlEnteringStates
        .get(self)
        ?.some((id) => id === sanitized || id.endsWith('.' + sanitized))
    ) {
      return true;
    }
    try {
      const snap = (self as any).getSnapshot?.();
      if (snap?.nodes) {
        return snap.nodes.some(
          (node: any) =>
            node.id === sanitized || node.id.endsWith('.' + sanitized)
        );
      }
    } catch {
      // ignore
    }
    return false;
  };
  const SCXML_ORIGIN = `#_scxml_${sessionId}`;
  const SCXML_ORIGIN_TYPE = 'http://www.w3.org/TR/scxml/#SCXMLEventProcessor';
  const isExternal = event && (event as any)._scxmlExternal;
  const isInitEvent = event && event.type === 'xstate.init';
  // Per SCXML spec, _event has these fields. Fields that don't apply to a
  // particular event are present with value `undefined` (so `'name' in _event`
  // is true but `typeof _event.name === 'undefined'` for unset fields).
  // Done events carry <donedata>. SCXML parallel completion has no data.
  const isDoneEvent =
    event &&
    typeof event.type === 'string' &&
    event.type.startsWith('xstate.done.');
  const explicitType =
    event && ((event as any)._scxmlEventType as string | undefined);
  let scxmlEvent: object | undefined;
  if (event && !isInitEvent) {
    scxmlEvent = scxmlEvents.get(event);
    if (!scxmlEvent) {
      const isParallelDoneState =
        event.type === 'xstate.done.state' &&
        typeof event.stateId === 'string' &&
        parallelStateIds.has(event.stateId);
      scxmlEvent = {
        name:
          ((event as any)._scxmlEventName as string | undefined) ??
          toScxmlEventName(event.type),
        type: explicitType || (isExternal ? 'external' : 'internal'),
        sendid: (event as any)._scxmlSendId as string | undefined,
        origin: isExternal ? SCXML_ORIGIN : undefined,
        origintype: isExternal ? SCXML_ORIGIN_TYPE : undefined,
        invokeid:
          ((event as any)._scxmlInvokeId as string | undefined) ??
          ((event as any).actorId as string | undefined),
        data: isDoneEvent
          ? isParallelDoneState
            ? undefined
            : event.output
          : (event as any)._scxmlEventData !== undefined
            ? (event as any)._scxmlEventData
            : event
      };
      scxmlEvents.set(event, scxmlEvent);
    }
  }
  const result = fn(
    dataContext,
    scxmlEvent,
    sessionId,
    machineName,
    self
      ? getScxmlIoProcessors(self, sessionId)
      : { scxml: { location: `#_scxml_${sessionId}` } },
    In
  );

  return result;
}

// The root and dotted segments must be identifiers. A bracket can contain
// any ECMAScript expression, including nested brackets or quoted ']'.
const identifier = /^[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/u;

function parseAssign({ location, expr }: ScxmlAssignJSON) {
  const invalid = () => new Error(`Invalid assign location: ${location}`);
  let rest = location.trim();
  function readName() {
    const name = identifier.exec(rest)?.[0];
    if (!name || name === '__proto__') throw invalid();
    rest = rest.slice(name.length).trimStart();
    return name;
  }

  const root = readName();
  if (SCXML_SYSTEM_VARIABLES.has(root)) throw invalid();
  const keys: Array<{ name: string } | { expr: string }> = [];
  while (rest) {
    if (rest.startsWith('.')) {
      rest = rest.slice(1).trimStart();
      keys.push({ name: readName() });
      continue;
    }
    if (!rest.startsWith('[')) throw invalid();
    let end = rest.indexOf(']');
    while (end !== -1) {
      const key = rest.slice(1, end);
      try {
        // Only compile the expression here. Evaluating it to find the
        // boundary would run side effects twice.
        // eslint-disable-next-line @typescript-eslint/no-implied-eval
        new Function(`return (\n${key}\n)`);
        keys.push({ expr: key });
        break;
      } catch {
        end = rest.indexOf(']', end + 1);
      }
    }
    if (end === -1) throw invalid();
    rest = rest.slice(end + 1).trimStart();
  }

  // Plain reads and arithmetic do not need isolated data. For calls and
  // mutation operators, copy the variables the expression actually reads.
  const mayWrite = (code: string) =>
    /[=(`]|\+\+|--|\b(?:delete|new)\b/.test(code);
  return {
    root,
    keys,
    compiled: new Map<string, (...args: unknown[]) => unknown>(),
    mayWrite:
      mayWrite(expr) || keys.some((key) => 'expr' in key && mayWrite(key.expr))
  };
}

const parsedAssigns = new WeakMap<
  ScxmlAssignJSON,
  ReturnType<typeof parseAssign>
>();

function isPlainObject(value: unknown): value is object {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return true;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Copies own properties, without reading accessors. */
function copyObject(value: object): object {
  const copy = Array.isArray(value)
    ? new Array(value.length)
    : Object.create(Object.getPrototypeOf(value));
  for (const key of Reflect.ownKeys(value)) {
    if (key === 'length' && Array.isArray(value)) continue;
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    // The copy of a frozen object is writable.
    if ('value' in descriptor) descriptor.writable = true;
    descriptor.configurable = true;
    Object.defineProperty(copy, key, descriptor);
  }
  return copy;
}

type References = Map<object, Array<[object, PropertyKey]>>;

// Cache incoming edges of immutable subtrees. Weak keys let a subtree and
// its index go away together when the last snapshot drops the subtree.
const referenceIndexes = new WeakMap<object, References>();

function indexReferences(
  from: object[],
  include: (value: unknown) => value is object,
  descend?: (value: object) => boolean
) {
  const references: References = new Map(from.map((root) => [root, []]));
  for (const holder of references.keys()) {
    if (descend && !descend(holder)) continue;
    for (const key of Reflect.ownKeys(holder)) {
      const value = Object.getOwnPropertyDescriptor(holder, key)?.value;
      if (!include(value)) continue;
      const known = references.get(value);
      if (known) known.push([holder, key]);
      else references.set(value, [[holder, key]]);
    }
  }
  return references;
}

function assignLocation(
  context: MachineContext,
  action: ScxmlAssignJSON,
  event: AnyEventObject,
  parallelStateIds: ReadonlySet<string>,
  self: AnyActorRef,
  /** Objects created by earlier assignments that only `context` refers to. */
  owned = new WeakSet<object>(),
  /** Pending `<foreach>` items, which follow an object when it is copied. */
  loops: unknown[][] = []
): MachineContext {
  let parsed = parsedAssigns.get(action);
  if (!parsed) {
    parsed = parseAssign(action);
    parsedAssigns.set(action, parsed);
  }
  // A failed assignment must not leave its mutations in shared copies.
  const blockOwned = owned;
  if (parsed.mayWrite) owned = new WeakSet();
  // Expressions share one scope, so `scores[++index]` updates `index`.
  const scope = createDataScope(context);
  // The objects along the location, then the assigned value. These references
  // follow an object when it is copied.
  const held: any[] = [scope];
  const path = new Set<object>();
  const roots = [scope, held, ...loops];
  for (const root of roots) owned.add(root);
  const canCopy = (value: unknown): value is object =>
    isPlainObject(value) ||
    path.has(value as object) ||
    owned.has(value as object);

  function referencesFrom(holder: object) {
    let index = referenceIndexes.get(holder);
    if (!index) {
      index = indexReferences([holder], isPlainObject);
      // Objects still editable by this block cannot be cached.
      if (
        ![...index.keys()].some(
          (value) => owned.has(value) || blockOwned.has(value)
        )
      ) {
        referenceIndexes.set(holder, index);
      }
    }
    return index;
  }

  // A direct write to a data variable's object needs only a shallow copy
  // if no other variable or child points back to it.
  function hasAlias(receiver: object, root: string) {
    const pointsBack = (value: unknown) =>
      value === receiver ||
      (isPlainObject(value) && referencesFrom(value).has(receiver));
    for (const key of Reflect.ownKeys(scope)) {
      if (key !== root && pointsBack(Reflect.get(scope, key))) return true;
    }
    for (const key of Reflect.ownKeys(receiver)) {
      if (pointsBack(Object.getOwnPropertyDescriptor(receiver, key)?.value))
        return true;
    }
    return false;
  }

  // Follow incoming edges from the changed objects to their ancestors.
  // A change to a sibling of a large array must not visit every array item.
  function own(targets: object[]) {
    targets = targets.filter((target) => canCopy(target) && !owned.has(target));
    if (!targets.length) return;
    const branches = new Set<References>();
    let largest: References | undefined;
    const current = indexReferences(roots, canCopy, (holder) => {
      if (owned.has(holder) || path.has(holder)) return true;
      // A foreach item can already be in its array's index.
      if (largest?.has(holder)) return false;
      const index = referencesFrom(holder);
      if (!largest || largest.size < index.size) largest = index;
      if (targets.some((value) => index.has(value))) branches.add(index);
      return false;
    });
    branches.add(current);
    const copies = new Map(targets.map((value) => [value, copyObject(value)]));
    const edges: Array<[object, PropertyKey, object]> = [];
    for (const [original, copy] of copies) {
      for (const branch of branches) {
        for (const [holder, key] of branch.get(original) ?? []) {
          if (!owned.has(holder) && !copies.has(holder)) {
            copies.set(holder, copyObject(holder));
          }
          edges.push([holder, key, copy]);
        }
      }
    }
    for (const [holder, key, copy] of edges) {
      Reflect.set(copies.get(holder) ?? holder, key, copy);
    }
    for (const copy of copies.values()) owned.add(copy);
  }

  let data = scope;
  if (parsed.mayWrite) {
    // A shallow copy made to redirect an alias can still share children
    // with the input. Isolate the whole branch before exposing it to code.
    const isolated = new WeakSet();
    data = new Proxy(scope, {
      get(target, key) {
        const value = Reflect.get(target, key);
        if (!isPlainObject(value) || isolated.has(value)) return value;
        own([...indexReferences([value], isPlainObject).keys()]);
        const copy = Reflect.get(target, key);
        isolated.add(copy);
        return copy;
      }
    });
  }
  const evaluate = (expr: string) =>
    evaluateScxmlExpression(
      context,
      expr,
      event,
      parallelStateIds,
      self,
      data,
      parsed.compiled
    );
  const accessors: Array<[index: number, key: PropertyKey]> = [];
  let key: PropertyKey = parsed.root;
  for (const segment of parsed.keys) {
    const parent = held[held.length - 1];
    const descriptor = Object.getOwnPropertyDescriptor(parent, key);
    const child: unknown = descriptor && parent[key];
    // Assignments can also address own fields of script-created objects
    // (W3C test 452), but not of built-ins such as `Date`.
    if (
      !isPlainObject(child) &&
      Object.prototype.toString.call(child) !== '[object Object]'
    ) {
      throw new Error(`Invalid assign location: ${action.location}`);
    }
    if (descriptor!.get) accessors.push([held.length - 1, key]);
    path.add(child as object);
    held.push(child);
    if ('name' in segment) {
      key = segment.name;
    } else {
      // An object literal converts the value to a property key.
      [key] = Reflect.ownKeys({ [evaluate(segment.expr) as PropertyKey]: 0 });
    }
    if (key === '__proto__')
      throw new Error(`Invalid assign location: ${action.location}`);
  }
  const value = held.push(evaluate(action.expr)) - 1;
  const target = Object.getOwnPropertyDescriptor(held[value - 1], key);
  // Accessors and array lengths can reject the assignment after the copy. Copy
  // the objects from earlier assignments too, so that a failure changes none.
  if (accessors.length || target?.get || target?.set || key === 'length') {
    owned = new WeakSet(roots);
  }
  const object = held[value - 1];
  if (target?.set) {
    // A setter can change nested values on the receiver or its argument.
    const inputs = [object, held[value]].filter(canCopy);
    own([...indexReferences(inputs, isPlainObject).keys()]);
  } else if (
    value === 2 &&
    !loops.length &&
    !parsed.mayWrite &&
    !owned.has(object) &&
    !isPlainObject(held[value]) &&
    !hasAlias(object, parsed.root)
  ) {
    held[1] = copyObject(object);
    scope[parsed.root] = held[1];
    owned.add(held[1]);
  } else {
    own([object]);
  }
  // A getter can keep returning the original instead of the copy.
  if (accessors.some(([index, name]) => held[index][name] !== held[index + 1]))
    throw new Error(`Invalid assign location: ${action.location}`);
  const receiver = held[value - 1];
  if (Object.hasOwn(receiver, key)) {
    receiver[key] = held[value];
  } else {
    Object.defineProperty(receiver, key, {
      value: held[value],
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  return { ...context, ...scope };
}

function cloneDatamodelValue(
  value: unknown,
  seen = new WeakMap<object, unknown>()
): unknown {
  if (!value || typeof value !== 'object') return value;
  const prototype = Object.getPrototypeOf(value);
  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    return value;
  }
  if (seen.has(value)) return seen.get(value);
  const clone: Record<string, unknown> | unknown[] = Array.isArray(value)
    ? new Array(value.length)
    : Object.create(prototype);
  seen.set(value, clone);
  for (const key of Object.keys(value)) {
    Object.defineProperty(clone, key, {
      value: cloneDatamodelValue(Reflect.get(value, key), seen),
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  return clone;
}

/** Executes an SCXML script block and returns updated context values. */
function executeScript(
  context: MachineContext,
  code: string,
  self: AnyActorRef,
  global: boolean
): Record<string, unknown> {
  // Create a proxy to track which properties are modified
  const updates: Record<string, unknown> = {};
  const contextKeys = Object.keys(context);
  const mutableContextKeys = contextKeys.filter(
    (key) => !SCXML_SYSTEM_VARIABLES.has(key)
  );

  // Build variable declarations and reassignment capture
  const varDeclarations = mutableContextKeys
    .map((k) => `var ${k} = context.${k};`)
    .join('\n');
  const captureUpdates = mutableContextKeys
    .map((k) => `updates.${k} = ${k};`)
    .join('\n');
  const codeWithoutComments = code.replace(/\/\/.*$/gm, '');
  const declarations = getFunctionDeclarations(code);
  const codeWithoutFunctions = declarations.reduce(
    (source, declaration) => source.replace(declaration, ''),
    codeWithoutComments
  );
  const declaredVariables = global
    ? [
        ...codeWithoutFunctions.matchAll(/\bvar\s+([$_a-zA-Z][$_a-zA-Z0-9]*)/g)
      ].map((match) => match[1])
    : [];
  const captureVariables = declaredVariables
    .filter(
      (name) => !contextKeys.includes(name) && !SCXML_SYSTEM_VARIABLES.has(name)
    )
    .map((name) => `updates.${name} = ${name};`)
    .join('\n');
  const environment = scxmlScriptEnvironments.get(self) ?? {
    declarations: []
  };
  const fnBody = `
${varDeclarations}
${environment.declarations.join('\n')}
${code}
${captureUpdates}
${captureVariables}
return updates;
  `;
  const sessionId = (self as any).sessionId;
  const machineName = scxmlMachineNames.get(self) ?? '';
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function(
    'context',
    'updates',
    '_sessionid',
    '_name',
    '_ioprocessors',
    fnBody
  );
  // Publish declarations only after the script compiles. A failed script
  // must not invalidate guards that handle error.execution.
  scxmlScriptEnvironments.set(self, environment);
  for (const declaration of declarations) {
    if (!environment.declarations.includes(declaration)) {
      environment.declarations.push(declaration);
    }
  }

  return fn(
    cloneDatamodelValue(context),
    updates,
    sessionId,
    machineName,
    getScxmlIoProcessors(self, sessionId)
  );
}

function createScxmlDomElement(element: ScxmlXmlJSON): any {
  const children = (element.children ?? []).map(createScxmlDomElement);
  return {
    tagName: element.name,
    getAttribute: (name: string) => element.attributes?.[name] ?? null,
    getElementsByTagName: (name: string): any[] => [
      ...(element.name === name ? [createScxmlDomElement(element)] : []),
      ...children.flatMap((child: any) => child.getElementsByTagName(name))
    ]
  };
}

export function createMachineFromSCXMLConfig(
  json: ScxmlIR,
  sources: MachineSources = {}
): AnyStateMachine {
  const resolvedSources = mergeSources(json, sources);
  const expressionResolver = createExpressionResolver(
    json['@exprLang'],
    resolvedSources
  );
  const { evaluateResolvable, resolveValue, makeScope, getDurationConfig } =
    expressionResolver;
  const sendCounters = new WeakMap<AnyActorRef, number>();

  type ResolvedCondition = ((args: any) => boolean) | undefined;

  function resolveCondition(
    condition: ConditionJSON | undefined,
    slot: 'guard' | 'choice',
    path: string
  ): ResolvedCondition {
    if (!condition) {
      return undefined;
    }
    if (isResolvable(condition)) {
      return (args: any) =>
        !!evaluateResolvable(condition, slot, makeScope(args), path);
    }
    if (condition.type === '@xstate.not') {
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
      const declarativeGuard = json.guards?.[condition.type];
      if (declarativeGuard) {
        const guard = resolveCondition(
          declarativeGuard.when,
          'guard',
          `$.guards.${condition.type}.when`
        );
        return !!guard?.({ ...args, params });
      }
      const guardImpl = args.guards?.[condition.type];
      if (!guardImpl) {
        throw new Error(
          getMissingGuardMessage(condition.type, args.guards ?? {})
        );
      }
      return guardImpl(args, params);
    };
  }

  function makeChoiceConfig(choice: StateNodeJSON['choice'], path: string) {
    if (!choice) {
      return undefined;
    }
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

  interface ScxmlScratch {
    pendingPlatformErrors: Array<Record<string, unknown>>;
  }
  const actorScratch = new WeakMap<AnyActorRef, ScxmlScratch>();
  function getScratch(self: AnyActorRef): ScxmlScratch {
    let scratch = actorScratch.get(self);
    if (!scratch) {
      scratch = { pendingPlatformErrors: [] };
      actorScratch.set(self, scratch);
    }
    return scratch;
  }
  function queueGuardError(self: AnyActorRef, tagname: string, err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : 'unknown error';
    getScratch(self).pendingPlatformErrors.push({
      tagname,
      message,
      line: NaN,
      column: NaN,
      reason: message
    });
  }

  const transitionContent = new WeakMap<
    NonNullable<AnyTransitionDefinition['to']>,
    ActionJSON[]
  >();
  const scxmlDonedataValues = new WeakMap<AnyActorRef, Map<string, unknown>>();

  function evaluateDonedataValue(
    donedata: ScxmlDonedataJSON,
    context: MachineContext,
    event: AnyEventObject,
    self: AnyActorRef
  ): unknown {
    if (donedata.params?.length) {
      const out: Record<string, unknown> = {};
      for (const param of donedata.params) {
        out[param.name] = evaluateExpr(context, param.expr, event, self);
      }
      return out;
    }
    if (donedata.contentExpr !== undefined) {
      return evaluateExpr(context, donedata.contentExpr, event, self);
    }
    if (donedata.contentText !== undefined) {
      try {
        return evaluateExpr(context, donedata.contentText, event, self);
      } catch {
        return donedata.contentText;
      }
    }
    return undefined;
  }

  function getMissingGuardMessage(type: string, guards: Record<string, any>) {
    return `Guard '${type}' is not implemented in ${json.id ? `machine '${json.id}'` : 'the machine'}. Available guards: ${
      Object.keys(guards)
        .map((key) => `'${key}'`)
        .join(', ') || '(none)'
    }.`;
  }

  function resolveRouteConfig(route: StateNodeJSON['route'], path: string) {
    if (!route || typeof route === 'function') {
      return route;
    }
    if (isResolvable(route)) {
      return (args: any) =>
        evaluateResolvable(route, 'transition', makeScope(args), path);
    }
    const { guard, ...routeConfig } = route;
    if (!guard) {
      return routeConfig;
    }
    const resolvedGuard = resolveCondition({ type: guard }, 'guard', path);
    return (args: any) => (resolvedGuard!(args) ? routeConfig : undefined);
  }

  function mapConfig<T>(
    record: Record<string, T> | undefined,
    compile: (value: T, key: string) => unknown
  ) {
    if (!record) return undefined;
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(record)) {
      result[key] = compile(record[key], key);
    }
    return result;
  }

  function iterNode(
    node: StateNodeJSON,
    nodeKey?: string,
    ancestorIds: string[] = []
  ) {
    const originalEntryActions: ActionJSON[] = [
      ...(node._scxmlData?.length
        ? [{ type: 'scxml.datamodel' as const, data: node._scxmlData }]
        : []),
      ...toActionArray(node.entry)
    ];
    const stateId = node.id || nodeKey;

    const entryFn: Action<any, any, any, any, any, any, any> | undefined = (
      x,
      enq
    ) => {
      scxmlMachineNames.set(x.self, json.id ?? '');
      if (stateId) {
        scxmlEnteringStates.set(x.self, [...ancestorIds, stateId]);
      }
      const { context } = executeActions(originalEntryActions, x, enq);

      if (node._scxmlDonedata && stateId) {
        let values = scxmlDonedataValues.get(x.self);
        if (!values) {
          values = new Map();
          scxmlDonedataValues.set(x.self, values);
        }
        try {
          values.set(
            stateId,
            evaluateDonedataValue(
              node._scxmlDonedata,
              context ?? x.context,
              x.event,
              x.self
            )
          );
        } catch (err) {
          values.set(stateId, undefined);
          raiseErrorExecution(
            { enq, self: x.self, errored: false },
            'donedata',
            err
          );
        }
      }

      scxmlEnteringStates.delete(x.self);
      return { context };
    };

    const nodeConfig: any = {
      id: node.id,
      initial: node._scxmlInitial
        ? {
            target: node._scxmlInitial.targets,
            to: node._scxmlInitial.actions
              ? (x: any, enq: any) => ({
                  ...executeActions(node._scxmlInitial!.actions!, x, enq),
                  target: node._scxmlInitial!.targets
                })
              : undefined
          }
        : node.initial,
      type: node.type,
      history: node.history,
      target: node.target,
      _historyDefaultTransition: node._scxmlHistoryActions
        ? (x: any, enq: any) => ({
            ...executeActions(node._scxmlHistoryActions!, x, enq),
            target: node.target
          })
        : undefined,
      description: node.description,
      tags: node.tags,
      input: node.input,
      timeout: getDurationConfig(node.timeout, `$.states.${nodeKey}.timeout`),
      states: mapConfig(node.states, (value, key) =>
        iterNode(value, key, stateId ? [...ancestorIds, stateId] : ancestorIds)
      ),
      on: mapConfig(node.on, getTransitionConfig),
      always: getTransitionConfig(node.always),
      onError: getTransitionConfig(node.onError),
      choice: makeChoiceConfig(node.choice, `$.states.${nodeKey}.choice`),
      route: resolveRouteConfig(node.route, `$.states.${nodeKey}.route`),
      after: mapConfig(node.after, getTransitionConfig),
      onTimeout: getTransitionConfig(node.onTimeout),
      entry: node.type === 'choice' ? undefined : (entryFn as any),
      exit: node.exit
        ? (iterActions(toActionArray(node.exit)) as any)
        : undefined,
      invoke: node.invoke ? iterInvokeConfigs(node.invoke) : undefined,
      meta: node.meta,
      output: node._scxmlDonedata
        ? makeDonedataOutput(stateId!)
        : isResolvable(node.output)
          ? ({ context, event, self }: any) =>
              evaluateResolvable(
                node.output as ResolvableJSON,
                'output',
                { context, event, self },
                `$.states.${nodeKey}.output`
              )
          : node.output
    };

    return nodeConfig;
  }

  function makeDonedataOutput(stateId: string) {
    return ({ self }: any) => scxmlDonedataValues.get(self)?.get(stateId);
  }

  function iterInvokeConfigs(invokes: InvokeJSON | InvokeJSON[]): any {
    const invokeArray = Array.isArray(invokes) ? invokes : [invokes];
    return invokeArray.map((inv) => {
      const src = inv._nestedScxmlIR
        ? createMachineFromSCXMLConfig(inv._nestedScxmlIR, resolvedSources)
        : (resolvedSources.actors[inv.src] ?? inv.src);
      return {
        src,
        id: inv.id,
        registryKey: inv.registryKey,
        input: inv._scxmlInput
          ? ({ context, event, self }: any) => {
              const input: Record<string, unknown> = {};
              for (const name of inv._scxmlInput!.namelist ?? []) {
                if (!(name in context)) {
                  throw new ReferenceError(`${name} is not defined`);
                }
                input[name] = context[name];
              }
              for (const param of inv._scxmlInput!.params ?? []) {
                input[param.name] = param.expr
                  ? evaluateExpr(context, param.expr, event, self)
                  : param.location
                    ? evaluateExpr(context, param.location, event, self)
                    : undefined;
              }
              return input;
            }
          : inv.input !== undefined
            ? (args: any) =>
                resolveValue(
                  inv.input,
                  'input',
                  makeScope(args),
                  '$.invoke.input'
                )
            : undefined,
        onDone: getTransitionConfig(inv.onDone),
        onError: getTransitionConfig(inv.onError),
        onSnapshot: getTransitionConfig(inv.onSnapshot),
        timeout: getDurationConfig(inv.timeout, '$.invoke.timeout'),
        onTimeout: getTransitionConfig(inv.onTimeout)
      };
    });
  }

  /**
   * Raise an SCXML error.execution platform event onto the internal queue. Per
   * spec, error.execution is type='platform' and _event.data contains error
   * info. The surrounding block of executable content stops.
   */
  function raiseErrorExecution(
    state: ExecState,
    tagname: string,
    err: unknown,
    sendId?: string
  ) {
    const message =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : 'unknown error';
    const errorEvent = {
      type: 'xstate.error.execution',
      error: {
        tagname,
        message,
        line: 0,
        column: 0,
        reason: message
      },
      _scxmlEventType: 'platform',
      _scxmlEventName: 'error.execution',
      ...(sendId ? { _scxmlSendId: sendId } : {}),
      _scxmlEventData: {
        tagname,
        message,
        line: 0,
        column: 0,
        reason: message
      }
    } as AnyEventObject;
    state.enq.raise(errorEvent);
    state.errored = true;
  }

  interface ExecState {
    enq: any;
    self: AnyActorRef;
    errored: boolean;
    /** Lets consecutive assignments reuse their copies. */
    owned?: WeakSet<object>;
    /** Pending items of the running `<foreach>` loops, outermost first. */
    loops?: unknown[][];
  }

  function executeActionDefinition(
    action: CustomActionJSON,
    x: any,
    enq: any,
    params: unknown,
    parentState: ExecState,
    stack: string[]
  ): { context: MachineContext | undefined; errored: boolean } {
    const definition = json.actions?.[action.type];
    if (!definition) {
      enq(x.actions[action.type], params);
      return { context: undefined, errored: parentState.errored };
    }
    if (stack.includes(action.type)) {
      raiseErrorExecution(
        parentState,
        'action',
        new Error(
          `Circular action reference: ${stack.concat(action.type).join(' -> ')}`
        )
      );
      return { context: undefined, errored: true };
    }
    const definitions = Array.isArray(definition) ? definition : [definition];
    return executeActions(
      definitions,
      { ...x, params },
      enq,
      parentState,
      stack.concat(action.type)
    );
  }

  /** Execute an array of SCXML action JSON descriptors with context and enqueue. */
  function executeActions(
    actions: ActionJSON[],
    x: any,
    enq: any,
    parentState?: ExecState,
    stack: string[] = []
  ): { context: MachineContext | undefined; errored: boolean } {
    const state: ExecState = parentState ?? {
      enq,
      self: x.self,
      errored: false
    };
    let context: MachineContext | undefined;
    for (const action of actions) {
      if (state.errored) break;
      // Other actions can keep a reference to the data, for example in an event.
      if (
        isResolvable(action) ||
        !['scxml.assign', 'scxml.foreach', 'scxml.if'].includes(action.type)
      ) {
        state.owned = undefined;
      }
      if (isResolvable(action)) {
        const result = evaluateResolvable(
          action,
          'action',
          makeScope(x, { params: x.params, enq }),
          '$.actions'
        );
        if (
          result &&
          typeof result === 'object' &&
          'context' in result &&
          (result as { context?: MachineContext }).context
        ) {
          context ??= {};
          Object.assign(
            context,
            (result as { context: MachineContext }).context
          );
        }
      } else if (isBuiltInActionJSON(action)) {
        switch (action.type) {
          case '@xstate.raise': {
            // Tag as external if it has a delay (from <send>, not <raise>).
            // Attach _scxmlSendId so _event.sendid can be read in expressions.
            const isExternal = action.delay !== undefined;
            const resolvedEvent = resolveValue(
              action.event,
              'actionParams',
              makeScope(x, { params: x.params }),
              '$.actions.event'
            ) as EventObject;
            const event =
              isExternal || action.id !== undefined
                ? {
                    ...resolvedEvent,
                    ...(isExternal ? { _scxmlExternal: true } : {}),
                    ...(action.id !== undefined
                      ? { _scxmlSendId: action.id }
                      : {})
                  }
                : resolvedEvent;
            enq.raise(event, {
              id: action.id,
              delay: action.delay
            });
            break;
          }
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
                makeScope(x, { params: x.params }),
                '$.actions.event'
              )
            );
            break;
          case '@xstate.assign':
            context ??= {};
            Object.assign(
              context,
              resolveValue(
                action.context,
                'transitionContext',
                makeScope(x, { params: x.params }),
                '$.actions.context'
              )
            );
            break;
          default:
            throw new Error(`Unknown built-in action: ${(action as any).type}`);
        }
      } else if (action.type === 'scxml.finalize') {
        const finalize = action as ScxmlFinalizeJSON;
        const invokeId =
          (x.event as any)._scxmlInvokeId ?? (x.event as any).actorId;
        if (invokeId === finalize.invokeId) {
          const result = executeActions(
            finalize.actions,
            { ...x, context: { ...x.context, ...context } },
            enq,
            state
          );
          if (result.context) {
            context = result.context;
          }
        }
      } else if (action.type === 'scxml.forward') {
        const child = x.children?.[(action as ScxmlForwardJSON).invokeId];
        if (child) {
          enq.sendTo(child, {
            ...x.event,
            _scxmlExternal: true
          });
        }
      } else if (action.type === 'scxml.log') {
        const scxmlAction = action as ScxmlLogJSON;
        try {
          const value = scxmlAction.expr
            ? evaluateExpr(
                { ...x.context, ...context },
                scxmlAction.expr,
                x.event,
                x.self
              )
            : undefined;
          enq.log(
            ...(scxmlAction.label ? [scxmlAction.label, value] : [value])
          );
        } catch (err) {
          raiseErrorExecution(state, 'log', err);
        }
      } else if (action.type === 'scxml.assign') {
        try {
          context = assignLocation(
            { ...x.context, ...context },
            action as ScxmlAssignJSON,
            x.event,
            parallelStateIds,
            x.self,
            (state.owned ??= new WeakSet()),
            state.loops
          );
        } catch (err) {
          raiseErrorExecution(state, 'assign', err);
        }
      } else if (action.type === 'scxml.datamodel') {
        const scxmlAction = action as ScxmlDatamodelJSON;
        context ??= {};
        for (const data of scxmlAction.data) {
          if (
            Array.isArray(x.context._xstateScxmlInputKeys) &&
            x.context._xstateScxmlInputKeys.includes(data.id)
          ) {
            continue;
          }
          if (data.src) {
            raiseErrorExecution(
              state,
              'data',
              new Error(`Unresolved data resource: ${data.src}`)
            );
            break;
          }
          if (data.expr !== undefined) {
            try {
              context[data.id] = evaluateExpr(
                { ...x.context, ...context },
                data.expr,
                x.event,
                x.self
              );
            } catch (err) {
              raiseErrorExecution(state, 'data', err);
              break;
            }
          } else if (data.content !== undefined) {
            try {
              context[data.id] = evaluateExpr(
                { ...x.context, ...context },
                data.content,
                x.event,
                x.self
              );
            } catch {
              context[data.id] = data.content.replace(/\s+/g, ' ').trim();
            }
          } else if (data.xml) {
            context[data.id] = createScxmlDomElement(data.xml);
          } else {
            if (x.context[data.id] === undefined) {
              context[data.id] = undefined;
            }
          }
        }
      } else if (action.type === 'scxml.raise') {
        const scxmlAction = action as ScxmlRaiseJSON;
        const mergedContext = { ...x.context, ...context };

        let eventType: string;
        let eventData: Record<string, unknown>;
        let target: string | undefined;
        let delay: number | undefined;
        try {
          if (
            scxmlAction.processorType &&
            ![
              'scxml',
              'http://www.w3.org/TR/scxml/#SCXMLEventProcessor'
            ].includes(scxmlAction.processorType)
          ) {
            throw new Error(
              `Unsupported send type: ${scxmlAction.processorType}`
            );
          }
          eventType = scxmlAction.eventexpr
            ? (evaluateExpr(
                mergedContext,
                scxmlAction.eventexpr,
                x.event,
                x.self
              ) as string)
            : scxmlAction.event || 'unknown';
          eventType = normalizeScxmlEventType(eventType);

          eventData = {
            type: eventType,
            _scxmlEventName: toScxmlEventName(eventType)
          };
          const payload: Record<string, unknown> = {};
          if (scxmlAction.namelist) {
            for (const name of scxmlAction.namelist) {
              payload[name] = evaluateExpr(
                mergedContext,
                name,
                x.event,
                x.self
              );
            }
          }
          if (scxmlAction.params) {
            for (const param of scxmlAction.params) {
              payload[param.name] = evaluateExpr(
                mergedContext,
                param.expr ?? param.location!,
                x.event,
                x.self
              );
            }
          }
          if (scxmlAction.content) {
            const content = scxmlAction.content;
            let contentValue: unknown;
            if (content.expr !== undefined) {
              contentValue = evaluateExpr(
                mergedContext,
                content.expr,
                x.event,
                x.self
              );
            } else if (content.xml) {
              contentValue = createScxmlDomElement(content.xml);
            } else {
              const text = content.text?.replace(/\s+/g, ' ').trim() ?? '';
              try {
                contentValue = evaluateExpr(
                  mergedContext,
                  text,
                  x.event,
                  x.self
                );
              } catch {
                contentValue = text;
              }
            }
            eventData._scxmlEventData = contentValue;
          } else if (Object.keys(payload).length) {
            Object.assign(eventData, payload);
            eventData._scxmlEventData = payload;
          }

          if (scxmlAction.idlocation) {
            const nextId = (sendCounters.get(x.self) ?? 0) + 1;
            sendCounters.set(x.self, nextId);
            const generatedId = `${x.self.sessionId}.send.${nextId}`;
            context ??= {};
            context[scxmlAction.idlocation] = generatedId;
            eventData._scxmlSendId = generatedId;
          }

          target = scxmlAction.targetexpr
            ? (evaluateExpr(
                mergedContext,
                scxmlAction.targetexpr,
                x.event,
                x.self
              ) as string)
            : scxmlAction.target;

          const isInternalTarget = target === '#_internal';
          delay = scxmlAction.delayexpr
            ? delayToMs(
                evaluateExpr(
                  mergedContext,
                  scxmlAction.delayexpr,
                  x.event,
                  x.self
                ) as string | number
              )
            : isInternalTarget
              ? undefined
              : scxmlAction.delay;
        } catch (err) {
          raiseErrorExecution(state, 'send', err);
          continue;
        }

        const isInternalTarget = target === '#_internal';
        const isParentTarget = target === '#_parent';
        if (!isInternalTarget) {
          (eventData as any)._scxmlExternal = true;
        }
        if (isParentTarget) {
          (eventData as any)._scxmlInvokeId = x.self.id;
        }

        // Validate target. SCXML targets must be '#_internal', '#_parent',
        // or '#_<id>'. A bare string without the '#_' prefix is invalid and
        // raises error.execution.
        if (
          typeof target === 'string' &&
          target.length > 0 &&
          !target.startsWith('#_')
        ) {
          raiseErrorExecution(
            state,
            'send',
            new Error(`Invalid send target: ${target}`),
            eventData._scxmlSendId as string | undefined
          );
          continue;
        }
        // Attach send id so _event.sendid can be read in expressions.
        if (
          scxmlAction.id !== undefined &&
          eventData._scxmlSendId === undefined
        ) {
          (eventData as any)._scxmlSendId = scxmlAction.id;
        }
        // Resolve target at runtime: parent, child, or self
        if (isParentTarget && x.parent) {
          // Send to parent via sendTo; pass delay if present
          enq.sendTo(
            x.parent,
            eventData as AnyEventObject,
            delay !== undefined ? { delay } : undefined
          );
        } else if (
          typeof target === 'string' &&
          target.startsWith('#_') &&
          !isParentTarget &&
          !isInternalTarget
        ) {
          // #_<invokeId> → try to send to child actor, fall back to self-raise
          const childId = target.slice(2); // strip '#_'
          const childRef = x.children?.[childId];
          if (childRef) {
            enq.sendTo(childRef, eventData as AnyEventObject);
          } else if (
            childId.startsWith('scxml_') &&
            childId !== `scxml_${x.self.sessionId}`
          ) {
            const message = `Unable to dispatch event to target: ${target}`;
            enq.raise({
              type: 'xstate.error.communication',
              error: {
                tagname: 'send',
                message,
                line: NaN,
                column: NaN,
                reason: message
              },
              _scxmlEventType: 'platform',
              _scxmlEventName: 'error.communication',
              _scxmlEventData: {
                tagname: 'send',
                message,
                line: NaN,
                column: NaN,
                reason: message
              }
            } as AnyEventObject);
          } else {
            // This SCXML session id uses the external event queue.
            (eventData as any)._scxmlExternal = true;
            enq.sendTo(x.self, eventData as AnyEventObject, {
              id: scxmlAction.id,
              delay
            });
          }
        } else {
          // #_internal uses the internal queue; self-send/no target use the
          // external event queue.
          if (isInternalTarget) {
            enq.raise(eventData as AnyEventObject, {
              id: scxmlAction.id,
              delay
            });
          } else {
            (eventData as any)._scxmlExternal = true;
            enq.sendTo(x.self, eventData as AnyEventObject, {
              id: scxmlAction.id,
              delay
            });
          }
        }
      } else if (action.type === 'scxml.cancel') {
        const scxmlAction = action as ScxmlCancelJSON;
        const mergedContext = { ...x.context, ...context };
        try {
          const sendId = evaluateExpr(
            mergedContext,
            scxmlAction.sendidexpr,
            x.event,
            x.self
          ) as string;
          if (sendId) {
            enq.cancel(sendId);
          }
        } catch {
          // ignore evaluation errors
        }
      } else if (action.type === 'scxml.script') {
        const scxmlAction = action as ScxmlScriptJSON;
        const mergedContext = { ...x.context, ...context };
        try {
          const updatedContext = executeScript(
            mergedContext,
            scxmlAction.code,
            x.self,
            scxmlAction.global ?? false
          );
          context ??= {};
          Object.assign(context, updatedContext);
        } catch (err) {
          raiseErrorExecution(state, 'script', err);
        }
      } else if (action.type === 'scxml.foreach') {
        const scxmlAction = action as ScxmlForeachJSON;
        const mergedContext = { ...x.context, ...context };
        // SCXML: `item` (and `index` if present) must be valid datamodel
        // locations — i.e. legal identifiers. Reject things like 'continue'
        // (string literal) or '7' (number).
        const isLegalIdentifier = (s: string) =>
          /^[$_a-zA-Z][$_a-zA-Z0-9]*$/.test(s);
        if (
          !isLegalIdentifier(scxmlAction.item) ||
          (scxmlAction.index && !isLegalIdentifier(scxmlAction.index))
        ) {
          raiseErrorExecution(
            state,
            'foreach',
            new Error('foreach item/index is not a legal location')
          );
          continue;
        }
        let arr: unknown;
        try {
          arr = evaluateExpr(mergedContext, scxmlAction.array, x.event, x.self);
        } catch (err) {
          raiseErrorExecution(state, 'foreach', err);
          continue;
        }
        if (!Array.isArray(arr)) {
          raiseErrorExecution(
            state,
            'foreach',
            new Error('foreach array is not iterable')
          );
          continue;
        }
        context ??= {};
        // Reversed, so that removing the next item does not move the others.
        const items = [...arr].reverse();
        (state.loops ??= []).push(items);
        for (let i = 0; items.length; i++) {
          context[scxmlAction.item] = items.pop();
          if (scxmlAction.index) {
            context[scxmlAction.index] = i;
          }
          const iterX = { ...x, context: { ...x.context, ...context } };
          const iterResult = executeActions(
            scxmlAction.actions,
            iterX,
            enq,
            state
          );
          if (iterResult.context) {
            Object.assign(context, iterResult.context);
          }
          if (state.errored) break;
        }
        state.loops.pop();
      } else if (action.type === 'scxml.block') {
        const scxmlAction = action as ScxmlBlockJSON;
        const blockX = { ...x, context: { ...x.context, ...context } };
        // Block has its own ExecState — errors don't propagate to parent.
        const blockResult = executeActions(scxmlAction.actions, blockX, enq);
        if (blockResult.context) {
          context ??= {};
          for (const key of Object.keys(blockResult.context)) {
            if (blockResult.context[key] !== x.context[key]) {
              context[key] = blockResult.context[key];
            }
          }
        }
      } else if (action.type === 'scxml.if') {
        const scxmlAction = action as ScxmlIfJSON;
        const mergedContext = { ...x.context, ...context };
        for (const branch of scxmlAction.branches) {
          let condResult: boolean;
          if (branch.cond) {
            try {
              condResult = !!evaluateExpr(
                mergedContext,
                branch.cond,
                x.event,
                x.self
              );
            } catch (err) {
              raiseErrorExecution(state, 'if', err);
              condResult = false;
            }
          } else {
            condResult = true;
          }
          if (condResult) {
            if (branch.actions.length) {
              const branchX = { ...x, context: mergedContext };
              const branchResult = executeActions(
                branch.actions,
                branchX,
                enq,
                state
              );
              if (branchResult.context) {
                context ??= {};
                for (const key of Object.keys(branchResult.context)) {
                  if (branchResult.context[key] !== x.context[key]) {
                    context[key] = branchResult.context[key];
                  }
                }
              }
            }
            break;
          }
        }
      } else {
        const params = resolveValue(
          (action as CustomActionJSON).params,
          'actionParams',
          makeScope(x, { params: x.params }),
          '$.actions.params'
        );
        const result = executeActionDefinition(
          action,
          x,
          enq,
          params,
          state,
          stack
        );
        if (result.context) {
          context ??= {};
          Object.assign(context, result.context);
        }
      }
    }
    return {
      context: context ? { ...x.context, ...context } : undefined,
      errored: state.errored
    };
  }

  function iterActions(
    actions: ActionJSON[]
  ): Action<any, any, any, any, any, any, any> {
    return (x, enq) => executeActions(actions, x, enq);
  }

  function getFinalizedGuardContext(
    context: MachineContext,
    event: AnyEventObject,
    self: AnyActorRef,
    finalizers: NonNullable<TransitionJSON['_scxml']>['finalize']
  ): MachineContext {
    const invokeId = (event as any)._scxmlInvokeId ?? (event as any).actorId;
    let finalized = context;
    for (const finalizer of finalizers ?? []) {
      if (finalizer.invokeId !== invokeId) continue;
      for (const action of finalizer.actions) {
        if (!('type' in action) || action.type !== 'scxml.assign') continue;
        finalized = assignLocation(
          finalized,
          action as ScxmlAssignJSON,
          event,
          parallelStateIds,
          self
        );
      }
    }
    return finalized;
  }

  function getTransitionConfig(
    transition: TransitionConfigJSON | TransitionConfigJSON[] | undefined
  ): any {
    if (!transition) return undefined;
    const transitions = Array.isArray(transition) ? transition : [transition];

    // Return an array of transition configs. Each SCXML transition becomes
    // a separate XState transition with its own guard and optional .to.
    // This ensures guards are evaluated by XState's evaluateCandidate (once,
    // with pre-exit context) and NOT re-evaluated in computeEntrySet.
    return transitions.map((t, index) => {
      if (isResolvable(t)) {
        return (x: any, enq: any) =>
          evaluateResolvable(
            t,
            'transition',
            makeScope(x, { enq }),
            `$.transition${transitions.length > 1 ? `[${index}]` : ''}`
          );
      }
      const targetConfig = t.target;
      const resolvedGuard = resolveCondition(
        t.guard,
        'guard',
        '$.transition.guard'
      );
      const guard =
        resolvedGuard && t._scxml?.finalize?.length
          ? (args: any) => {
              let context;
              try {
                context = getFinalizedGuardContext(
                  args.context,
                  args.event,
                  args.self,
                  t._scxml!.finalize
                );
              } catch (err) {
                queueGuardError(args.self, 'assign', err);
                return false;
              }
              return resolvedGuard({ ...args, context });
            }
          : resolvedGuard;
      const resolveTransitionContext = (x: any) =>
        t.context
          ? (resolveValue(
              t.context,
              'transitionContext',
              makeScope(x),
              '$.transition.context'
            ) as MachineContext)
          : undefined;
      const resolveTransitionInput = (x: any) =>
        t.input !== undefined
          ? resolveValue(t.input, 'input', makeScope(x), '$.transition.input')
          : undefined;
      const eventMatcher = t._scxml?.eventDescriptors
        ? (event: EventObject) =>
            t._scxml!.eventDescriptors!.some((descriptor) =>
              matchesScxmlEventDescriptor(descriptor, event)
            )
        : undefined;

      const config = {
        matches: t.matches,
        _transitionDomain: t._scxml?.type,
        _eventMatcher: eventMatcher,
        description: t.description,
        meta: t.meta,
        input: t.input !== undefined ? resolveTransitionInput : undefined,
        ...(guard && { guard })
      };
      if (!t.context && !t.actions?.length) {
        return { ...config, target: targetConfig, reenter: t.reenter };
      }

      const to = (x: any) => ({
        target: targetConfig,
        context: resolveTransitionContext(x),
        reenter: t.reenter
      });
      if (!t.actions?.length) return { ...config, to };

      // Run executable content after exit and before entry, in document order.
      transitionContent.set(to, t.actions);
      return { ...config, guard, reenter: t.reenter, to };
    });
  }

  if (json.delays) {
    for (const key of Object.keys(json.delays)) {
      const delay = json.delays[key];
      if (typeof delay === 'number') {
        resolvedSources.delays[key] = delay;
      } else if (typeof delay === 'string') {
        resolvedSources.delays[key] = delayToMs(delay);
      } else if (delay && typeof delay === 'object') {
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

  assertMachineJSON(json, resolvedSources, expressionResolver);

  const rootNodeConfig = iterNode(json);
  const contextConfig =
    json.context || json._scxmlDataIds?.length
      ? {
          context: (args: any) => {
            const input =
              json._scxmlDataIds?.length &&
              args.input &&
              typeof args.input === 'object'
                ? args.input
                : undefined;
            return {
              ...Object.fromEntries(
                (json._scxmlDataIds ?? []).map((id) => [id, undefined])
              ),
              ...(json.context &&
                (resolveValue(
                  json.context,
                  'context',
                  args,
                  '$.context'
                ) as MachineContext)),
              ...input,
              ...(input && { _xstateScxmlInputKeys: Object.keys(input) })
            };
          }
        }
      : {};

  const machine = createMachineFromCompiledConfig({
    ...rootNodeConfig,
    ...contextConfig,
    version: json.version
  }) as unknown as AnyStateMachine;
  const parallelStateIds = new Set<string>();
  function collectParallelStateIds(node: AnyStateMachine['root']): void {
    if (node.type === 'parallel') {
      parallelStateIds.add(node.id);
    }
    for (const child of Object.values(node.states)) {
      collectParallelStateIds(child);
    }
  }
  collectParallelStateIds(machine.root);

  function evaluateExpr(
    context: MachineContext,
    expr: string,
    event: AnyEventObject | null,
    self?: AnyActorRef
  ): unknown {
    return evaluateScxmlExpression(
      context,
      expr,
      event,
      parallelStateIds,
      self
    );
  }

  // Register SCXML guard sources
  const providedGuards: Record<string, (args: any, params: any) => boolean> = {
    'scxml.cond': ({ context, event, self, _snapshot }: any, params: any) => {
      const expr = params?.expr as string;
      if (!expr) return true;
      const previousStates = scxmlTransitionStates.get(self);
      try {
        // `In(...)` must see this microstep's states, not the last published ones.
        if (_snapshot) {
          scxmlTransitionStates.set(
            self,
            _snapshot.nodes.map((node: any) => node.id)
          );
        }
        return !!evaluateExpr(context, expr, event, self);
      } catch (err) {
        // Per SCXML spec, a cond that fails to evaluate is treated as false
        // AND raises error.execution. We can't enqueue from a guard, so
        // queue it for the current microstep to drain, even without entry.
        queueGuardError(self, 'cond', err);
        return false;
      } finally {
        if (previousStates) scxmlTransitionStates.set(self, previousStates);
        else scxmlTransitionStates.delete(self);
      }
    }
  };
  const provided = machine.provide({
    actions: resolvedSources.actions,
    actors: resolvedSources.actors,
    guards: {
      ...providedGuards,
      ...resolvedSources.guards
    },
    delays: resolvedSources.delays
  });

  provided._microstepHooks = {
    begin(self) {
      getScratch(self).pendingPlatformErrors = [];
    },
    transitionContent(transitions, activeStates) {
      const blocks = [...transitions]
        .sort((a, b) => a.source.order - b.source.order)
        .flatMap((transition) => {
          const block = transition.to && transitionContent.get(transition.to);
          return block?.length ? [block] : [];
        });
      if (!blocks.length) return undefined;
      return (x, enq) => {
        scxmlTransitionStates.set(
          x.self,
          activeStates.map((state) => state.id)
        );
        try {
          let context = x.context;
          for (const block of blocks) {
            const result = executeActions(block, { ...x, context }, enq);
            context = result.context ?? context;
          }
          return { context };
        } finally {
          scxmlTransitionStates.delete(x.self);
        }
      };
    },
    drain(self) {
      const scratch = getScratch(self);
      const errors = scratch.pendingPlatformErrors;
      scratch.pendingPlatformErrors = [];
      return errors.map((error) => ({
        type: 'xstate.error.execution',
        error,
        _scxmlEventType: 'platform',
        _scxmlEventName: 'error.execution',
        _scxmlEventData: error
      }));
    }
  };

  // Keep the original JSON so `machineToJSON(machine)`
  // round-trip losslessly.
  (provided as any)._json = json;
  return provided;
}

function isBuiltInActionJSON(action: ActionJSON): action is BuiltInActionJSON {
  return !isResolvable(action) && action.type.startsWith('@xstate.');
}
