import {
  Node,
  ObjectLiteralExpression,
  SourceFile,
  SyntaxKind
} from 'ts-morph';
import type { ManualSite, Transform, TransformResult } from '../types.ts';
import { findMachineConfigObjects } from '../util.ts';
import { isXstateMachineCall } from './lower-actions/analysis.ts';

function withHint(names: string[], hint: string): Record<string, string> {
  return Object.fromEntries(names.map((name) => [name, hint]));
}

/**
 * v5 `'xstate'` exports that require structural rewrites in v6 and are too
 * risky to automate. Value is a one-line hint for the v6 replacement.
 */
const REMOVED_APIS: Record<string, string> = {
  assign:
    'return a `{ context }` patch from the inline transition function. Inline a named assignment at its call sites, or make it a typed params-only function returning `{ context: patch }` and return that result from the transition (`enq(actions.x)` ignores return values).',
  raise: 'use `enq.raise(...)` inside an action',
  sendTo: 'use `enq.sendTo(...)` inside an action',
  sendParent: 'use `enq.sendTo(...)` with the parent ref inside an action',
  forwardTo: 'use `enq.sendTo(target, event)` inside an action',
  emit: 'use `enq.emit(...)` inside an action',
  log: 'use `enq.log(...)` inside an action',
  cancel: 'use `enq.cancel(...)` inside an action',
  spawnChild: 'use `enq.spawn(...)` inside an action',
  stop: 'use `enq.stop(...)` inside an action',
  stopChild: 'use `enq.stop(...)` inside an action',
  enqueueActions:
    'action functions now receive an `enq` enqueue object directly',
  and: 'inline the guard as `(...) => a(...) && b(...)`',
  or: 'inline the guard as `(...) => a(...) || b(...)`',
  not: 'inline the guard as `(...) => !a(...)`',
  stateIn:
    'use `matchesState(pattern, value)` with the transition arguments; convert `#id` to the state path',
  fromPromise: 'use `createAsyncLogic(...)`',
  fromTransition: 'use `createStepLogic({ context, run })`',
  toObserver: 'pass an observer object or callback directly',
  pathToStateValue: 'build the state value object directly',
  SpecialTargets:
    'use `enq.sendTo(self, event)` for internal sends; parent sends use `enq.sendTo(...)` with the parent ref',
  getInitialSnapshot:
    'use `initialTransition(logic, input)`; the snapshot is the first element of the returned tuple',
  getNextSnapshot:
    'use `transition(logic, snapshot, event)`; the snapshot is the first element of the returned tuple',
  InterpreterFrom: 'use `ActorRefFrom<typeof logic>`',
  MachineImplementationsFrom: 'renamed to `MachineSourcesFrom`',
  PromiseActorLogic: 'use `AsyncActorLogic`',
  PromiseActorRef: 'use `AsyncActorRef`',
  PromiseSnapshot: 'use `AsyncSnapshot`',
  TransitionActorLogic: 'use `StepActorLogic`',
  TransitionActorRef: 'use `StepActorRef`',
  TransitionSnapshot: 'use `StepSnapshot`',
  AnyInterpreter: 'use `AnyActor`',
  AnyState: 'use `AnyMachineSnapshot`',
  NoInfer: 'use the built-in `NoInfer`',
  ...withHint(
    ['GuardArgs', 'GuardPredicate'],
    'type the inline guard function directly'
  ),
  ...withHint(
    [
      'InspectedActionEvent',
      'InspectedActorEvent',
      'InspectedEventEvent',
      'InspectedMicrostepEvent',
      'InspectedSnapshotEvent',
      'InspectedTransitionEvent'
    ],
    'use `InspectionEvent`, `ActorInspectionEvent` or `TransitionInspectionEvent`'
  ),
  ...withHint(
    [
      'AssignAction',
      'CancelAction',
      'EmitAction',
      'EnqueueActionsAction',
      'LogAction',
      'RaiseAction',
      'RaiseActionOptions',
      'RaiseActionParams',
      'SendToAction',
      'SendToActionOptions',
      'SendToActionParams',
      'SpawnAction',
      'SpawnActionOptions',
      'StopAction'
    ],
    'action creator types were removed; actions are functions that receive `enq`'
  ),
  ...withHint(
    [
      'AnyStateNodeDefinition',
      'AtomicStateNodeConfig',
      'HistoryStateNodeConfig',
      'MachineOptions',
      'StateMachineDefinition',
      'StateNodeDefinition',
      'StatesConfig',
      'StatesDefinition'
    ],
    'v5 definition and config types were removed; see `MachineConfig` and `StateNodeConfig`'
  ),
  ...withHint(
    [
      'AnyFunction',
      'Cast',
      'Compute',
      'DoNotInfer',
      'Equals',
      'HomomorphicOmit',
      'IsAny',
      'IsNever',
      'LowInfer',
      'MaybeLazy',
      'Prop',
      'ResolvedStateMachineTypes',
      'SingleOrArray',
      'TODO'
    ],
    'this type was removed; define an equivalent in your own code'
  )
};

const SYSTEM_ID_HINT = 'renamed to `registryKey`';

function propertyName(node: Node): string | undefined {
  if (Node.isShorthandPropertyAssignment(node)) return node.getName();
  if (!Node.isPropertyAssignment(node)) return undefined;
  const nameNode = node.getNameNode();
  const key = Node.isComputedPropertyName(nameNode)
    ? nameNode.getExpression()
    : nameNode;
  if (Node.isStringLiteral(key) || Node.isNoSubstitutionTemplateLiteral(key)) {
    return key.getLiteralText();
  }
  return Node.isIdentifier(nameNode) ? nameNode.getText() : undefined;
}

function propertyValue(
  object: ObjectLiteralExpression,
  name: string
): Node | undefined {
  const property = object
    .getProperties()
    .find((candidate) => propertyName(candidate) === name);
  return Node.isPropertyAssignment(property)
    ? property.getInitializer()
    : undefined;
}

function objectsIn(node: Node | undefined): ObjectLiteralExpression[] {
  if (Node.isObjectLiteralExpression(node)) return [node];
  if (Node.isArrayLiteralExpression(node)) {
    return node.getElements().flatMap(objectsIn);
  }
  return [];
}

function invokeObjects(
  stateNode: ObjectLiteralExpression
): ObjectLiteralExpression[] {
  const children = objectsIn(propertyValue(stateNode, 'states')).flatMap(
    (states) =>
      states
        .getProperties()
        .flatMap((state) =>
          Node.isPropertyAssignment(state)
            ? objectsIn(state.getInitializer())
            : []
        )
  );
  return [
    ...objectsIn(propertyValue(stateNode, 'invoke')),
    ...children.flatMap(invokeObjects)
  ];
}

function isCallbackParameter(node: Node | undefined): boolean {
  if (!Node.isParameterDeclaration(node)) return false;
  const fn = node.getParent();
  let owner: Node = fn.getParent();
  while (Node.isParenthesizedExpression(owner)) {
    owner = owner.getParent();
  }
  return (
    Node.isMethodDeclaration(fn) ||
    Node.isPropertyAssignment(owner) ||
    Node.isCallExpression(owner)
  );
}

function calledMember(callee: Node): string {
  if (Node.isPropertyAccessExpression(callee)) return callee.getName();
  if (Node.isIdentifier(callee)) {
    const binding = callee
      .getSymbol()
      ?.getDeclarations()
      .filter(Node.isBindingElement)
      .find((element) => isCallbackParameter(element.getParent().getParent()));
    return binding?.getPropertyNameNode()?.getText() ?? callee.getText();
  }
  return callee.getText();
}

function comesFromOtherPackage(call: Node): boolean {
  let root = call;
  while (
    Node.isCallExpression(root) ||
    Node.isPropertyAccessExpression(root) ||
    Node.isParenthesizedExpression(root)
  ) {
    root = root.getExpression();
  }
  const specifier = root
    .getSymbol()
    ?.getDeclarations()[0]
    ?.getFirstAncestorByKind(SyntaxKind.ImportDeclaration)
    ?.getModuleSpecifierValue();
  return (
    specifier !== undefined &&
    !/^(\.|\/|~|#|@\/|xstate(\/|$)|@xstate\/)/.test(specifier)
  );
}

function findInvokingConfigs(
  sourceFile: SourceFile
): ObjectLiteralExpression[] {
  const named = findMachineConfigObjects(sourceFile);
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .flatMap((call) => {
      const config = call.getArguments()[0];
      return Node.isObjectLiteralExpression(config) &&
        (isXstateMachineCall(call) ||
          (named.includes(config) && !comesFromOtherPackage(call)))
        ? [config]
        : [];
    });
}

function findSystemIdOptions(sourceFile: SourceFile): Node[] {
  const imports = sourceFile.getImportDeclarations().filter((imp) => {
    const specifier = imp.getModuleSpecifierValue();
    return specifier === 'xstate' || specifier.startsWith('xstate/');
  });
  if (!imports.length) return [];

  const bindings = new Map<string, string>();
  for (const imp of imports) {
    for (const spec of imp.getNamedImports()) {
      const local = (spec.getAliasNode() ?? spec.getNameNode()).getText();
      bindings.set(local, spec.getName());
    }
    const namespace = imp.getNamespaceImport()?.getText();
    if (namespace) {
      bindings.set(`${namespace}.createActor`, 'createActor');
      bindings.set(`${namespace}.interpret`, 'interpret');
      bindings.set(`${namespace}.spawnChild`, 'spawnChild');
    }
  }

  const configs = findInvokingConfigs(sourceFile);
  const options = configs.flatMap(invokeObjects);

  for (const call of sourceFile.getDescendantsOfKind(
    SyntaxKind.CallExpression
  )) {
    const callee = call.getExpression();
    const imported = bindings.get(callee.getText());
    const member = calledMember(callee);
    const spawns =
      imported === 'spawnChild' ||
      ((member === 'spawn' || member === 'spawnChild') &&
        ((Node.isPropertyAccessExpression(callee) &&
          ['enq', 'enqueue'].includes(callee.getExpression().getText())) ||
          call
            .getAncestors()
            .some(
              (ancestor) =>
                configs.includes(ancestor as ObjectLiteralExpression) ||
                (Node.isCallExpression(ancestor) &&
                  ['assign', 'enqueueActions'].includes(
                    bindings.get(ancestor.getExpression().getText()) ?? ''
                  ))
            )));
    if (imported === 'createActor' || imported === 'interpret' || spawns) {
      options.push(...objectsIn(call.getArguments()[1]));
    }
  }

  return [...new Set(options)]
    .flatMap((object) => object.getProperties())
    .filter((property) => propertyName(property) === 'systemId')
    .sort((a, b) => a.getStart() - b.getStart());
}

/**
 * Detects (does NOT transform) usages of v5 `'xstate'` APIs that were removed
 * or restructured in v6. Reports file:line + API + a replacement hint via the
 * returned notes.
 */
export const reportRemovedApis: Transform = {
  name: 'report-removed-apis',
  description:
    'Detect (report only) usages of removed/restructured v5 xstate APIs (assign, raise, sendTo, emit, fromPromise, and/or/not, toObserver, SpecialTargets, getNextSnapshot, etc.) and `systemId` options that need manual migration.',
  apply(sourceFile: SourceFile): TransformResult {
    const notes: string[] = [];
    const sites: ManualSite[] = [];

    const xstateImports = sourceFile
      .getImportDeclarations()
      .filter((imp) => imp.getModuleSpecifierValue() === 'xstate');

    // Map local binding name → canonical API name (respecting aliases).
    const tracked = new Map<string, string>();
    for (const imp of xstateImports) {
      for (const spec of imp.getNamedImports()) {
        const original = spec.getNameNode().getText();
        if (REMOVED_APIS[original]) {
          const local = (spec.getAliasNode() ?? spec.getNameNode()).getText();
          tracked.set(local, original);
        }
      }
    }

    const filePath = sourceFile.getFilePath();

    const report = (node: Node, api: string, hint: string) => {
      const { line, column } = sourceFile.getLineAndColumnAtPos(
        node.getStart()
      );
      notes.push(`${filePath}:${line}:${column} — '${api}' → ${hint}`);
      sites.push({ file: filePath, line, column, api, hint });
    };

    for (const property of findSystemIdOptions(sourceFile)) {
      report(property, 'systemId', SYSTEM_ID_HINT);
    }

    for (const ident of sourceFile.getDescendantsOfKind(
      SyntaxKind.Identifier
    )) {
      const local = ident.getText();
      const api = tracked.get(local);
      if (!api) {
        continue;
      }
      // Skip member names such as `enq.emit`; they are not the import.
      const parent = ident.getParent();
      if (
        (Node.isPropertyAccessExpression(parent) ||
          Node.isPropertyAssignment(parent)) &&
        parent.getNameNode() === ident
      ) {
        continue;
      }
      // Skip the import specifier declarations themselves.
      const parentKind = parent?.getKind();
      if (
        parentKind === SyntaxKind.ImportSpecifier ||
        parentKind === SyntaxKind.ImportClause
      ) {
        continue;
      }
      const { line, column } = sourceFile.getLineAndColumnAtPos(ident.getPos());
      const hint = REMOVED_APIS[api];
      notes.push(`${filePath}:${line}:${column} — '${api}' → ${hint}`);
      sites.push({ file: filePath, line, column, api, hint });
    }

    // Never mutates the file.
    return { changed: false, notes, sites };
  }
};
