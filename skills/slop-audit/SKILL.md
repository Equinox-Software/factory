---
name: slop-audit
description: Audit a codebase for AI slop: tests that cannot fail, wrappers that do nothing, comments repeating code, dead compatibility paths, impossible-case handling and duplicated logic. Use when asked for a slop audit, AI slop review, cleanup pass, or "what can we delete".
---

# Audit the codebase for AI slop

Use the prompt below. Build the catalog first, read every source and test
file in full, and let a second pass try to prove each finding is needed
before anything is changed or deleted.

## Prompt

```
I'm sending you deep on a SLOP AUDIT. Use a workflow with tons of subagents. Leave no stone unturned.

1. Search the web for real examples of the junk LLMs add to codebases and turn them into a catalog: tests that can't fail, wrappers that do nothing, comments that repeat the code, "legacy" support nobody needs, handling for cases that can't happen, the same logic written three times.
2. Read every source and test file in full against that catalog. No sampling.
3. Give every finding to a second agent whose job is to prove the code is needed. Imports aren't the only callers. Check config, entry points, build scripts, dynamic loading and anything other people install or fork.
4. Merge duplicates so each line is only counted once.

Don't change any code yet. Come back with the types of slop, where they are, how many lines can go, how risky each group is and any real bugs you found along the way.
```

## Guardrails

- Stay read-only for the audit; deletion or edits come only after review.
- Keep memory limits in mind when spawning parallel scanners.
- Report findings by type, location, removable lines and risk.
