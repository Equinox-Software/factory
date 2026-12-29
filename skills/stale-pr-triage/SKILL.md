---
name: stale-pr-triage
description: Review every open issue and PR in a repo, check it against current code and recent history, and close what is fixed, duplicated, stale, out of scope or too small (leaning toward closing). Use when the user asks to triage stale PRs/issues, clean the backlog, or reduce open items.
---

# Triage stale PRs and issues

Use the prompt below. Show the human totals and samples before closing
anything, leave maintainer-touched items alone, and recheck each item for
new activity right before closing it.

## Prompt

```
This repo has too many PRs and open issues right now. Help me close as many as possible without losing anything important. Code is cheap nowadays thanks to agents, operate accordingly.

Review every issue and PR currently open in this repo. Every single one. Use workflows, with about 30 agents at a time so you don't take down this machine. Be conscious of ram and cpu usage.

Make sure each reviewer reads the whole pr/issue, checks it against the current code, recent commits and past closed items. Close it if it's fixed, a duplicate, stale, out of scope or too small to matter. Lean toward closing. We can always reopen.

Anything that was touched by a maintainer in the last 7 days should be left alone.

Before you close anything, show me the totals, 20 examples including the ones you're least sure about, and 3 sample comments.

Once I approve, recheck each one for new activity right before closing it. Leave a short reason, and say it was an automated pass and we'll reopen it if we got it wrong. Try to be efficient with GitHub rate limits (look at T3 Code's repo if you want help being more efficient with them). Finish with the open items I should look at first.
```

## Guardrails

- Never close without the user's approval of the batch.
- Recheck for new comments or pushes immediately before closing.
- Stay within rate limits and do not spawn more workers than memory allows.
