---
name: reduce-dev-ram
description: Measure and reduce the memory (RAM/RSS) of dev servers and build tooling - especially Bun + Vite. Use whenever someone complains about high memory usage, a heavy dev server, OOM kills, swap thrashing, asks "why does vite use so much RAM", wants to tune --smol, JSC heap hints or cgroup limits, or asks whether a runtime flag actually makes things lighter. Also use before recommending any memory flag, so the advice is backed by a measurement instead of folklore.
---

# Reducing dev-server RAM

Memory advice is full of folklore (`--smol` "obviously" helps, `NODE_OPTIONS=--max-old-space-size` "obviously" caps Bun). On a real project most of it does nothing, and the only way to know which lever matters is to measure it. This skill is the measurement method plus what has actually been measured so far.

## Step 1: measure honestly

Use `scripts/measure-dev.sh` (bundled). It starts a dev server on a fixed port, waits for HTTP 200, loads two pages, samples RSS once per second for 10 s and prints the median.

```sh
scripts/measure-dev.sh "label" 5311 PORT=5311 -- bun --smol --bun x vite dev --port 5311 --strictPort
```

Rules that make the numbers trustworthy:
- **Median of samples, not one reading.** RSS swings by tens of MB with GC timing; a single sample invents differences that are not there.
- **Paired rounds.** Alternate A and B three times, always in the same order. Only believe a difference that repeats in every pair.
- **Identical conditions.** Same port, same pages loaded, same checkout state. Run one heavy job at a time on the host.
- **Measure the process that listens** (`ss -ltnp | grep <port>`), not the wrapper shell - a `bun x` wrapper is a few MB, the server is hundreds.

## Step 2: know where the memory goes before tuning

- Check the real runtime: `readlink /proc/<pid>/exe`. A process whose `comm` says `node` can still be Bun in node-compat mode - V8 flags are ignored there.
- Check what config-time imports cost, one by one:
  `bun -e "const m0=process.memoryUsage().rss; await import('<plugin>'); console.log(Math.round((process.memoryUsage().rss-m0)/1048576)+' MB')"`
  This is how you find the one plugin that costs 90 MB before it does anything.
- Distinguish GC heap from everything else. A Vite dev server is mostly module graph, transform output and JIT metadata - heap flags barely move it.

## Step 3: levers, in order of evidence

Measured on a SvelteKit + Tailwind 4 + PWA + Paraglide app, Vite 8, Bun 1.5 (dev server ~400 MB):

| Lever | Effect |
|---|---|
| `BUN_JSC_forceRAMSize=268435456` | ~4-5% less RSS, consistent across pairs. JSC sizes its heap from the memory it detects (host or cgroup); this overrides it. Undocumented but harmless if ignored. |
| cgroup limit (`systemd-run --user --scope -p MemoryMax=512M ...`) | Same heap-sizing mechanism as above, plus a hard cap. Use when the goal is "never eat the host", e.g. around `devserve` or in a quadlet. |
| `--smol` | No measurable effect on a Vite dev server. It configures the small JSC heap profile; keep it where build peaks were a problem, don't expect dev RSS to drop. |
| `optimizeDeps.disabled: 'dev'` | No effect on RSS. |
| `NODE_OPTIONS=--max-old-space-size` / V8 flags | Ignored when the process is Bun in node-compat mode. |
| Excluding a heavy plugin in dev | Real savings (a PWA plugin cost +93 MB), but check what virtual modules it provides first - `virtual:pwa-register/*` is imported by app code and the dev server breaks without it. Only do this with a tested stub or not at all. |

If a project's dev server is far above ~400 MB for a small app, look at plugins and sourcemaps before flags.

## Step 4: verify the app after every config experiment

Config experiments poison `node_modules/.vite` - a run with a broken plugin set leaves a dep cache that keeps returning HTTP 500 afterwards. After restoring the config, `rm -rf node_modules/.vite` and re-check HTTP 200 before trusting anything else.

## Pitfalls learned the hard way

- `pkill -f "vite dev --port 5311"` matches the shell running that very command line and kills your own session. Kill by listener pid from `ss -ltnp` instead.
- Always back up a config before a temporary edit (`cp vite.config.ts /tmp/...bak`) and restore it in the same command, before measuring - a `pkill` can abort the command before the restore runs.
- Do not run experiments in a checkout another session is editing; if you must, verify `git diff` afterwards and commit only your hunks.
- Trust checks: `HTTP 200`, pages render, `bun run check` passes - a server that starts but 500s still has a nice-looking RSS.

## Reporting

Give the baseline, each candidate with its delta, and what you applied (or why not). State honestly when a difference is inside noise, and prefer "no measurable effect" over a story that fits the anecdote.
