import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Fiber from 'effect/Fiber';
import * as Scope from 'effect/Scope';
import type { AnyActor, AnyActorRef } from 'xstate';
import { EffectFailure } from './errors.ts';

export interface EffectHost {
  /** The Effect context captured by `createEffectActor`, including the actor scope. */
  readonly context: Context.Context<never>;
  /** A scope that closes when the root actor stops. */
  readonly scope: Scope.Closeable;
  /** The fiber running the scope's finalizers once the scope has closed. */
  closing?: Fiber.Fiber<void>;
  readonly actors: Map<
    AnyActorRef,
    {
      interruptors: Set<() => void>;
      subscription: { unsubscribe(): void };
    }
  >;
  /** Includes interrupted fibers until their asynchronous finalizers finish. */
  readonly fibers: Set<Fiber.Fiber<unknown, unknown>>;
}

const effectHosts = new WeakMap<object, EffectHost>();
let ambientHost: EffectHost | undefined;

/**
 * Runs `fn` with `host` as the ambient host, so Effects started synchronously
 * inside it (declared actions executed by an execution loop) resolve their
 * host without an identity binding.
 */
export function withEffectHost<T>(host: EffectHost, fn: () => T): T {
  const previous = ambientHost;
  ambientHost = host;
  try {
    return fn();
  } finally {
    ambientHost = previous;
  }
}

export function createEffectHost(
  context: Context.Context<never>,
  scope: Scope.Closeable
): EffectHost {
  return {
    context,
    scope,
    actors: new Map(),
    fibers: new Set()
  };
}

export function bindEffectHost(target: object, host: EffectHost): void {
  effectHosts.set(target, host);
}

function findEffectHost(actor: AnyActorRef): EffectHost | undefined {
  let current: (AnyActorRef & { _parent?: AnyActorRef }) | undefined =
    actor as AnyActorRef & {
      _parent?: AnyActorRef;
    };

  while (current) {
    const host = effectHosts.get(current);
    if (host) {
      return host;
    }
    current = current._parent as
      | (AnyActorRef & { _parent?: AnyActorRef })
      | undefined;
  }

  return ambientHost;
}

type DeclaringMachine = {
  sources?: { actors?: Record<string, unknown> };
  idMap?: Map<string, { invoke?: Array<{ id?: string }> }>;
};

/**
 * Rejects Effect logic that a machine spawned inline. Only declared actors
 * (`setup({ actors })`) and `invoke` sources are visible to
 * `RequirementsFrom`, so anything else would infer `R = never` and fail
 * later with a missing service.
 *
 * A spawned declared actor carries its registered key as `src`; an invoked
 * child carries the id of the `invoke` entry that created it.
 */
function assertDeclaredLogic(actor: AnyActorRef): void {
  const self = actor as AnyActor & { logic?: unknown };
  const parent = self._parent;
  const machine = parent?.logic as DeclaringMachine | undefined;
  if (!machine?.sources || !machine.idMap || typeof self.src === 'string') {
    return;
  }

  if (Object.values(machine.sources.actors ?? {}).includes(self.logic)) {
    return;
  }
  for (const stateNode of machine.idMap.values()) {
    for (const definition of stateNode.invoke ?? []) {
      if (definition.id === self.id) {
        return;
      }
    }
  }

  throw new Error(
    `Effect logic spawned by "${parent!.id}" must be declared in setup({ actors }). Spawn a declared actor instead, for example enq.spawn(args.actors.name).`
  );
}

function requireEffectHost(actor: AnyActorRef): EffectHost {
  assertDeclaredLogic(actor);
  const host = findEffectHost(actor);
  if (!host) {
    throw new Error(
      'Effect-backed actor logic must be created with createEffectActor().'
    );
  }
  return host;
}

function cleanupActorEffects(actor: AnyActorRef, host: EffectHost): void {
  const entry = host.actors.get(actor);
  if (!entry) return;
  host.actors.delete(actor);
  for (const interrupt of entry.interruptors) interrupt();
  entry.subscription.unsubscribe();
}

function trackEffect(
  actor: AnyActorRef,
  host: EffectHost,
  interrupt: () => void
): void {
  let entry = host.actors.get(actor);
  if (!entry) {
    const cleanup = () => cleanupActorEffects(actor, host);
    entry = {
      interruptors: new Set(),
      subscription: actor.subscribe({
        passive: true,
        error: cleanup,
        complete: cleanup
      })
    };
    host.actors.set(actor, entry);
  }
  entry.interruptors.add(interrupt);
}

/**
 * Runs an Effect in the actor's host context. The Effect is interrupted when
 * the actor stops or when the returned function is called; `onExit` is not
 * called after that.
 *
 * The fiber belongs to the host scope, so closing the owning actor also
 * waits for asynchronous invocation finalizers.
 */
export function startHostedEffect<A, E>(
  actor: AnyActorRef,
  effect: Effect.Effect<A, E>,
  spanName: string,
  onExit: (exit: Exit.Exit<A, E>) => void,
  onCancel?: () => void
): () => void {
  const host = requireEffectHost(actor);
  let active = true;
  const traced = Effect.withSpan(
    spanName,
    {
      attributes: {
        'xstate.actor.id': (actor as AnyActor).id,
        'xstate.actor.address': (actor as AnyActor).address
      }
    },
    { captureStackTrace: false }
  )(effect);
  const finish = () => {
    if (!active) return false;
    active = false;
    const pending = host.actors.get(actor)?.interruptors;
    if (pending?.delete(cancel) && !pending.size)
      cleanupActorEffects(actor, host);
    return true;
  };
  const cancel = () => {
    if (!finish()) return;
    onCancel?.();
    fiber.interruptUnsafe();
  };
  // Register the fiber before its body runs: the body can synchronously
  // trigger the host's close, which only awaits registered fibers.
  const registered = Effect.withFiber((fiber) => {
    Fiber.runIn(fiber, host.scope);
    host.fibers.add(fiber);
    return traced;
  });
  const fiber = Effect.runForkWith(host.context)(registered);
  fiber.addObserver((exit) => {
    host.fibers.delete(fiber);
    if (finish()) onExit(exit);
  });
  if (active) {
    trackEffect(actor, host, cancel);
  }

  return cancel;
}

/** @internal */
export function runHostedEffect<A, E>(
  actor: AnyActorRef,
  effect: Effect.Effect<A, E>,
  spanName: string
): PromiseLike<void> {
  return new Promise<void>((resolve, reject) => {
    startHostedEffect(
      actor,
      effect,
      spanName,
      (exit) => {
        if (Exit.isSuccess(exit)) {
          resolve();
        } else {
          reject(new EffectFailure(exit.cause));
        }
      },
      resolve
    );
  });
}

/**
 * Finishes hosted task cleanup before closing the owning actor's resources.
 * `createEffectActor`'s release awaits this fiber before its parent scope closes.
 */
export function closeEffectHost(host: EffectHost): void {
  if (host.closing) {
    return;
  }
  for (const actor of host.actors.keys()) {
    cleanupActorEffects(actor, host);
  }
  host.closing = Effect.runForkWith(host.context)(
    Effect.forEach([...host.fibers], (fiber) => Fiber.interrupt(fiber), {
      concurrency: 'unbounded',
      discard: true
    }).pipe(Effect.andThen(Scope.close(host.scope, Exit.void)))
  );
}

export const EFFECT_FORWARD = 'xstate.effect.forward';

/** Queues a stream item for the source actor to forward in its transition. */
export function relayToParent(
  actor: AnyActorRef,
  event: { type: string; [key: string]: unknown }
): void {
  const actorWithParent = actor as AnyActor & { _parent?: AnyActor };
  if (actorWithParent._parent) {
    (actor as AnyActor).system._relay(actorWithParent, actorWithParent, {
      type: EFFECT_FORWARD,
      event
    });
  }
}
