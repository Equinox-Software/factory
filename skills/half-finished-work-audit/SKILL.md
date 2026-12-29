---
name: half-finished-work-audit
description: Find operations spanning multiple systems (database, queue, payment provider, email, cache), examine every gap between steps assuming the process dies there, and flag states nobody notices or recovers manually. Read-only audit first.
---

# Half-finished work

Use the prompt below as a read-only audit. Map each multi-system operation,
then test the "process dies between step N and N+1" question for every gap.

## Prompt

```
Find every operation that changes more than one system: database, queue, payment provider, email, cache.

For each gap between steps, assume the process dies there. What state are we left in, who notices, and how does it recover? Flag every case where the answer is "nobody" or "manually".
```

## Guardrails

- Read-only first; trace the real code paths and jobs.
- For each gap name the leftover state, the observer (if any) and recovery
  path.
- Prioritise gaps with no observer and manual recovery.
