# Software factory documentation

The software factory turns labelled Forgejo issues into reviewed, tested pull
requests: an agent implements an issue on a branch, the repo's tests gate it,
and a council of three LLMs scores the diff before anything is merged.

This directory is the long-form documentation. The README is the quick start;
these pages explain how the pieces fit together.

| Page | What it covers |
| --- | --- |
| [The factory](factory.md) | The run loop, configuration, commands, labels, milestones, git topology and the changelog rule. |
| [Setup](setup.md) | The Forgejo identities and accounts, tokens, the writable factory clones and a factory run. |
| [AI backends](ai-backends.md) | Choosing the agent CLI (OpenCode, Claude Code, Codex, agy, custom), bringing your own API keys and running local models. |
| [agy-sandbox](../contrib/agy-sandbox/README.md) | Running pinned Antigravity CLI (`agy`) in a Podman/Docker sandbox with mock, magpie or Enterprise Gateway backends. |
| [Code graph](code-graph.md) | The optional code-intelligence index: what it gives the agent, how to set it up and which commands to use. |
| [Development](development.md) | Running the tests, the type check and the e2e suite. |
| [Changelog](changelog.md) | User-visible changes, newest first. |

All pages are plain Markdown, so they read fine on GitHub or in an editor.
