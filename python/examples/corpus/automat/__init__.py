"""Automat

Choose Automat when callers should use a typed protocol such as `door.pushButton()` and leave state selection to the implementation. Choose XState when callers need to inspect a snapshot, replay a sequence of data events, or ask which transitions are available.

Porting decisions

- Public API. Automat hides state behind methods (https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/compare.rst#L7-L15). Its typed turnstile (https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/turnstile_typified.py#L15-L40) defines a protocol, a core lock, and transition implementations. The Python port uses event names. It records the refused turn in context so a test can inspect it. A type checker cannot infer those event names from XState JSON.
- State-specific data. The card machine (https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/automat_card.py#L55-L93) stores account details while choosing food. Pass them as state input in XState. The account ID leaves the active inputs when the machine exits `choosing`. The port retains the charged account in the receipt.
- Reentrant calls. Automat defers nested calls with no return value (https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/src/automat/_test/test_type_based.py#L267-L308). Use `enq.raise_event` for work that belongs to the same XState step. A query that must return a value immediately is usually a separate function of the snapshot.
- Unexpected inputs. A second button press while the garage door is opening (https://github.com/glyph/automat/blob/dfcb74cad3622113fb6a89d75ce823ecf5ecbd88/docs/examples/garage_door_security.py#L103-L122) raises `NoTransition`. The XState port leaves the snapshot unchanged. Use `snapshot.check(event)` to distinguish an unhandled input from a handled self-loop.

The 16 scenarios cover 11 tutorial programs and five upstream tests. The examples represent motor commands, lights, and method results as state or context. They run without devices or a payment service.
"""
