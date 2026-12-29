---
name: source-of-truth-audit
description: Find every fact stored or calculated in more than one place, name the owner, copies, sync mechanism and consequences of disagreement, showing real disagreements before theoretical ones. Read-only audit first.
---

# Multiple sources of truth

Use the prompt below as a read-only audit. Search for duplicated
calculations, caches and stored copies, then name the canonical owner and
show real observed disagreements first.

## Prompt

```
Find every fact we store or calculate in more than one place.

For each, name the owner, the copies, how they sync and what happens when they disagree. Show me real disagreements first, theoretical ones last.
```

## Guardrails

- Read-only first; show real mismatches with data or code evidence where
  possible, and mark theoretical ones as such.
- For each fact, name the canonical owner and the sync path.
- Keep findings ranked by real observed disagreement, then risk.
