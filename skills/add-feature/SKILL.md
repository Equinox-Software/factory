---
name: add-feature
description: Plan and implement a new feature end to end in a codebase - investigate the existing structure first, then change every layer the feature touches (UI, server, data, mock, translations, docs, changelog), verify it, and commit it cleanly. Use whenever the user asks to add, build, implement or extend something - a page, endpoint, tool, setting, chart, command or workflow - especially in a large repo where guessing at conventions would produce inconsistent code.
---

# Add a feature

A feature that only touches one file is the exception. The work is knowing
which layers this repo has and changing each one the way its neighbours do.

## 1. Understand before writing

- Read the repo's `AGENTS.md` / `CONTRIBUTING.md` and the package scripts.
  They carry the conventions (language, commit format, test commands,
  changelog rules) that no amount of guessing will reproduce.
- Find one existing feature closest to the new one and read it fully,
  end to end: route/page, server load, API call, types, mock/fixtures,
  tests, messages. The new feature should be a sibling of it.
- Map the layers. A typical web monorepo has: frontend page + components,
  server load/action, backend endpoint, database query, shared types,
  dev mock, i18n messages, unit/e2e tests, docs.
- Decide scope explicitly: what is in, what is out, and what the user will
  see. If the request is ambiguous, pick the most useful reading, state the
  assumption in your reply, and build it - do not stop to ask unless a
  decision is genuinely impossible to reverse.

## 2. Plan in small steps

Write the step list before coding, ordered so each step leaves the tree
working:

1. data/backend (query + endpoint + tests)
2. server load/action + types
3. mock/fixtures so the feature is testable without a database
4. UI
5. i18n, docs, changelog
6. verification, commit(s)

## 3. Implement

- **Backend**: add the query where its siblings live, whitelist inputs,
  validate parameters, return the house JSON shape. Add unit tests next
  to the existing ones.
- **Frontend server**: load the data in `+page.server.ts`/API module,
  handle failure the same way neighbouring code does (catch + log,
  empty state, or error page).
- **Mock**: extend the fake/dev API with a realistic fixture for the new
  endpoint, so the feature can be exercised in dev and e2e. A feature the
  mock cannot answer is a feature nobody can test.
- **UI**: reuse the repo's design system and components; daisyUI/Tailwind
  or utility classes before custom CSS. Handle the four states - loading,
  empty, error, full - and the responsive breakpoints.
- **i18n**: every user-visible string goes through the message catalog
  (`messages/en.json` and the German one), no hardcoded text.
- **Docs/changelog**: follow the repo's rules; user-facing changelog
  entries are one per day, merged into the existing day.

## 4. Verify

Run the repo's full check set, one heavy job at a time on small machines:
format (`bun fmt`), type check (`bun run check`), lint, unit tests, and a
production build. For UI, load the `verify-layout` and `verify-interaction`
skills and check the feature in the browser at phone and desktop widths,
including its empty and error states.

## 5. Commit

Follow the repo's commit format exactly (e.g.
`feat(scope): Add ...`), split into logical commits, and only push when
the batch is verified and the repo's deploy rules allow it.

Finish with a short report: what was added, which layers changed, what was
verified (with the actual output), and what remains open.
