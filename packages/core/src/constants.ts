export const STATE_DELIMITER = '.';
export const TARGETLESS_KEY = '';
export const NULL_EVENT = '';
export const STATE_IDENTIFIER = '#';
export const WILDCARD = '*';
export const XSTATE_INIT = 'xstate.init';
export const XSTATE_START = '@xstate.start';
export const XSTATE_SPAWN = '@xstate.spawn';
/** The event an actor receives when it is stopped. */
export const XSTATE_STOP = 'xstate.stop';
/** The effect that stops a child actor. */
export const XSTATE_STOP_EFFECT = '@xstate.stop';
export const XSTATE_TERMINATE = '@xstate.terminate';
export const XSTATE_TIMER = 'xstate.timer';

export const XSTATE_LOGIC_EFFECT_RESOLVE = 'xstate.logic.effect.resolve';
export const XSTATE_LOGIC_EFFECT_REJECT = 'xstate.logic.effect.reject';
export const XSTATE_LOGIC_EFFECT_START = 'xstate.logic.effect.start';

/** The built-in emitted event that reports a refused event. */
export const XSTATE_REJECTION = 'xstate.rejection';
