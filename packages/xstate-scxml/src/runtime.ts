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
const scxmlDatamodelFunctions = new WeakSet<object>();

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

/** Evaluates an SCXML expression with context variables available via `with`. */
function evaluateExpr(
  context: MachineContext,
  expr: string,
  event: AnyEventObject | null,
  self?: AnyActorRef,
  previewEnvironment?: { declarations: string[] }
): unknown {
  const normalizedExpr = expr.replace(/;+\s*$/, '');
  const sessionId = (self as any)?.sessionId ?? 'session_scxml';
  const machineName = self ? (scxmlMachineNames.get(self) ?? '') : '';
  const dataContext = Object.fromEntries(
    Object.entries(context).filter(([key]) => !SCXML_SYSTEM_VARIABLES.has(key))
  );
  const scriptDeclarations = previewEnvironment
    ? previewEnvironment.declarations
    : self
      ? (scxmlScriptEnvironments.get(self)?.declarations ?? [])
      : [];
  const fnBody = `
${scriptDeclarations.join('\n')}
with (context) {
  return (${normalizedExpr});
}
  `.trim();
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function(
    'context',
    '_event',
    '_sessionid',
    '_name',
    '_ioprocessors',
    'In',
    fnBody
  );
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
  // For xstate.done.* events, _event.data is the `output` payload (matches
  // SCXML's done event semantics where data is the donedata).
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
          ? (event as any).output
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

const ECMASCRIPT_IDENTIFIER_START = /[$_\p{ID_Start}]/u;
const ECMASCRIPT_IDENTIFIER_PART = /[$_\u200C\u200D\p{ID_Continue}]/u;
const REGEX_PREFIX_KEYWORDS = new Set([
  'case',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'return',
  'throw',
  'typeof',
  'void'
]);

function isJsIdentifierStart(source: string, index: number): boolean {
  const codePoint = source.codePointAt(index);
  return (
    codePoint !== undefined &&
    ECMASCRIPT_IDENTIFIER_START.test(String.fromCodePoint(codePoint))
  );
}

function isJsIdentifierPart(source: string, index: number): boolean {
  const codePoint = source.codePointAt(index);
  return (
    codePoint !== undefined &&
    ECMASCRIPT_IDENTIFIER_PART.test(String.fromCodePoint(codePoint))
  );
}

function skipJsIdentifier(source: string, index: number): number {
  let current = index;
  while (current < source.length) {
    const codePoint = source.codePointAt(current)!;
    const char = String.fromCodePoint(codePoint);
    if (!ECMASCRIPT_IDENTIFIER_PART.test(char)) break;
    current += char.length;
  }
  return current;
}

function skipJsQuotedString(source: string, index: number): number {
  const quote = source[index]!;
  let current = index + 1;
  while (current < source.length) {
    const char = source[current];
    if (char === '\\') {
      current += 2;
      continue;
    }
    if (char === '\n' || char === '\r') return -1;
    if (char === quote) return current + 1;
    current++;
  }
  return -1;
}

function skipJsLineComment(source: string, index: number): number {
  let current = index + 2;
  while (current < source.length) {
    const char = source[current];
    if (
      char === '\n' ||
      char === '\r' ||
      char === '\u2028' ||
      char === '\u2029'
    ) {
      break;
    }
    current++;
  }
  return current;
}

function skipJsBlockComment(source: string, index: number): number {
  const end = source.indexOf('*/', index + 2);
  return end === -1 ? -1 : end + 2;
}

function skipJsRegexLiteral(source: string, index: number): number {
  let current = index + 1;
  let inCharacterClass = false;
  while (current < source.length) {
    const char = source[current];
    if (char === '\\') {
      current += 2;
      continue;
    }
    if (
      char === '\n' ||
      char === '\r' ||
      char === '\u2028' ||
      char === '\u2029'
    ) {
      return -1;
    }
    if (char === '[') {
      inCharacterClass = true;
      current++;
      continue;
    }
    if (char === ']') {
      inCharacterClass = false;
      current++;
      continue;
    }
    if (char === '/' && !inCharacterClass) {
      current++;
      while (current < source.length && isJsIdentifierPart(source, current)) {
        const codePoint = source.codePointAt(current)!;
        current += String.fromCodePoint(codePoint).length;
      }
      return current;
    }
    current++;
  }
  return -1;
}

/**
 * Scans a JavaScript expression starting at `index` until the matching `]` or
 * `}`, skipping strings, template literals, comments and regular expressions.
 * Returns the index immediately after the closing delimiter, or -1.
 */
function scanToClosingDelimiter(
  source: string,
  index: number,
  closing: ']' | '}'
): number {
  let depth = closing === '}' ? 1 : 0;
  let canStartRegex = true;
  let afterPropertyDot = false;
  let current = index;

  while (current < source.length) {
    const char = source[current]!;
    if (char === "'" || char === '"') {
      const end = skipJsQuotedString(source, current);
      if (end === -1) return -1;
      current = end;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '`') {
      const end = skipJsTemplateLiteral(source, current);
      if (end === -1) return -1;
      current = end;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '/') {
      const next = source[current + 1];
      if (next === '/') {
        current = skipJsLineComment(source, current);
        continue;
      }
      if (next === '*') {
        const end = skipJsBlockComment(source, current);
        if (end === -1) return -1;
        current = end;
        continue;
      }
      if (canStartRegex) {
        const end = skipJsRegexLiteral(source, current);
        if (end === -1) return -1;
        current = end;
        canStartRegex = false;
        afterPropertyDot = false;
        continue;
      }
      current++;
      canStartRegex = true;
      afterPropertyDot = false;
      continue;
    }
    if (char === '[') {
      if (closing === ']') depth++;
      current++;
      canStartRegex = true;
      afterPropertyDot = false;
      continue;
    }
    if (char === ']') {
      if (closing === ']') {
        depth--;
        if (depth === 0) return current + 1;
      }
      current++;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '{') {
      if (closing === '}') depth++;
      current++;
      canStartRegex = true;
      afterPropertyDot = false;
      continue;
    }
    if (char === '}') {
      if (closing === '}') {
        depth--;
        if (depth === 0) return current + 1;
      }
      current++;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '(') {
      current++;
      canStartRegex = true;
      afterPropertyDot = false;
      continue;
    }
    if (char === ')') {
      current++;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (/\s/.test(char)) {
      current++;
      continue;
    }
    if (isJsIdentifierStart(source, current)) {
      const start = current;
      current = skipJsIdentifier(source, current);
      const word = source.slice(start, current);
      canStartRegex = !afterPropertyDot && REGEX_PREFIX_KEYWORDS.has(word);
      afterPropertyDot = false;
      continue;
    }
    if (
      (char >= '0' && char <= '9') ||
      (char === '.' &&
        source[current + 1] !== undefined &&
        source[current + 1]! >= '0' &&
        source[current + 1]! <= '9')
    ) {
      current++;
      while (
        current < source.length &&
        /[0-9a-zA-Z_.]/.test(source[current]!)
      ) {
        current++;
      }
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (
      (char === '+' && source[current + 1] === '+') ||
      (char === '-' && source[current + 1] === '-')
    ) {
      current += 2;
      afterPropertyDot = false;
      continue;
    }
    if (
      char === '.' &&
      source[current + 1] === '.' &&
      source[current + 2] === '.'
    ) {
      current += 3;
      canStartRegex = true;
      afterPropertyDot = false;
      continue;
    }
    if (char === '.') {
      current++;
      canStartRegex = false;
      afterPropertyDot = true;
      continue;
    }
    current++;
    canStartRegex = true;
    afterPropertyDot = false;
  }
  return -1;
}

function skipJsTemplateLiteral(source: string, index: number): number {
  let current = index + 1;
  while (current < source.length) {
    const char = source[current];
    if (char === '\\') {
      current += 2;
      continue;
    }
    if (char === '`') return current + 1;
    if (char === '$' && source[current + 1] === '{') {
      const end = scanToClosingDelimiter(source, current + 2, '}');
      if (end === -1) return -1;
      current = end;
      continue;
    }
    current++;
  }
  return -1;
}

function findClosingBracket(source: string, openIndex: number): number {
  const end = scanToClosingDelimiter(source, openIndex, ']');
  return end === -1 ? -1 : end - 1;
}

/**
 * Parses an SCXML `assign` location (an ECMAScript member expression) into
 * property keys and assigns the value while resolving each receiver before
 * evaluating its computed key.
 */
function assignAtLocation(
  context: MachineContext,
  location: string,
  event: AnyEventObject | null,
  self: AnyActorRef | undefined,
  value: unknown,
  previewEnvironment?: { declarations: string[] }
): string[] {
  const source = location.trim();
  let index = 0;

  const skipWhitespace = () => {
    while (index < source.length && /\s/.test(source[index]!)) {
      index++;
    }
  };
  const readIdentifier = () => {
    if (!isJsIdentifierStart(source, index)) return undefined;
    const start = index;
    index += String.fromCodePoint(source.codePointAt(index)!).length;
    while (index < source.length && isJsIdentifierPart(source, index)) {
      const codePoint = source.codePointAt(index)!;
      index += String.fromCodePoint(codePoint).length;
    }
    return source.slice(start, index);
  };

  const readKey = (): string => {
    skipWhitespace();
    const token = source[index];
    if (token === '.') {
      index++;
      skipWhitespace();
      const segment = readIdentifier();
      if (!segment) {
        throw new Error(`Invalid assign location: ${location}`);
      }
      return segment;
    }
    if (token === '[') {
      const closeIndex = findClosingBracket(source, index);
      if (closeIndex === -1) {
        throw new Error(`Invalid assign location: ${location}`);
      }
      const expression = source.slice(index + 1, closeIndex).trim();
      if (!expression) {
        throw new Error(`Invalid assign location: ${location}`);
      }
      index = closeIndex + 1;
      const key = evaluateExpr(
        context,
        expression,
        event,
        self,
        previewEnvironment
      );
      if (typeof key === 'symbol') {
        throw new Error(`Invalid assign location: ${location}`);
      }
      return String(key);
    }
    throw new Error(`Invalid assign location: ${location}`);
  };

  skipWhitespace();
  const root = readIdentifier();
  if (!root) {
    throw new Error(`Invalid assign location: ${location}`);
  }
  if (SCXML_SYSTEM_VARIABLES.has(root)) {
    throw new Error(`Cannot assign to SCXML system variable: ${location}`);
  }
  const path = [root];

  skipWhitespace();
  if (index >= source.length) {
    context[root] = value;
    return path;
  }

  let receiver: any = context[root];
  if (!receiver || typeof receiver !== 'object') {
    throw new Error(`Invalid assign location: ${location}`);
  }

  while (true) {
    const key = readKey();
    if (key === '__proto__') {
      throw new Error(`Invalid assign location: ${location}`);
    }
    path.push(key);
    skipWhitespace();
    if (index >= source.length) {
      receiver[key] = value;
      return path;
    }
    if (!Object.prototype.hasOwnProperty.call(receiver, key)) {
      throw new Error(`Invalid assign location: ${location}`);
    }
    const child = receiver[key];
    if (!child || typeof child !== 'object') {
      throw new Error(`Invalid assign location: ${location}`);
    }
    receiver = child;
  }
}

interface DatamodelComparison {
  previousToNext: Map<object, object>;
  nextToPrevious: Map<object, object>;
}

function copyOwnEnumerableProperties(
  source: object,
  target: object,
  clone: (value: unknown) => unknown
): void {
  for (const key of Object.keys(source)) {
    Object.defineProperty(target, key, {
      value: clone(Reflect.get(source, key)),
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
}

function compareOwnProperties(
  a: object,
  b: object,
  seen: DatamodelComparison,
  added: Array<[object, object]>
): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(b, key) ||
      !compareDatamodelValues(
        Reflect.get(a, key),
        Reflect.get(b, key),
        seen,
        added
      )
    ) {
      return false;
    }
  }
  return true;
}

function compareDatamodelValues(
  a: unknown,
  b: unknown,
  seen: DatamodelComparison,
  added: Array<[object, object]>
): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) {
    return false;
  }

  const mappedNext = seen.previousToNext.get(a);
  if (mappedNext !== undefined) return mappedNext === b;
  const mappedPrevious = seen.nextToPrevious.get(b);
  if (mappedPrevious !== undefined) return mappedPrevious === a;

  const mapPair = () => {
    seen.previousToNext.set(a, b);
    seen.nextToPrevious.set(b, a);
    added.push([a, b]);
  };

  if (a instanceof Date || b instanceof Date) {
    if (!(a instanceof Date) || !(b instanceof Date)) return false;
    mapPair();
    return (
      a.getTime() === b.getTime() && compareOwnProperties(a, b, seen, added)
    );
  }
  if (a instanceof RegExp || b instanceof RegExp) {
    if (!(a instanceof RegExp) || !(b instanceof RegExp)) return false;
    mapPair();
    return (
      a.source === b.source &&
      a.flags === b.flags &&
      a.lastIndex === b.lastIndex &&
      compareOwnProperties(a, b, seen, added)
    );
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map) || !(b instanceof Map)) return false;
    if (a.size !== b.size) return false;
    mapPair();
    const aEntries = a.entries();
    const bEntries = b.entries();
    for (let index = 0; index < a.size; index++) {
      const aEntry = aEntries.next().value as [unknown, unknown];
      const bEntry = bEntries.next().value as [unknown, unknown];
      if (
        !compareDatamodelValues(aEntry[0], bEntry[0], seen, added) ||
        !compareDatamodelValues(aEntry[1], bEntry[1], seen, added)
      ) {
        return false;
      }
    }
    return compareOwnProperties(a, b, seen, added);
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set) || !(b instanceof Set)) return false;
    if (a.size !== b.size) return false;
    mapPair();
    const aValues = a.values();
    const bValues = b.values();
    for (let index = 0; index < a.size; index++) {
      const aValue = aValues.next().value;
      const bValue = bValues.next().value;
      if (!compareDatamodelValues(aValue, bValue, seen, added)) {
        return false;
      }
    }
    return compareOwnProperties(a, b, seen, added);
  }

  const aIsArray = Array.isArray(a);
  const bIsArray = Array.isArray(b);
  if (aIsArray !== bIsArray) return false;
  const aPrototype = Object.getPrototypeOf(a);
  const bPrototype = Object.getPrototypeOf(b);
  if (aPrototype !== bPrototype) return false;
  if (!aIsArray && aPrototype !== Object.prototype && aPrototype !== null) {
    return false;
  }
  if (aIsArray && (a as unknown[]).length !== (b as unknown[]).length) {
    return false;
  }

  mapPair();
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (
      !Object.prototype.hasOwnProperty.call(b, key) ||
      !compareDatamodelValues(
        Reflect.get(a, key),
        Reflect.get(b, key),
        seen,
        added
      )
    ) {
      return false;
    }
  }
  return true;
}

function datamodelValuesEqual(
  a: unknown,
  b: unknown,
  seen: DatamodelComparison
): boolean {
  const added: Array<[object, object]> = [];
  const equal = compareDatamodelValues(a, b, seen, added);
  if (!equal) {
    for (const [previous, next] of added) {
      seen.previousToNext.delete(previous);
      seen.nextToPrevious.delete(next);
    }
  }
  return equal;
}

function hasUnresolvedReference(
  root: unknown,
  seen: DatamodelComparison,
  workingObjects: WeakSet<object>,
  resolved: WeakMap<object, unknown>
): boolean {
  const visited = new WeakSet<object>();
  const visit = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    if (seen.nextToPrevious.has(value)) {
      return seen.nextToPrevious.get(value) !== value;
    }
    if (resolved.has(value)) return resolved.get(value) !== value;
    if (workingObjects.has(value)) return true;
    if (visited.has(value)) return false;
    visited.add(value);
    const visitOwn = () => {
      for (const key of Object.keys(value)) {
        if (visit(Reflect.get(value, key))) return true;
      }
      return false;
    };
    if (value instanceof Map) {
      for (const [key, entryValue] of value) {
        if (visit(key) || visit(entryValue)) return true;
      }
      return visitOwn();
    }
    if (value instanceof Set) {
      for (const entry of value) {
        if (visit(entry)) return true;
      }
      return visitOwn();
    }
    if (value instanceof Date || value instanceof RegExp) return visitOwn();
    const prototype = Object.getPrototypeOf(value);
    if (
      !Array.isArray(value) &&
      prototype !== Object.prototype &&
      prototype !== null
    ) {
      return false;
    }
    return visitOwn();
  };
  return visit(root);
}

function resolveCommittedValue(
  value: unknown,
  seen: DatamodelComparison,
  workingObjects: WeakSet<object>,
  resolved: WeakMap<object, unknown>
): unknown {
  if (!value || typeof value !== 'object') return value;
  if (seen.nextToPrevious.has(value)) {
    return seen.nextToPrevious.get(value);
  }
  if (resolved.has(value)) return resolved.get(value);
  if (
    !workingObjects.has(value) &&
    !hasUnresolvedReference(value, seen, workingObjects, resolved)
  ) {
    return value;
  }
  if (value instanceof Date) {
    const copy = new Date(value.getTime());
    resolved.set(value, copy);
    copyOwnEnumerableProperties(value, copy, (entry) =>
      resolveCommittedValue(entry, seen, workingObjects, resolved)
    );
    return copy;
  }
  if (value instanceof RegExp) {
    const copy = new RegExp(value.source, value.flags);
    copy.lastIndex = value.lastIndex;
    resolved.set(value, copy);
    copyOwnEnumerableProperties(value, copy, (entry) =>
      resolveCommittedValue(entry, seen, workingObjects, resolved)
    );
    return copy;
  }
  if (value instanceof Map) {
    const copy = new Map<unknown, unknown>();
    resolved.set(value, copy);
    for (const [key, entryValue] of value) {
      copy.set(
        resolveCommittedValue(key, seen, workingObjects, resolved),
        resolveCommittedValue(entryValue, seen, workingObjects, resolved)
      );
    }
    copyOwnEnumerableProperties(value, copy, (entry) =>
      resolveCommittedValue(entry, seen, workingObjects, resolved)
    );
    return copy;
  }
  if (value instanceof Set) {
    const copy = new Set<unknown>();
    resolved.set(value, copy);
    for (const entry of value) {
      copy.add(resolveCommittedValue(entry, seen, workingObjects, resolved));
    }
    copyOwnEnumerableProperties(value, copy, (entry) =>
      resolveCommittedValue(entry, seen, workingObjects, resolved)
    );
    return copy;
  }
  const isArray = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (!isArray && prototype !== Object.prototype && prototype !== null) {
    return value;
  }
  const copy: Record<string, unknown> | unknown[] = isArray
    ? new Array(value.length)
    : Object.create(prototype);
  resolved.set(value, copy);
  for (const key of Object.keys(value)) {
    Object.defineProperty(copy, key, {
      value: resolveCommittedValue(
        Reflect.get(value, key),
        seen,
        workingObjects,
        resolved
      ),
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  return copy;
}

function getChangedDatamodelRoots(
  previous: MachineContext,
  next: MachineContext,
  workingObjects: WeakSet<object>
): Array<[string, unknown]> {
  const seen: DatamodelComparison = {
    previousToNext: new Map(),
    nextToPrevious: new Map()
  };
  const keys = new Set([...Object.keys(previous), ...Object.keys(next)]);
  const changedRoots: string[] = [];
  for (const key of keys) {
    const hadKey = Object.prototype.hasOwnProperty.call(previous, key);
    const hasKey = Object.prototype.hasOwnProperty.call(next, key);
    if (
      hadKey !== hasKey ||
      !datamodelValuesEqual(previous[key], next[key], seen)
    ) {
      changedRoots.push(key);
    }
  }
  const resolved = new WeakMap<object, unknown>();
  return changedRoots.map((key) => [
    key,
    resolveCommittedValue(next[key], seen, workingObjects, resolved)
  ]);
}

function cloneDatamodelValue(
  value: unknown,
  seen = new WeakMap<object, unknown>(),
  workingObjects?: WeakSet<object>
): unknown {
  if (!value || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (value instanceof Date) {
    const clone = new Date(value.getTime());
    seen.set(value, clone);
    workingObjects?.add(clone);
    copyOwnEnumerableProperties(value, clone, (entry) =>
      cloneDatamodelValue(entry, seen, workingObjects)
    );
    return clone;
  }
  if (value instanceof RegExp) {
    const clone = new RegExp(value.source, value.flags);
    clone.lastIndex = value.lastIndex;
    seen.set(value, clone);
    workingObjects?.add(clone);
    copyOwnEnumerableProperties(value, clone, (entry) =>
      cloneDatamodelValue(entry, seen, workingObjects)
    );
    return clone;
  }
  if (value instanceof Map) {
    const clone = new Map<unknown, unknown>();
    seen.set(value, clone);
    workingObjects?.add(clone);
    for (const [key, entryValue] of value) {
      clone.set(
        cloneDatamodelValue(key, seen, workingObjects),
        cloneDatamodelValue(entryValue, seen, workingObjects)
      );
    }
    copyOwnEnumerableProperties(value, clone, (entry) =>
      cloneDatamodelValue(entry, seen, workingObjects)
    );
    return clone;
  }
  if (value instanceof Set) {
    const clone = new Set<unknown>();
    seen.set(value, clone);
    workingObjects?.add(clone);
    for (const entry of value) {
      clone.add(cloneDatamodelValue(entry, seen, workingObjects));
    }
    copyOwnEnumerableProperties(value, clone, (entry) =>
      cloneDatamodelValue(entry, seen, workingObjects)
    );
    return clone;
  }
  const prototype = Object.getPrototypeOf(value);
  if (
    !Array.isArray(value) &&
    prototype !== Object.prototype &&
    prototype !== null
  ) {
    return value;
  }
  const clone: Record<string, unknown> | unknown[] = Array.isArray(value)
    ? new Array(value.length)
    : Object.create(prototype);
  seen.set(value, clone);
  workingObjects?.add(clone);
  for (const key of Object.keys(value)) {
    Object.defineProperty(clone, key, {
      value: cloneDatamodelValue(Reflect.get(value, key), seen, workingObjects),
      writable: true,
      enumerable: true,
      configurable: true
    });
  }
  return clone;
}

const SCRIPT_PREVIEW_SAFE_GLOBALS = new Set([
  'Object',
  'Array',
  'ArrayBuffer',
  'DataView',
  'Int8Array',
  'Uint8Array',
  'Uint8ClampedArray',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float32Array',
  'Float64Array',
  'BigInt64Array',
  'BigUint64Array',
  'SharedArrayBuffer',
  'String',
  'Number',
  'Boolean',
  'Math',
  'JSON',
  'Date',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'RegExp',
  'Error',
  'TypeError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'URIError',
  'EvalError',
  'AggregateError',
  'Symbol',
  'BigInt',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'encodeURI',
  'encodeURIComponent',
  'decodeURI',
  'decodeURIComponent'
]);

type PreviewFunction = (...args: any[]) => any;

function createInertPreviewValue(): any {
  const target = function () {};
  const inert: any = new Proxy(target, {
    apply: () => inert,
    construct: () => inert,
    get: (_target, property) => {
      if (property === Symbol.toPrimitive) return () => 0;
      if (property === 'toString') return () => '';
      if (property === 'valueOf') return () => 0;
      if (property === 'then') return undefined;
      if (property === Symbol.iterator) return function* () {};
      return inert;
    },
    set: () => true
  });
  return inert;
}

function createBlockedPreviewFunction(inert: any): any {
  const blocked: any = new Proxy(function () {}, {
    apply: () => inert,
    construct: () => inert,
    get: (_target, property) => {
      if (property === Symbol.toPrimitive) return () => 0;
      if (property === 'toString') return () => '';
      if (property === 'valueOf') return () => 0;
      if (property === 'then') return undefined;
      return blocked;
    },
    set: () => true
  });
  return blocked;
}

/**
 * Prevents guarded previews from mutating host built-ins or reaching the real
 * Function constructor while still allowing ordinary computations.
 */
function enterPreviewSandbox(): {
  thisValue: object;
  restore: () => void;
} {
  const inert = createInertPreviewValue();
  const blockedFunction = createBlockedPreviewFunction(inert);
  const nativeDefineProperty = Object.defineProperty;
  const nativeGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
  const nativeGetPrototypeOf = Object.getPrototypeOf;
  const nativeSetPrototypeOf = Object.setPrototypeOf;
  const nativeOwnKeys = Reflect.ownKeys;
  const nativeDeleteProperty = Reflect.deleteProperty;
  const nativeObjectIs = Object.is;

  const targets = new Set<object>();
  const addObject = (value: unknown) => {
    let current = value;
    while (
      current !== null &&
      (typeof current === 'object' || typeof current === 'function') &&
      !targets.has(current as object)
    ) {
      targets.add(current as object);
      current = nativeGetPrototypeOf(current);
    }
  };

  for (const name of SCRIPT_PREVIEW_SAFE_GLOBALS) {
    const value = (globalThis as Record<string, unknown>)[name];
    addObject(value);
    if (typeof value === 'function' && value.prototype) {
      addObject(value.prototype);
    }
  }
  const previewFunctionSamples = [
    function* () {},
    async function () {},
    async function* () {}
  ];
  for (const sample of previewFunctionSamples) {
    addObject(nativeGetPrototypeOf(sample));
  }

  const snapshots = [...targets].map((target) => {
    const descriptors = new Map<PropertyKey, PropertyDescriptor>();
    for (const key of nativeOwnKeys(target)) {
      const descriptor = nativeGetOwnPropertyDescriptor(target, key);
      if (descriptor) descriptors.set(key, descriptor);
    }
    return {
      target,
      prototype: nativeGetPrototypeOf(target),
      descriptors
    };
  });

  const patchConstructor = (prototype: unknown) => {
    if (
      !prototype ||
      (typeof prototype !== 'object' && typeof prototype !== 'function')
    ) {
      return;
    }
    const descriptor = nativeGetOwnPropertyDescriptor(
      prototype as object,
      'constructor'
    );
    if (descriptor && 'value' in descriptor && descriptor.configurable) {
      nativeDefineProperty(prototype as object, 'constructor', {
        ...descriptor,
        value: blockedFunction
      });
    }
  };
  patchConstructor(Function.prototype);
  for (const sample of previewFunctionSamples) {
    patchConstructor(nativeGetPrototypeOf(sample));
  }

  const isProtectedTarget = (value: unknown): boolean =>
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    targets.has(value as object);
  const patchObjectMethod = (
    name: string,
    createReplacement: (original: any) => any
  ) => {
    const descriptor = nativeGetOwnPropertyDescriptor(Object, name);
    if (!descriptor || !('value' in descriptor)) return;
    nativeDefineProperty(Object, name, {
      ...descriptor,
      value: createReplacement(descriptor.value)
    });
  };
  patchObjectMethod(
    'defineProperty',
    (original) =>
      function (target: unknown, key: PropertyKey, descriptor: any) {
        if (isProtectedTarget(target)) return target;
        return original(target, key, descriptor);
      }
  );
  patchObjectMethod(
    'defineProperties',
    (original) =>
      function (target: unknown, descriptors: any) {
        if (isProtectedTarget(target)) return target;
        return original(target, descriptors);
      }
  );
  patchObjectMethod(
    'setPrototypeOf',
    (original) =>
      function (target: unknown, prototype: unknown) {
        if (isProtectedTarget(target)) return target;
        return original(target, prototype);
      }
  );
  for (const method of ['preventExtensions', 'seal', 'freeze']) {
    patchObjectMethod(
      method,
      (original) =>
        function (target: unknown) {
          if (isProtectedTarget(target)) return target;
          return original(target);
        }
    );
  }

  const sameDescriptor = (
    a: PropertyDescriptor,
    b: PropertyDescriptor
  ): boolean => {
    if (a.configurable !== b.configurable || a.enumerable !== b.enumerable) {
      return false;
    }
    if ('value' in a || 'value' in b) {
      return (
        'value' in a &&
        'value' in b &&
        a.writable === b.writable &&
        nativeObjectIs(a.value, b.value)
      );
    }
    return nativeObjectIs(a.get, b.get) && nativeObjectIs(a.set, b.set);
  };

  let restored = false;
  return {
    thisValue: inert,
    restore() {
      if (restored) return;
      restored = true;
      for (const { target, prototype, descriptors } of snapshots) {
        try {
          if (nativeGetPrototypeOf(target) !== prototype) {
            nativeSetPrototypeOf(target, prototype);
          }
        } catch {
          // ignore
        }
        for (const key of nativeOwnKeys(target)) {
          if (!descriptors.has(key)) {
            try {
              nativeDeleteProperty(target, key);
            } catch {
              // ignore
            }
          }
        }
        for (const [key, descriptor] of descriptors) {
          try {
            const current = nativeGetOwnPropertyDescriptor(target, key);
            if (!current || !sameDescriptor(current, descriptor)) {
              nativeDefineProperty(target, key, descriptor);
            }
          } catch {
            // ignore
          }
        }
      }
    }
  };
}

function createPreviewScope(localNames: Set<string>): object {
  const inert = createInertPreviewValue();
  return new Proxy(Object.create(null), {
    has: (_target, property) =>
      typeof property === 'string' && !localNames.has(property),
    get: (_target, property) => {
      if (typeof property !== 'string') return undefined;
      if (property === 'undefined') return undefined;
      if (property === 'NaN') return NaN;
      if (property === 'Infinity') return Infinity;
      if (SCRIPT_PREVIEW_SAFE_GLOBALS.has(property)) {
        return (globalThis as Record<string, unknown>)[property];
      }
      return inert;
    },
    set: () => true
  });
}

function isClonedDatamodelContainer(value: object): boolean {
  if (
    Array.isArray(value) ||
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    value instanceof Set
  ) {
    return true;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

interface PreviewFunctionRuntime {
  implementations: PreviewFunction[];
  computedSources: string[];
}

function normalizePreviewFunctionSource(source: string): string | undefined {
  const trimmed = source.trim();
  if (!trimmed || trimmed.includes('[native code]')) return undefined;
  if (
    trimmed.startsWith('function') ||
    trimmed.startsWith('async function') ||
    trimmed.startsWith('class') ||
    trimmed.startsWith('(') ||
    trimmed.includes('=>')
  ) {
    return `(${trimmed})`;
  }
  const methodMatch = /^(async\s+)?([$_a-zA-Z][$_a-zA-Z0-9]*)\s*\(/.exec(
    trimmed
  );
  if (methodMatch) {
    return `({${trimmed}}).${methodMatch[2]}`;
  }
  return `(${trimmed})`;
}

function isolatePreviewFunctions(
  root: unknown,
  originalByStub: WeakMap<PreviewFunction, PreviewFunction>,
  runtime: PreviewFunctionRuntime
): void {
  const stubByOriginal = new WeakMap<object, PreviewFunction>();
  const seen = new WeakSet<object>();
  const visit = (value: unknown): unknown => {
    if (typeof value === 'function') {
      const original = value as PreviewFunction;
      let stub = stubByOriginal.get(original);
      if (!stub) {
        let computedSource: string | undefined;
        if (scxmlDatamodelFunctions.has(original)) {
          try {
            computedSource = normalizePreviewFunctionSource(
              Function.prototype.toString.call(original)
            );
          } catch {
            computedSource = undefined;
          }
        }
        if (computedSource !== undefined) {
          const index = runtime.computedSources.length;
          runtime.computedSources.push(computedSource);
          stub = function (this: unknown, ...args: unknown[]) {
            const implementation = runtime.implementations[index];
            if (typeof implementation !== 'function') return undefined;
            return implementation.apply(this, args);
          };
        } else {
          stub = function () {
            return undefined;
          };
        }
        stubByOriginal.set(original, stub);
        originalByStub.set(stub, original);
      }
      return stub;
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    if (!isClonedDatamodelContainer(value)) return value;
    if (value instanceof Map) {
      const entries = [...value.entries()];
      value.clear();
      for (const [key, entryValue] of entries) {
        value.set(visit(key), visit(entryValue));
      }
    } else if (value instanceof Set) {
      const entries = [...value.values()];
      value.clear();
      for (const entry of entries) {
        value.add(visit(entry));
      }
    }
    for (const key of Object.keys(value)) {
      const current = Reflect.get(value, key);
      const next = visit(current);
      if (!Object.is(current, next)) {
        Reflect.set(value, key, next);
      }
    }
    return value;
  };
  visit(root);
}

function restorePreviewFunctions(
  root: unknown,
  originalByStub: WeakMap<PreviewFunction, PreviewFunction>
): unknown {
  const seen = new WeakSet<object>();
  const visit = (value: unknown): unknown => {
    if (typeof value === 'function') {
      return originalByStub.get(value as PreviewFunction) ?? value;
    }
    if (!value || typeof value !== 'object' || seen.has(value)) return value;
    seen.add(value);
    if (!isClonedDatamodelContainer(value)) return value;
    if (value instanceof Map) {
      const entries = [...value.entries()];
      value.clear();
      for (const [key, entryValue] of entries) {
        value.set(visit(key), visit(entryValue));
      }
    } else if (value instanceof Set) {
      const entries = [...value.values()];
      value.clear();
      for (const entry of entries) {
        value.add(visit(entry));
      }
    }
    for (const key of Object.keys(value)) {
      const current = Reflect.get(value, key);
      const next = visit(current);
      if (!Object.is(current, next)) {
        Reflect.set(value, key, next);
      }
    }
    return value;
  };
  return visit(root);
}

function collectVarBindingNames(source: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const addName = (name: string) => {
    if (name && !seen.has(name)) {
      seen.add(name);
      names.push(name);
    }
  };
  let index = 0;

  const skipTrivia = () => {
    while (index < source.length) {
      const char = source[index]!;
      if (/\s/.test(char)) {
        index++;
        continue;
      }
      if (char === '/' && source[index + 1] === '/') {
        index = skipJsLineComment(source, index);
        continue;
      }
      if (char === '/' && source[index + 1] === '*') {
        const end = skipJsBlockComment(source, index);
        index = end === -1 ? source.length : end;
        continue;
      }
      break;
    }
  };

  const skipStringOrTemplate = (): boolean => {
    const char = source[index];
    if (char === "'" || char === '"') {
      const end = skipJsQuotedString(source, index);
      index = end === -1 ? source.length : end;
      return true;
    }
    if (char === '`') {
      const end = skipJsTemplateLiteral(source, index);
      index = end === -1 ? source.length : end;
      return true;
    }
    return false;
  };

  const skipUntil = (stopAt: string) => {
    let depth = 0;
    while (index < source.length) {
      if (skipStringOrTemplate()) continue;
      const char = source[index]!;
      if (char === '/' && source[index + 1] === '/') {
        index = skipJsLineComment(source, index);
        continue;
      }
      if (char === '/' && source[index + 1] === '*') {
        const end = skipJsBlockComment(source, index);
        index = end === -1 ? source.length : end;
        continue;
      }
      if (char === '(' || char === '[' || char === '{') {
        depth++;
        index++;
        continue;
      }
      if (char === ')' || char === ']' || char === '}') {
        if (depth === 0) return;
        depth--;
        index++;
        continue;
      }
      if (depth === 0 && stopAt.includes(char)) return;
      index++;
    }
  };

  const parseBindingPattern = (): void => {
    skipTrivia();
    if (index >= source.length) return;
    if (isJsIdentifierStart(source, index)) {
      const start = index;
      index = skipJsIdentifier(source, index);
      addName(source.slice(start, index));
      return;
    }
    const char = source[index];
    if (char === '[') {
      index++;
      while (index < source.length) {
        skipTrivia();
        if (source[index] === ']') {
          index++;
          return;
        }
        if (source[index] === ',') {
          index++;
          continue;
        }
        if (source.startsWith('...', index)) {
          index += 3;
          parseBindingPattern();
          skipTrivia();
          if (source[index] === ']') {
            index++;
            return;
          }
          continue;
        }
        parseBindingPattern();
        skipTrivia();
        if (source[index] === '=') {
          index++;
          skipUntil(',]');
        }
        skipTrivia();
        if (source[index] === ',') {
          index++;
          continue;
        }
        if (source[index] === ']') {
          index++;
          return;
        }
        index++;
      }
      return;
    }
    if (char === '{') {
      index++;
      while (index < source.length) {
        skipTrivia();
        if (source[index] === '}') {
          index++;
          return;
        }
        if (source[index] === ',') {
          index++;
          continue;
        }
        if (source.startsWith('...', index)) {
          index += 3;
          parseBindingPattern();
          continue;
        }
        let shorthandName: string | undefined;
        const keyChar = source[index];
        if (keyChar === '[') {
          index++;
          skipUntil(']');
          if (source[index] === ']') index++;
        } else if (keyChar === "'" || keyChar === '"') {
          skipStringOrTemplate();
        } else if (
          keyChar !== undefined &&
          isJsIdentifierStart(source, index)
        ) {
          const start = index;
          index = skipJsIdentifier(source, index);
          shorthandName = source.slice(start, index);
        } else {
          index++;
          continue;
        }
        skipTrivia();
        if (source[index] === ':') {
          index++;
          parseBindingPattern();
        } else if (shorthandName) {
          addName(shorthandName);
        }
        skipTrivia();
        if (source[index] === '=') {
          index++;
          skipUntil(',}');
        }
        skipTrivia();
        if (source[index] === ',') {
          index++;
          continue;
        }
        if (source[index] === '}') {
          index++;
          return;
        }
        index++;
      }
    }
  };

  let canStartRegex = true;
  let afterPropertyDot = false;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "'" || char === '"') {
      const end = skipJsQuotedString(source, index);
      index = end === -1 ? source.length : end;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '`') {
      const end = skipJsTemplateLiteral(source, index);
      index = end === -1 ? source.length : end;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      index = skipJsLineComment(source, index);
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const end = skipJsBlockComment(source, index);
      index = end === -1 ? source.length : end;
      continue;
    }
    if (char === '/' && canStartRegex) {
      const end = skipJsRegexLiteral(source, index);
      if (end !== -1) {
        index = end;
        canStartRegex = false;
        afterPropertyDot = false;
        continue;
      }
    }
    if (isJsIdentifierStart(source, index)) {
      const start = index;
      index = skipJsIdentifier(source, index);
      const word = source.slice(start, index);
      if (word === 'var' && !afterPropertyDot) {
        while (index < source.length) {
          parseBindingPattern();
          skipTrivia();
          if (source[index] === '=') {
            index++;
            skipUntil(',;');
            skipTrivia();
          }
          if (source[index] === ',') {
            index++;
            continue;
          }
          if (source[index] === ';') index++;
          break;
        }
        canStartRegex = true;
        afterPropertyDot = false;
        continue;
      }
      canStartRegex = !afterPropertyDot && REGEX_PREFIX_KEYWORDS.has(word);
      afterPropertyDot = false;
      continue;
    }
    if (
      (char >= '0' && char <= '9') ||
      (char === '.' &&
        source[index + 1] !== undefined &&
        source[index + 1]! >= '0' &&
        source[index + 1]! <= '9')
    ) {
      index++;
      while (index < source.length && /[0-9a-zA-Z_.]/.test(source[index]!)) {
        index++;
      }
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '.') {
      if (source[index + 1] === '.' && source[index + 2] === '.') {
        index += 3;
        canStartRegex = true;
        afterPropertyDot = false;
        continue;
      }
      index++;
      canStartRegex = false;
      afterPropertyDot = true;
      continue;
    }
    if (
      (char === '+' && source[index + 1] === '+') ||
      (char === '-' && source[index + 1] === '-')
    ) {
      index += 2;
      afterPropertyDot = false;
      continue;
    }
    if (char === ')' || char === ']' || char === '}') {
      index++;
      canStartRegex = false;
      afterPropertyDot = false;
      continue;
    }
    if (char === '(' || char === '[' || char === '{' || char === ',') {
      index++;
      canStartRegex = true;
      afterPropertyDot = false;
      continue;
    }
    index++;
    canStartRegex = true;
    afterPropertyDot = false;
  }
  return names;
}

/** Executes an SCXML script block and returns updated context values. */
function executeScript(
  context: MachineContext,
  code: string,
  self: AnyActorRef,
  global: boolean,
  previewEnvironment?: { declarations: string[] }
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
  const varBindingNames = collectVarBindingNames(codeWithoutFunctions);
  const declaredVariables = global ? varBindingNames : [];
  const captureVariables = declaredVariables
    .filter(
      (name) => !contextKeys.includes(name) && !SCXML_SYSTEM_VARIABLES.has(name)
    )
    .map((name) => `updates.${name} = ${name};`)
    .join('\n');
  const isPreview = previewEnvironment !== undefined;
  const environment = isPreview
    ? previewEnvironment!
    : (scxmlScriptEnvironments.get(self) ?? { declarations: [] });
  if (!isPreview) {
    scxmlScriptEnvironments.set(self, environment);
  }
  for (const declaration of declarations) {
    if (!environment.declarations.includes(declaration)) {
      environment.declarations.push(declaration);
    }
  }

  const clonedContext = cloneDatamodelValue(context) as Record<string, unknown>;
  const previewRuntime: PreviewFunctionRuntime = {
    implementations: [],
    computedSources: []
  };
  const originalByStub = isPreview
    ? new WeakMap<PreviewFunction, PreviewFunction>()
    : undefined;
  if (originalByStub) {
    isolatePreviewFunctions(clonedContext, originalByStub, previewRuntime);
  }

  let fnBody: string;
  let previewScope: object | undefined;
  if (isPreview) {
    const localNames = new Set<string>([
      ...contextKeys,
      'context',
      'updates',
      '_sessionid',
      '_name',
      '_ioprocessors',
      '__previewScope',
      '__previewRuntime',
      '__previewThis'
    ]);
    for (const declaration of environment.declarations) {
      const match = /\bfunction\s+([$_a-zA-Z][$_a-zA-Z0-9]*)/.exec(declaration);
      if (match) localNames.add(match[1]!);
    }
    for (const name of varBindingNames) {
      localNames.add(name);
    }
    previewScope = createPreviewScope(localNames);
    fnBody = `
with (__previewScope) {
return (function () {
'use strict';
${varDeclarations}
__previewRuntime.implementations = [${previewRuntime.computedSources.join(', ')}];
${environment.declarations.join('\n')}
${code}
${captureUpdates}
${captureVariables}
return updates;
}).call(__previewThis);
}
    `;
  } else {
    fnBody = `
${varDeclarations}
${environment.declarations.join('\n')}
${code}
${captureUpdates}
${captureVariables}
return updates;
    `;
  }
  const sessionId = (self as any).sessionId;
  const machineName = scxmlMachineNames.get(self) ?? '';
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const fn = new Function(
    'context',
    'updates',
    '_sessionid',
    '_name',
    '_ioprocessors',
    '__previewScope',
    '__previewRuntime',
    '__previewThis',
    fnBody
  );
  const sandbox = isPreview ? enterPreviewSandbox() : undefined;
  let result;
  try {
    result = fn(
      clonedContext,
      updates,
      sessionId,
      machineName,
      getScxmlIoProcessors(self, sessionId),
      previewScope,
      previewRuntime,
      sandbox?.thisValue
    );
  } finally {
    sandbox?.restore();
  }
  return originalByStub
    ? (restorePreviewFunctions(result, originalByStub) as Record<
        string,
        unknown
      >)
    : result;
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
    failedFinalizerPreviews: Map<string, Set<ActionJSON | undefined>>;
  }
  const actorScratch = new WeakMap<AnyActorRef, ScxmlScratch>();
  function getScratch(self: AnyActorRef): ScxmlScratch {
    let scratch = actorScratch.get(self);
    if (!scratch) {
      scratch = {
        pendingPlatformErrors: [],
        failedFinalizerPreviews: new Map()
      };
      actorScratch.set(self, scratch);
    }
    return scratch;
  }
  function queuePlatformError(
    scratch: ScxmlScratch,
    tagname: string,
    err: unknown
  ): void {
    const message =
      err instanceof Error
        ? err.message
        : typeof err === 'string'
          ? err
          : 'unknown error';
    scratch.pendingPlatformErrors.push({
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
    if (state.preview) {
      state.preview.errors.push({
        tagname,
        err,
        action: state.currentAction
      });
    }
    if (
      !state.suppressedFailedActions ||
      !state.suppressedFailedActions.has(state.currentAction)
    ) {
      state.enq.raise(errorEvent);
    }
    state.errored = true;
  }

  interface PreviewState {
    errors: Array<{
      tagname: string;
      err: unknown;
      action?: ActionJSON;
    }>;
    sendCount: number;
    scriptEnvironment: { declarations: string[] };
  }

  interface ExecState {
    enq: any;
    self: AnyActorRef;
    errored: boolean;
    preview?: PreviewState;
    currentAction?: ActionJSON;
    suppressedFailedActions?: ReadonlySet<ActionJSON | undefined>;
  }

  function createPreviewEnq(self: AnyActorRef): {
    enq: any;
    preview: PreviewState;
  } {
    const preview: PreviewState = {
      errors: [],
      sendCount: sendCounters.get(self) ?? 0,
      scriptEnvironment: {
        declarations: [
          ...(scxmlScriptEnvironments.get(self)?.declarations ?? [])
        ]
      }
    };
    const enq: any = () => {};
    enq.raise = () => {};
    enq.sendTo = () => {};
    enq.log = () => {};
    enq.emit = () => {};
    enq.cancel = () => {};
    enq.__scxmlPreview = preview;
    return { enq, preview };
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
      errored: false,
      preview: enq?.__scxmlPreview
    };
    const previewEnvironment = state.preview?.scriptEnvironment;
    const evalExpr = (context: MachineContext, expr: string) =>
      evaluateExpr(context, expr, x.event, x.self, previewEnvironment);
    let context: MachineContext | undefined;
    for (const action of actions) {
      if (state.errored) break;
      state.currentAction = action;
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
          const failedActions = !state.preview
            ? getScratch(x.self).failedFinalizerPreviews.get(finalize.invokeId)
            : undefined;
          const previousSuppressed = state.suppressedFailedActions;
          if (failedActions) {
            state.suppressedFailedActions = failedActions;
          }
          try {
            const result = executeActions(
              finalize.actions,
              { ...x, context: { ...x.context, ...context } },
              enq,
              state
            );
            if (result.context) {
              context = result.context;
            }
          } finally {
            state.suppressedFailedActions = previousSuppressed;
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
            ? evalExpr({ ...x.context, ...context }, scxmlAction.expr)
            : undefined;
          enq.log(
            ...(scxmlAction.label ? [scxmlAction.label, value] : [value])
          );
        } catch (err) {
          raiseErrorExecution(state, 'log', err);
        }
      } else if (action.type === 'scxml.assign') {
        const scxmlAction = action as ScxmlAssignJSON;
        const mergedContext = { ...x.context, ...context };
        try {
          const workingObjects = new WeakSet<object>();
          const working = cloneDatamodelValue(
            mergedContext,
            new WeakMap(),
            workingObjects
          ) as MachineContext;
          const value = evalExpr(working, scxmlAction.expr);
          assignAtLocation(
            working,
            scxmlAction.location,
            x.event,
            x.self,
            value,
            previewEnvironment
          );
          context ??= {};
          for (const [root, nextValue] of getChangedDatamodelRoots(
            mergedContext,
            working,
            workingObjects
          )) {
            context[root] = nextValue;
          }
        } catch (err) {
          raiseErrorExecution(state, 'assign', err);
          continue;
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
              const value = evalExpr({ ...x.context, ...context }, data.expr);
              if (typeof value === 'function') {
                scxmlDatamodelFunctions.add(value);
              }
              context[data.id] = value;
            } catch (err) {
              raiseErrorExecution(state, 'data', err);
              break;
            }
          } else if (data.content !== undefined) {
            try {
              const value = evalExpr(
                { ...x.context, ...context },
                data.content
              );
              if (typeof value === 'function') {
                scxmlDatamodelFunctions.add(value);
              }
              context[data.id] = value;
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
            ? (evalExpr(mergedContext, scxmlAction.eventexpr) as string)
            : scxmlAction.event || 'unknown';
          eventType = normalizeScxmlEventType(eventType);

          eventData = {
            type: eventType,
            _scxmlEventName: toScxmlEventName(eventType)
          };
          const payload: Record<string, unknown> = {};
          if (scxmlAction.namelist) {
            for (const name of scxmlAction.namelist) {
              payload[name] = evalExpr(mergedContext, name);
            }
          }
          if (scxmlAction.params) {
            for (const param of scxmlAction.params) {
              payload[param.name] = evalExpr(
                mergedContext,
                param.expr ?? param.location!
              );
            }
          }
          if (scxmlAction.content) {
            const content = scxmlAction.content;
            let contentValue: unknown;
            if (content.expr !== undefined) {
              contentValue = evalExpr(mergedContext, content.expr);
            } else if (content.xml) {
              contentValue = createScxmlDomElement(content.xml);
            } else {
              const text = content.text?.replace(/\s+/g, ' ').trim() ?? '';
              try {
                contentValue = evalExpr(mergedContext, text);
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
            let nextId: number;
            if (state.preview) {
              state.preview.sendCount += 1;
              nextId = state.preview.sendCount;
            } else {
              nextId = (sendCounters.get(x.self) ?? 0) + 1;
              sendCounters.set(x.self, nextId);
            }
            const generatedId = `${x.self.sessionId}.send.${nextId}`;
            context ??= {};
            context[scxmlAction.idlocation] = generatedId;
            eventData._scxmlSendId = generatedId;
          }

          target = scxmlAction.targetexpr
            ? (evalExpr(mergedContext, scxmlAction.targetexpr) as string)
            : scxmlAction.target;

          const isInternalTarget = target === '#_internal';
          delay = scxmlAction.delayexpr
            ? delayToMs(
                evalExpr(mergedContext, scxmlAction.delayexpr) as
                  | string
                  | number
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
          const sendId = evalExpr(
            mergedContext,
            scxmlAction.sendidexpr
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
            scxmlAction.global ?? false,
            state.preview?.scriptEnvironment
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
          arr = evalExpr(mergedContext, scxmlAction.array);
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
        for (let i = 0; i < arr.length; i++) {
          context[scxmlAction.item] = arr[i];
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
              condResult = !!evalExpr(mergedContext, branch.cond);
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

  function recordFinalizerPreviewFailure(
    scratch: ScxmlScratch,
    invokeId: string,
    errors: Array<{ tagname: string; err: unknown; action?: ActionJSON }>
  ): void {
    if (scratch.failedFinalizerPreviews.has(invokeId)) return;
    scratch.failedFinalizerPreviews.set(
      invokeId,
      new Set(errors.map(({ action }) => action))
    );
    for (const { tagname, err } of errors) {
      queuePlatformError(scratch, tagname, err);
    }
  }

  function getFinalizedGuardContext(
    context: MachineContext,
    event: AnyEventObject,
    self: AnyActorRef,
    finalizers: NonNullable<TransitionJSON['_scxml']>['finalize']
  ):
    | {
        context: MachineContext;
        environment: PreviewState['scriptEnvironment'];
      }
    | undefined {
    const invokeId = (event as any)._scxmlInvokeId ?? (event as any).actorId;
    const matchingFinalizers = (finalizers ?? []).filter(
      (finalizer) => finalizer.invokeId === invokeId
    );
    if (!matchingFinalizers.length) {
      return {
        context,
        environment: {
          declarations: [
            ...(scxmlScriptEnvironments.get(self)?.declarations ?? [])
          ]
        }
      };
    }

    const scratch = getScratch(self);
    if (scratch.failedFinalizerPreviews.has(invokeId)) return undefined;

    let finalized: MachineContext;
    try {
      finalized = cloneDatamodelValue(context) as MachineContext;
    } catch (err) {
      recordFinalizerPreviewFailure(scratch, invokeId, [
        { tagname: 'assign', err }
      ]);
      return undefined;
    }

    const { enq: previewEnq, preview } = createPreviewEnq(self);
    const actions = matchingFinalizers.flatMap(
      (finalizer) => finalizer.actions
    );
    let finalizedContext: MachineContext | undefined;
    try {
      const result = executeActions(
        actions,
        { context: finalized, event, self },
        previewEnq
      );
      finalizedContext = result.context ?? finalized;
    } catch (err) {
      preview.errors.push({ tagname: 'assign', err });
    }
    if (preview.errors.length) {
      recordFinalizerPreviewFailure(scratch, invokeId, preview.errors);
      return undefined;
    }
    return {
      context: finalizedContext ?? finalized,
      environment: preview.scriptEnvironment
    };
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
              const finalized = getFinalizedGuardContext(
                args.context,
                args.event,
                args.self,
                t._scxml!.finalize
              );
              if (!finalized) return false;
              return resolvedGuard({
                ...args,
                context: finalized.context,
                _scxmlPreviewEnvironment: finalized.environment
              });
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

  // Register SCXML guard sources
  const providedGuards: Record<string, (args: any, params: any) => boolean> = {
    'scxml.cond': (
      { context, event, self, _scxmlPreviewEnvironment }: any,
      params: any
    ) => {
      const scratch = getScratch(self);
      const expr = params?.expr as string;
      if (!expr) return true;
      try {
        return !!evaluateExpr(
          context,
          expr,
          event,
          self,
          _scxmlPreviewEnvironment
        );
      } catch (err) {
        // Per SCXML spec, a cond that fails to evaluate is treated as false
        // AND raises error.execution. We can't enqueue from a guard, so
        // queue it for the current microstep to drain, even without entry.
        queuePlatformError(scratch, 'cond', err);
        return false;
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
      const scratch = getScratch(self);
      scratch.pendingPlatformErrors = [];
      scratch.failedFinalizerPreviews.clear();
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
