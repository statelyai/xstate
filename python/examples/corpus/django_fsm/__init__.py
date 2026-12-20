"""django-fsm

Use django-fsm when a transition is a model method and Django owns persistence, permissions, and the surrounding transaction. Use XState for a standalone event model that must also run in a test, a local actor, or a workflow host.

This comparison covers viewflow/django-fsm (https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/README.rst#L1-L28). The native comparison uses its plain Python State descriptor (https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/README.rst#L174-L192). It does not configure a Django database or use the separate django-fsm-2 distribution.

Porting decisions

- Permissions. Direct method calls skip permission checks (https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/README.rst#L119-L150). The staff and restore cases represent the caller's check and the transition together. Their boolean fields stand in for trusted application decisions. Authorize the request before accepting a client event.
- Dynamic targets. In version 5 (https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/README.rst#L194-L210), an ordinary target or `GET_STATE` target is visible inside the method. A `RETURN_VALUE` target depends on its result. XState handlers see the source configuration. Read destination input on entry. If the result requires I/O, invoke work in a pending state and process its completion.
- Failure and storage. The exception tests (https://github.com/viewflow/django-fsm/blob/2f790c1037665947a509eb461ef72a09e7b4b447/tests/testapp/tests/test_exception_transitions.py#L8-L18) contrast rollback in memory with an explicit failure target. The Python cases replay those outcomes without raising Django exceptions. The report example counts save requests. XState leaves database commits and concurrency control to the caller.

The 16 scenarios include several publication workflows from different upstream tests. They exercise distinct rules such as nested transitions, source exclusions, and handling a zero-valued state.
"""
