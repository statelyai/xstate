import type {
  AnyActorLogic,
  EventFromLogic,
  EventObject,
  Snapshot,
  SnapshotFrom
} from 'xstate';
import type {
  TestSut,
  TestSutContext,
  TestSutSendContext,
  TestSutSession
} from './engine/propertyTest.ts';

type EventOfType<
  TEvent extends EventObject,
  TType extends string
> = TEvent extends { type: TType }
  ? TEvent
  : TType extends TEvent['type']
    ? TEvent & { type: TType }
    : never;

type EventMapSession<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> = Omit<TestSutSession<TSnapshot, TEvent>, 'send'> & {
  readonly send?: never;
  readonly events: {
    readonly [TType in TEvent['type']]: (
      event: EventOfType<TEvent, TType>,
      context: TestSutSendContext<TSnapshot>
    ) => void | Promise<void>;
  };
};

type SutConfig<
  TSnapshot extends Snapshot<unknown>,
  TEvent extends EventObject
> = Omit<TestSut<TSnapshot, TEvent>, 'create'> & {
  readonly create: (
    context: TestSutContext<TSnapshot, TEvent>
  ) =>
    | EventMapSession<TSnapshot, TEvent>
    | Promise<EventMapSession<TSnapshot, TEvent>>;
};

/**
 * Creates a system under test with a typed event handler map for each session.
 * The logic supplies the event and snapshot types.
 * @experimental
 */
export function createSut<TLogic extends AnyActorLogic>(
  _logic: TLogic,
  config: SutConfig<SnapshotFrom<TLogic>, EventFromLogic<TLogic>>
): TestSut<SnapshotFrom<TLogic>, EventFromLogic<TLogic>> {
  return {
    projectModel: config.projectModel?.bind(config),
    projectSut: config.projectSut?.bind(config),
    equivalent: config.equivalent?.bind(config),
    complete: config.complete?.bind(config),
    create: async (context) => {
      const session = await config.create(context);
      const { events } = session;
      return {
        read: session.read?.bind(session),
        states: session.states,
        receive: session.receive?.bind(session),
        settle: session.settle?.bind(session),
        advance: session.advance?.bind(session),
        checkpoint: session.checkpoint?.bind(session),
        stop: session.stop?.bind(session),
        check: session.check?.bind(session),
        dispose: session.dispose?.bind(session),
        send: (event, context) => {
          const type: EventFromLogic<TLogic>['type'] = event.type;
          // The key comes from the same event passed to the narrowed handler.
          const handler = Object.hasOwn(events, type)
            ? (events[type] as TestSutSession<
                SnapshotFrom<TLogic>,
                EventFromLogic<TLogic>
              >['send'])
            : undefined;
          if (!handler) {
            throw new Error(`No SUT handler configured for event "${type}"`);
          }
          return handler.call(events, event, context);
        }
      };
    }
  };
}
