import {
  Node,
  ObjectLiteralExpression,
  PropertyAssignment,
  SourceFile,
  SyntaxKind
} from 'ts-morph';
import type { Transform, TransformResult } from '../types.ts';
import { findMachineConfigObjects } from '../util.ts';

/**
 * Property keys whose value is a transition (or map/array of transitions) that,
 * in v6, must be an object `{ target: '...' }` rather than a bare string.
 */
const EVENT_LIKE_KEYS = new Set(['on', 'after']);
const DIRECT_TRANSITION_KEYS = new Set([
  'onDone',
  'onError',
  'onSnapshot',
  'always'
]);

/**
 * Wraps a bare string transition value into `{ target: '<str>' }`.
 * Returns true if a change was made.
 */
function wrapValue(input: Node): boolean {
  const node = unwrapParentheses(input);
  if (
    Node.isStringLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node)
  ) {
    const raw = node.getText(); // includes quotes
    node.replaceWithText(`{ target: ${raw} }`);
    return true;
  }
  if (Node.isArrayLiteralExpression(node)) {
    let changed = false;
    // Iterate over a snapshot; replacing elements is index-stable here since
    // we replace text in place without adding/removing elements.
    for (const element of node.getElements()) {
      const el = unwrapParentheses(element);
      if (
        Node.isStringLiteral(el) ||
        Node.isNoSubstitutionTemplateLiteral(el)
      ) {
        el.replaceWithText(`{ target: ${el.getText()} }`);
        changed = true;
      }
    }
    return changed;
  }
  return false;
}

/**
 * Given the value of an `on:` or `after:` property (an object literal mapping
 * event/delay → transition), wrap each string transition target.
 */
function wrapTransitionMap(value: Node): number {
  if (!Node.isObjectLiteralExpression(value)) {
    return 0;
  }
  let count = 0;
  for (const prop of value.getProperties()) {
    if (Node.isPropertyAssignment(prop)) {
      const init = prop.getInitializerOrThrow();
      if (wrapValue(init)) {
        count++;
      }
    }
  }
  return count;
}

function unwrapParentheses(node: Node): Node {
  while (Node.isParenthesizedExpression(node)) {
    node = node.getExpression();
  }
  return node;
}

/**
 * Recursively walk a state config object literal wrapping string transitions.
 * We recurse into `states`, `on`/`after`/`onDone`/`onError`/`onSnapshot`/
 * `always`, and nested state nodes.
 */
function walkStateNode(obj: ObjectLiteralExpression, notes: string[]): number {
  let count = 0;

  for (const prop of obj.getProperties()) {
    if (!Node.isPropertyAssignment(prop)) {
      continue;
    }
    const key = getKey(prop);
    if (key === undefined) {
      continue;
    }
    const init = prop.getInitializer();
    if (!init) {
      continue;
    }

    if (EVENT_LIKE_KEYS.has(key)) {
      const n = wrapTransitionMap(init);
      count += n;
      if (n) {
        notes.push(`wrapped ${n} string transition(s) under '${key}'`);
      }
    } else if (DIRECT_TRANSITION_KEYS.has(key)) {
      if (wrapValue(init)) {
        count++;
        notes.push(`wrapped string transition under '${key}'`);
      }
    } else if (key === 'states' && Node.isObjectLiteralExpression(init)) {
      for (const stateProp of init.getProperties()) {
        if (
          Node.isPropertyAssignment(stateProp) &&
          Node.isObjectLiteralExpression(stateProp.getInitializerOrThrow())
        ) {
          count += walkStateNode(
            stateProp.getInitializerOrThrow() as ObjectLiteralExpression,
            notes
          );
        }
      }
    } else if (key === 'invoke') {
      // invoke configs carry their own onDone/onError/onSnapshot transitions
      const invoke = unwrapParentheses(init);
      const entries = Node.isArrayLiteralExpression(invoke)
        ? invoke.getElements()
        : [invoke];
      for (const entry of entries) {
        const config = unwrapParentheses(entry);
        if (Node.isObjectLiteralExpression(config)) {
          count += walkStateNode(config, notes);
        }
      }
    }
  }

  return count;
}

function getKey(prop: PropertyAssignment): string | undefined {
  const nameNode = prop.getNameNode();
  if (Node.isIdentifier(nameNode)) {
    return nameNode.getText();
  }
  if (Node.isStringLiteral(nameNode)) {
    return nameNode.getLiteralText();
  }
  if (nameNode.getKind() === SyntaxKind.NumericLiteral) {
    return nameNode.getText();
  }
  return undefined;
}

/**
 * Converts bare string transition values inside `createMachine`/`setup().
 * createMachine`/`createStateConfig`/`createFSM` config objects into `{ target: '...' }`.
 *
 * Does NOT touch `initial:` (still a string in v6) or existing `target:`
 * values.
 */
export const stringTargets: Transform = {
  name: 'string-targets',
  description:
    "Wrap bare string transition values (on/after/onDone/onError/onSnapshot/always) into { target: '...' } inside machine config objects. Best-effort: matches createMachine/createStateConfig/createFSM by call name.",
  apply(sourceFile: SourceFile): TransformResult {
    const notes: string[] = [];
    let total = 0;

    const callNames = ['createMachine', 'createStateConfig', 'createFSM'];
    for (const declaration of sourceFile.getImportDeclarations()) {
      if (declaration.getModuleSpecifierValue() !== 'xstate/fsm') {
        continue;
      }
      for (const specifier of declaration.getNamedImports()) {
        if (specifier.getName() === 'createFSM') {
          callNames.push(specifier.getAliasNode()?.getText() ?? 'createFSM');
        }
      }
    }
    for (const configObj of findMachineConfigObjects(sourceFile, callNames)) {
      total += walkStateNode(configObj, notes);
    }

    return { changed: total > 0, notes };
  }
};
