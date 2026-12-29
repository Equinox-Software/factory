import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..", "..");
const ADAPTER = join(ROOT, "bin", "agy-sandbox-agent.sh");
const RUNNER = join(ROOT, "contrib", "agy-sandbox", "run.sh");

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

function run(cmd: string[], options: { cwd?: string; env?: Record<string, string> } = {}): RunResult {
  const result = Bun.spawnSync({
    cmd,
    cwd: options.cwd,
    env: { ...process.env, ...options.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  return {
    code: result.exitCode ?? 1,
    stdout: new TextDecoder().decode(result.stdout),
    stderr: new TextDecoder().decode(result.stderr),
  };
}

/** A fake sandbox runner that records its argv and prints a fixed reply. */
function fakeRunner(dir: string, options: { reply?: string; exitCode?: number } = {}) {
  const script = join(dir, "fake-runner.sh");
  const capture = join(dir, "args.txt");
  writeFileSync(
    script,
    `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$@" > "${capture}"
printf '%s\\n' "${options.reply ?? "REPLY"}"
exit ${options.exitCode ?? 0}
`,
  );
  chmodSync(script, 0o755);
  return { script, capture };
}

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), `${prefix}-`));
}

/** The sandbox and its adapter are shell scripts for Linux and macOS. */
const describeOnPosix = describe.skipIf(process.platform === "win32");

describeOnPosix("agy-sandbox-agent adapter", () => {
  test("runs the sandbox runner in the current checkout with a clean argument list", () => {
    const dir = tempDir("agy-adapter");
    const workspace = tempDir("agy-ws");
    const fake = fakeRunner(dir);
    try {
      const result = run([ADAPTER, "--autonomous", "gemini-4-neon", "implement the issue"], {
        cwd: workspace,
        env: { AGY_SANDBOX_RUNNER: fake.script, AGY_SANDBOX_BACKEND: "mock" },
      });

      expect(result.code).toBe(0);
      expect(result.stdout).toBe("REPLY\n");
      const argv = readFileSync(fake.capture, "utf8").trimEnd().split("\n");
      expect(argv).toEqual([
        "--backend",
        "mock",
        "--model",
        "gemini-4-neon",
        "--workspace",
        realpathSync(workspace),
        "--run-dir",
        expect.stringContaining("agy-sandbox."),
        "--",
        "--model",
        "gemini-4-neon",
        "--output-format",
        "text",
        "--dangerously-skip-permissions",
        "--print",
        "implement the issue",
      ]);
      // The temporary run dir is removed unless asked to keep it.
      const runDir = argv[argv.indexOf("--run-dir") + 1];
      expect(existsSync(runDir)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test("reviewers do not get the autonomy bypass", () => {
    const dir = tempDir("agy-adapter");
    const workspace = tempDir("agy-ws");
    const fake = fakeRunner(dir);
    try {
      const result = run([ADAPTER, "gemini-4-neon", "review the diff"], {
        cwd: workspace,
        env: { AGY_SANDBOX_RUNNER: fake.script, AGY_SANDBOX_BACKEND: "mock" },
      });
      expect(result.code).toBe(0);
      const argv = readFileSync(fake.capture, "utf8");
      expect(argv).not.toContain("--dangerously-skip-permissions");
      expect(argv).toContain("review the diff");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test("infers gateway or magpie from the configured environment and never silently picks mock", () => {
    const dir = tempDir("agy-adapter");
    const workspace = tempDir("agy-ws");
    const fake = fakeRunner(dir);
    try {
      const gateway = run([ADAPTER, "gemini-4-neon", "prompt"], {
        cwd: workspace,
        env: {
          AGY_SANDBOX_RUNNER: fake.script,
          AGY_LLM_GATEWAY_URL: "https://gateway.example",
        },
      });
      expect(gateway.code).toBe(0);
      expect(readFileSync(fake.capture, "utf8")).toContain("--backend\ngateway\n");

      const magpie = run([ADAPTER, "gemini-4-neon", "prompt"], {
        cwd: workspace,
        env: {
          AGY_SANDBOX_RUNNER: fake.script,
          AGY_SANDBOX_MAGPIE_URL: "http://127.0.0.1:3425",
        },
      });
      expect(magpie.code).toBe(0);
      expect(readFileSync(fake.capture, "utf8")).toContain("--backend\nmagpie\n");

      const none = run([ADAPTER, "gemini-4-neon", "prompt"], {
        cwd: workspace,
        env: {
          AGY_SANDBOX_RUNNER: fake.script,
          AGY_SANDBOX_BACKEND: "",
          AGY_SANDBOX_GATEWAY_URL: "",
          AGY_LLM_GATEWAY_URL: "",
          AGY_SANDBOX_MAGPIE_URL: "",
        },
      });
      expect(none.code).toBe(64);
      expect(none.stderr).toContain("AGY_SANDBOX_BACKEND=mock|magpie|gateway");
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test("passes --no-build, keeps an explicit run dir and propagates a failing exit code", () => {
    const dir = tempDir("agy-adapter");
    const workspace = tempDir("agy-ws");
    const runDir = tempDir("agy-run");
    const fake = fakeRunner(dir, { reply: "partial", exitCode: 7 });
    try {
      const result = run([ADAPTER, "--backend", "mock", "gemini-4-neon", "prompt"], {
        cwd: workspace,
        env: {
          AGY_SANDBOX_RUNNER: fake.script,
          AGY_SANDBOX_NO_BUILD: "1",
          AGY_SANDBOX_RUN_DIR: runDir,
        },
      });
      expect(result.code).toBe(7);
      expect(result.stdout).toBe("partial\n");
      const argv = readFileSync(fake.capture, "utf8");
      expect(argv).toContain("--no-build\n");
      expect(argv).toContain(runDir);
      expect(existsSync(runDir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(workspace, { recursive: true, force: true });
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  test("rejects an unknown backend and missing arguments with exit 64", () => {
    const badBackend = run([ADAPTER, "--backend", "nope", "m", "p"]);
    expect(badBackend.code).toBe(64);
    expect(badBackend.stderr).toContain("backend must be mock, magpie or gateway");

    const missing = run([ADAPTER, "model-only"]);
    expect(missing.code).toBe(64);
    expect(missing.stderr).toContain("usage:");
  });
});

describeOnPosix("agy-sandbox runner", () => {
  test("has usage help and rejects unknown backends before touching a container engine", () => {
    const help = run(["bash", RUNNER, "--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("--backend mock|magpie|gateway");

    const bad = run(["bash", RUNNER, "--backend", "nope"]);
    expect(bad.code).toBe(64);
    expect(bad.stderr).toContain("--backend must be 'mock', 'magpie' or 'gateway'");
  });

  test("ships the software-factory smoke scenario", () => {
    const scenario = JSON.parse(
      readFileSync(join(ROOT, "contrib", "agy-sandbox", "scenarios", "software-factory-smoke.json"), "utf8"),
    ) as { models: string[]; responses: unknown[]; fallback: { text: string } };
    expect(scenario.models).toContain("gemini-4-neon");
    expect(scenario.responses.length).toBeGreaterThan(0);
    expect(scenario.fallback.text).toBeTruthy();
  });

  test("the mock gateway answers health and generation requests with the scripted reply", async () => {
    const dir = tempDir("agy-gateway");
    const scenario = join(dir, "scenario.json");
    const log = join(dir, "requests.jsonl");
    writeFileSync(scenario, JSON.stringify({ models: ["gemini-4-neon"], responses: [{ text: "PONG" }], fallback: { text: "fallback" } }));
    const port = 20000 + Math.floor(Math.random() * 20000);
    const server = Bun.spawn({
      cmd: [
        "python3",
        "-u",
        join(ROOT, "contrib", "agy-sandbox", "mock_gateway.py"),
        "--host",
        "127.0.0.1",
        "--port",
        String(port),
        "--log",
        log,
        "--scenario",
        scenario,
        "--model",
        "gemini-4-neon",
      ],
      stdout: "ignore",
      stderr: "ignore",
    });
    try {
      let health: Response | null = null;
      for (let attempt = 0; attempt < 80; attempt++) {
        try {
          health = await fetch(`http://127.0.0.1:${port}/healthz`);
          if (health.ok) break;
        } catch {
          // not listening yet
        }
        await Bun.sleep(50);
      }
      expect(health?.ok).toBe(true);
      expect(await health?.json()).toMatchObject({ ok: true, backend: "mock" });

      const response = await fetch(`http://127.0.0.1:${port}/v1beta/models/gemini-4-neon:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: "Bearer secret-key" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "ping" }] }] }),
      });
      expect(response.ok).toBe(true);
      const body = (await response.json()) as { candidates: Array<{ content: { parts: Array<{ text: string }> } }> };
      expect(body.candidates[0].content.parts[0].text).toBe("PONG");

      const logged = readFileSync(log, "utf8");
      expect(logged).toContain("/v1beta/models/gemini-4-neon:generateContent");
      expect(logged).not.toContain("secret-key");
    } finally {
      server.kill();
      await server.exited;
      rmSync(dir, { recursive: true, force: true });
    }
  }, 15_000);
});
