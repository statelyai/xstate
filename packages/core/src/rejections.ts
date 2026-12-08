import type { EventObject, Values } from './base.types.ts';
import type { StandardSchemaV1 } from './schema.types.ts';
import { fail, isObj, isStr } from './utils.ts';

type InferRejection<TType extends string, TSchema extends StandardSchemaV1> =
  StandardSchemaV1.InferInput<TSchema> extends infer TInput
    ? [TInput] extends [never]
      ? never
      : unknown extends TInput
        ? TInput & { type: TType }
        : [TInput] extends [void]
          ? { type: TType }
          : TInput & { type: TType }
    : never;

type InferRejections<TSchemaMap extends Record<string, StandardSchemaV1>> =
  TSchemaMap extends unknown
    ? Values<{
        [K in keyof TSchemaMap & string]: InferRejection<K, TSchemaMap[K]>;
      }>
    : never;

/** @public */
export type RejectionResult<TRejection extends EventObject> = {
  reject: readonly [TRejection, ...TRejection[]];
  target?: never;
  context?: never;
  input?: never;
  reenter?: never;
};

/** @public */
export type Reject<TRejection extends EventObject> = (
  reasons: readonly [TRejection, ...TRejection[]]
) => RejectionResult<TRejection>;

/** @public */
export type RejectionsFromConfig<T> = T extends {
  schemas: { rejections: infer TMap extends Record<string, StandardSchemaV1> };
}
  ? InferRejections<TMap>
  : never;

/** @public */
export type RejectionFrom<T> = T extends { _stateSchema: infer TConfig }
  ? RejectionsFromConfig<TConfig>
  : never;

/**
 * The declared rejection union of actor logic, or `EventObject` when the
 * logic declares none.
 *
 * @public
 */
export type RejectionFromLogic<T> = [RejectionFrom<T>] extends [never]
  ? EventObject
  : RejectionFrom<T>;

/** @public */
export type TransitionRejection<TRejection extends EventObject> = {
  source: string;
  reasons: readonly [TRejection, ...TRejection[]];
};

/** @public */
export type TransitionCheck<TRejection extends EventObject> =
  | { status: 'accepted' }
  | { status: 'unhandled' }
  | {
      status: 'rejected' | 'partial';
      rejections: readonly [
        TransitionRejection<TRejection>,
        ...TransitionRejection<TRejection>[]
      ];
    };

const REJECT_MSG =
  'reject(...) requires a nonempty array of rejection objects with a string type.';

export function reject(reasons: unknown): RejectionResult<EventObject> {
  if (!Array.isArray(reasons) || !reasons.length) {
    fail(REJECT_MSG);
  }
  const parsed: EventObject[] = [];
  for (const reason of reasons) {
    if (!isObj(reason) || !isStr(reason.type)) {
      fail(REJECT_MSG);
    }
    parsed.push(reason as EventObject);
  }
  return { reject: parsed as [EventObject, ...EventObject[]] };
}

export function isRejection(
  value: unknown
): value is RejectionResult<EventObject> {
  return isObj(value) && 'reject' in value;
}

export function assertRejectionResult(
  value: RejectionResult<EventObject>,
  schemas: Record<string, StandardSchemaV1> | undefined
): void {
  reject(value.reject);
  if ('target context input reenter'.split(' ').some((key) => key in value)) {
    fail('A rejection cannot include a target, context, input, or reenter.');
  }
  if (!schemas) return;
  for (const reason of value.reject) {
    const schema = schemas[reason.type];
    if (!schema) fail(`Unknown rejection type "${reason.type}".`);
    const { type: _type, ...payload } = reason;
    const result = schema['~standard'].validate(payload);
    if ('then' in result) {
      void Promise.resolve(result).catch(() => {});
      throw new Error('Rejection schemas must be synchronous.');
    }
    if (result.issues)
      throw new Error(
        `Invalid rejection "${reason.type}": ${result.issues.map((issue) => issue.message).join(', ')}`
      );
  }
}
