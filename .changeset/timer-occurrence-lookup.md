---
'xstate': patch
---

Match timer `occurrence` when looking up pending logical timers in `createDurable` (`scheduleTimer`), `RuntimeSystem` (`recordTimerSend`), and `systemTransition`, so a timer superseded within the same transition cannot stamp the replacement's deadline, duplicate inspected `sent` records, or schedule a stale system timer.
