---
name: failure-to-eval
description: Turn recurring agent failures from real history into a reproducible eval, confirm it still fails the same way, then improve prompts, skills and tools until the score rises. Use when asked to build evals from past failures, measure agent quality, or stop recurring mistakes.
---

# Turn recurring failures into evals

Use the prompt below. Reproduce each failure in a small editable test
environment before changing prompts, skills or tools, then iterate against
the score.

## Prompt

```
I want you to go through my entire history across the fleet, take all the failure cases you see popping up regularly, and help me turn them into an eval we can use to improve the quality of the tooling inside of this project. Ideally, we should be able to recreate the specific failure points our agents ran into with everything from the skills to the tools to the system prompt to the Claude and agentmd all included in a simple to edit and modify test environment.

Once you have stripped these use cases out and turned them into an eval, confirm that they still fail the way they did in my real-world usage. Once you have succeeded in this, I want to make them better. We should start iterating on those system prompts, on the skills, on the tools, in order to take a bad score in our own eval up to be as high as possible.

Make sure you actually use Claude Code directly in this eval because I want to take advantage of my subsidized tokens through my subscription. It resets in 4 hours, so do as much of this as you can until then and parallelize heavily.
```

## Guardrails

- Use the agent CLI actually available on the host; do not assume Claude
  Code is installed or logged in.
- Each eval must reproduce the original failure before the fix; record the
  bad score and the improved score.
- Keep the eval fixture self-contained, tiny and cheap to run.
