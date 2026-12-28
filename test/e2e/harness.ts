// E2E world for the factory CLI: a real bare Forgejo repo served over git
// smart HTTP, the Forgejo REST API faked in-process, a fake opencode on PATH
// and real git checkouts. The CLI runs as a child process - the compiled
// binary when FACTORY_BIN is set, the source entrypoint otherwise.

import { chmod, cp, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { FakeForgejoServer } from "./forgejo.ts";

const repoRoot = join(import.meta.dir, "..", "..");
// Relative FACTORY_BIN values are meant from the repo root, but the factory
// runs inside the temp world - resolve once, here.
const factoryBin = process.env.FACTORY_BIN ? resolve(process.env.FACTORY_BIN) : null;

export interface FactoryResult {
  code: number;
  stdout: string;
  stderr: string;
  /** The parsed JSON the `run` command prints, when it printed one. */
  result: Record<string, unknown> | null;
}

export interface World {
  root: string;
  server: FakeForgejoServer;
  /** Base URL of the fake Forgejo (git over HTTP + REST). */
  serverUrl: string;
  configPath: string;
  env: Record<string, string>;
  /** Runs the factory CLI (bin or source) in the world. */
  factory(args: string[], extraEnv?: Record<string, string>): Promise<FactoryResult>;
  /** Runs git in the bare origin repo and returns stdout. */
  originGit(args: string[]): string;
  stop(): void;
}

const IDENTITY = {
  GIT_AUTHOR_NAME: "e2e",
  GIT_AUTHOR_EMAIL: "e2e@test",
  GIT_COMMITTER_NAME: "e2e",
  GIT_COMMITTER_EMAIL: "e2e@test",
};

function git(cwd: string, args: string[]): string {
  const env = { ...process.env, ...IDENTITY };
  const proc = Bun.spawnSync(["git", ...args], { cwd, env, stdout: "pipe", stderr: "pipe" });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}:\n${proc.stderr.toString()}`);
  }
  return proc.stdout.toString();
}

export async function setupWorld(): Promise<World> {
  const root = await mkdtemp(join(tmpdir(), "factory-e2e-"));
  const home = join(root, "home");
  const originRoot = join(root, "origin");
  const upstreamRoot = join(root, "upstream");
  const seed = join(root, "seed");
  const fakeBin = join(root, "bin");
  const originGit = join(originRoot, "e2e", "demo.git");
  await mkdir(home, { recursive: true });
  await mkdir(seed, { recursive: true });
  await mkdir(upstreamRoot, { recursive: true });
  await mkdir(fakeBin, { recursive: true });

  // A repo with one commit, mirrored to both remotes.
  git(seed, ["init", "-q", "-b", "main"]);
  await writeFile(join(seed, "README.md"), "# demo\n\nThe e2e project.\n");
  git(seed, ["add", "-A"]);
  git(seed, ["commit", "-q", "-m", "Initial commit"]);
  git(root, ["clone", "-q", "--bare", seed, join(upstreamRoot, "demo.git")]);
  await mkdir(join(originRoot, "e2e"), { recursive: true });
  git(root, ["clone", "-q", "--bare", seed, originGit]);
  git(originGit, ["config", "http.receivepack", "true"]);

  // The factory shells out to `opencode`; the fake decision lives in the script.
  await cp(join(import.meta.dir, "bin", "opencode"), join(fakeBin, "opencode"));
  await chmod(join(fakeBin, "opencode"), 0o755);

  const server = new FakeForgejoServer(originRoot);
  const url = await server.start();
  server.addIssue("Add a greeting feature", "The home page should greet the visitor.", ["ai-factory"]);

  const configPath = join(root, "factory.config.json");
  await writeFile(
    configPath,
    JSON.stringify(
      {
        forgejo: { url, tokenEnv: "FORGEJO_TOKEN", owner: "e2e" },
        repos: ["demo"],
        github: { owner: "PXNX", tokenEnv: "GITHUB_TOKEN", repos: { demo: "PXNX/demo" } },
        workdir: join(root, "work"),
        skillsDirs: [],
        homelab: { dir: join(root, "homelab"), portsFile: "ports.tsv" },
        board: null,
        agent: {
          model: "fake/agent",
          maxIterations: 2,
          timeoutMinutes: 5,
          testCommands: { demo: "test -f FEATURE.md" },
        },
        council: { models: ["fake/reviewer-a", "fake/reviewer-b"], threshold: 8, aggregate: "average" },
        resources: { minAvailableMb: 0, minDiskFreeMb: 0 },
      },
      null,
      2,
    ),
  );

  const env: Record<string, string> = {
    ...IDENTITY,
    HOME: home,
    PATH: `${fakeBin}:${process.env.PATH ?? ""}`,
    FORGEJO_TOKEN: "e2e-token",
    GITHUB_TOKEN: "e2e-github-token",
    FAKE_OPENCODE_LOG: join(root, "opencode.log"),
    // The checkout adds a GitHub upstream; send it to the local bare repo.
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: `url.file://${upstreamRoot}/.insteadOf`,
    GIT_CONFIG_VALUE_0: "https://github.com/PXNX/",
  };

  const factory = async (args: string[], extraEnv: Record<string, string> = {}): Promise<FactoryResult> => {
    const command = factoryBin ? [factoryBin, ...args] : [process.execPath, join(repoRoot, "bin", "factory.ts"), ...args];
    const proc = Bun.spawn(command, {
      cwd: root,
      env: { ...process.env, ...env, ...extraEnv },
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, stderr] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    const code = await proc.exited;
    let result: Record<string, unknown> | null = null;
    try {
      result = JSON.parse(stdout) as Record<string, unknown>;
    } catch {
      // not JSON (usage errors, crashes) - the raw output is on the result
    }
    return { code, stdout, stderr, result };
  };

  return {
    root,
    server,
    serverUrl: url,
    configPath,
    env,
    factory,
    originGit: (args) => git(originGit, args),
    stop: () => server.stop(),
  };
}
