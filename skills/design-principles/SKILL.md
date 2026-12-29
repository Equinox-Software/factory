---
name: design-principles
description: Durable principles for making product and engineering decisions in this project. Use when a task has a real tradeoff, when requirements are ambiguous, when choosing between approaches, when reviewing a change, or when the user asks "why this way", "what matters here" or "which option fits the project". Also use when principles are missing or need updating, so decisions become reproducible without the human in the loop.
---

# Design principles

Principles are the durable "why" behind decisions: the rules that still hold
when the ticket, the framework or the week changes. They let an agent decide
the many small things without asking, and explain the few large things the
human still decides.

## 1. Find the principles you already have

- Read the repo first: `AGENTS.md`, `CLAUDE.md`, `CONTRIBUTING.md`,
  `README.md`, `docs/*principles*`, architecture docs and recent ADRs.
  The repo's own written principles win over this list.
- Look at recent commits, PRs and issues for unwritten conventions: how the
  project prefers to trade speed against polish, strictness against
  flexibility, or configuration against convention.
- If there is no principles document yet, do not invent one silently. In
  the early phase of a project the human is still in the loop: propose 3 to 7
  principles with a concrete example each, ask for confirmation, then write
  them down (for example `docs/design-principles.md`).

## 2. Starter principles for a software product

Use these as defaults until the project replaces them with sharper ones:

1. **Outcomes over outputs.** A change is done when the user-visible
   outcome is real and measured, not when the code is merged.
2. **Simplicity is a feature.** Prefer the smallest coherent design that
   solves the problem. Delete code, dependencies and settings before adding
   them. Boring technology is an advantage.
3. **Evidence beats intuition.** Test the risky assumption, read the real
   code, measure before optimizing. If a claim cannot be checked, say so.
4. **Reversible, small steps.** Prefer changes that can be understood,
   tested and rolled back on their own. Separate refactors from behaviour
   changes.
5. **Tests are the contract.** Every bug fix gets a regression test. Domain
   logic stays framework-free and testable. A passing test must prove the
   behaviour, not just execute the code.
6. **Accessible, responsive, honest interface.** Works on phone and
   desktop, keyboard and screen reader, with explicit loading, empty, error
   and long-content states. No dark patterns.
7. **Privacy and least privilege by default.** Keep secrets out of code,
   logs and config. Private data stays private. Validate input at the trust
   boundary. Fail closed.
8. **Explicit over implicit.** Surprising magic, hidden global state and
   silent fallbacks are bugs in waiting. Errors explain what happened and
   how to recover.

## 3. Apply them to the decision in front of you

For any non-trivial choice, write down (briefly, in the PR, issue comment
or notes):

- **Decision:** what you are doing.
- **Principles that decide it:** quote the principle(s) from the project
  document or the list above.
- **Alternatives rejected:** what you did not do and why (cost, risk,
  complexity, reversibility).
- **Consequences:** what becomes easier and what becomes harder.
- **When to revisit:** the condition that would change the decision.

When two principles conflict, make the tradeoff explicit and prefer the
one that protects the user, privacy and reversibility first. If the
tradeoff is product-level and the human is still building the principles,
ask a short, concrete question with a recommended answer instead of
guessing.

## 4. Keep the principles alive

- If a new decision repeatedly needs a rule that does not exist yet,
  propose adding that rule (with an example) rather than making the same
  call ad hoc each time.
- If a principle keeps being violated or is contradicted by reality,
  update or delete it. Principles are not slogans; a rule nobody follows is
  noise.
- Record changed principles in the project's decision log or changelog if
  the repo has one.
