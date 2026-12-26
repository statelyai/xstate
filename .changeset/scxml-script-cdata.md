---
'@xstate/scxml': patch
---

`<script>` elements with a CDATA section now run. Previously, the code in the CDATA section was ignored. `<content>` inside `<donedata>` also keeps all of its text now.

```xml
<script><![CDATA[if (count < 10 && ready) { count = count + 1; }]]></script>
```
