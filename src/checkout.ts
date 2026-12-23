import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "./llm.ts";

export interface CheckoutInput {
  /** Forgejo clone URL - the origin remote. */
  originUrl: string;
  /** GitHub clone URL - the upstream remote. */
  upstreamUrl?: string;
  workdir: string;
  repoName: string;
  branch: string;
  baseBranch: string;
  /** Forgejo token, passed per git command so it never lands in .git/config. */
  token?: string;
  /** GitHub token for the upstream remote - the Forgejo token must never go there. */
  upstreamToken?: string;
}

/**
 * Clones (or updates) the repo and puts it on a fresh branch based on the
 * current base branch. origin is the Forgejo remote, upstream the GitHub one.
 * Returns the checkout directory.
 */
export async function prepareCheckout(runner: CommandRunner, input: CheckoutInput): Promise<string> {
  await mkdir(input.workdir, { recursive: true });
  const dir = join(input.workdir, input.repoName);
  const auth = forgejoAuth(input.token);

  const exists = await checkoutExists(dir);
  if (exists) {
    await git(runner, dir, ["remote", "set-url", "origin", input.originUrl]);
  } else {
    await git(runner, input.workdir, [...auth, "clone", input.originUrl, input.repoName]);
  }

  if (input.upstreamUrl) {
    const remotes = await runner.run("git", ["remote"], { cwd: dir });
    const known = remotes.stdout.split(/\r?\n/).map((line) => line.trim());
    await git(
      runner,
      dir,
      known.includes("upstream")
        ? ["remote", "set-url", "upstream", input.upstreamUrl]
        : ["remote", "add", "upstream", input.upstreamUrl],
    );
    await git(runner, dir, [...githubAuthHeader(input.upstreamToken), "fetch", "upstream", "--prune"]);
  }

  await git(runner, dir, [...auth, "fetch", "origin", "--prune"]);
  await git(runner, dir, ["checkout", input.baseBranch]);
  await git(runner, dir, [...auth, "pull", "--ff-only", "origin", input.baseBranch]);
  // A re-run resets the branch to the current main instead of continuing a stale attempt.
  await git(runner, dir, ["checkout", "-B", input.branch]);
  return dir;
}

export interface CloneInput {
  /** Repository URL to clone. */
  url: string;
  /** The workspace directory the project is cloned into. */
  workdir: string;
  /** Directory name inside the workspace. */
  name: string;
  /** `git -c` auth arguments from the matching provider, if any. */
  auth?: string[];
}

export interface CloneResult {
  dir: string;
  /** True when the project was already there and only fetched. */
  reused: boolean;
}

/**
 * Clones a project into the workspace, or fetches it when the checkout is
 * already there with the same origin. Never deletes or hijacks an existing
 * directory: a different origin is an error the user has to resolve.
 */
export async function cloneProject(runner: CommandRunner, input: CloneInput): Promise<CloneResult> {
  await mkdir(input.workdir, { recursive: true });
  const dir = join(input.workdir, input.name);
  const auth = input.auth ?? [];

  if (await checkoutExists(dir)) {
    const origin = await runner.run("git", ["remote", "get-url", "origin"], { cwd: dir });
    const current = origin.exitCode === 0 ? origin.stdout.trim() : "";
    const normalize = (value: string): string => value.replace(/\.git$/i, "").replace(/\/+$/, "");
    if (normalize(current) !== normalize(input.url)) {
      throw new Error(
        `${dir} already exists with origin ${current || "(none)"} - clone ${input.url} under another name (--name) or into another workspace (--into)`,
      );
    }
    await git(runner, dir, [...auth, "fetch", "origin", "--prune"]);
    return { dir, reused: true };
  }

  await git(runner, input.workdir, [...auth, "clone", input.url, input.name]);
  return { dir, reused: false };
}

export interface SyncInput {
  dir: string;
  baseBranch: string;
  /** Token for pushing to GitHub (upstream). */
  githubToken?: string;
  branch?: string;
}

export interface SyncResult {
  /** Commits on origin/main that upstream/main does not have yet. */
  commits: number;
  pushed: boolean;
}

/**
 * Merges the new Forgejo commits into GitHub: fetch both remotes, merge
 * origin/<base> into a local copy of upstream/<base> and push it back.
 * Nothing to do when upstream already has every commit.
 */
export async function syncToUpstream(runner: CommandRunner, input: SyncInput): Promise<SyncResult> {
  const { dir, baseBranch } = input;

  const remote = await runner.run("git", ["remote", "get-url", "upstream"], { cwd: dir });
  if (remote.exitCode !== 0) {
    throw new Error(`no upstream remote in ${dir}: ${remote.stderr.slice(0, 300)}`);
  }
  const auth = githubAuth(remote.stdout.trim(), input.githubToken);

  await git(runner, dir, ["fetch", "origin"]);
  await git(runner, dir, ["fetch", "upstream"]);

  const ahead = await runner.run(
    "git",
    ["rev-list", "--count", `upstream/${baseBranch}..origin/${baseBranch}`],
    { cwd: dir },
  );
  if (ahead.exitCode !== 0) {
    throw new Error(`git rev-list failed: ${ahead.stderr.slice(0, 300)}`);
  }
  const commits = Number(ahead.stdout.trim() || 0);
  if (commits === 0) return { commits: 0, pushed: false };

  const syncBranch = `sync/${baseBranch}`;
  await git(runner, dir, ["checkout", "-B", syncBranch, `upstream/${baseBranch}`]);
  await git(runner, dir, ["merge", "--no-edit", `origin/${baseBranch}`]);
  await git(runner, dir, [...auth, "push", "upstream", `${syncBranch}:${baseBranch}`]);
  await git(runner, dir, ["checkout", input.branch ?? "-"]);
  return { commits, pushed: true };
}

function forgejoAuth(token?: string): string[] {
  return token ? ["-c", `http.extraHeader=Authorization: token ${token}`] : [];
}

function githubAuthHeader(token?: string): string[] {
  if (!token) return [];
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return ["-c", `http.extraHeader=Authorization: basic ${basic}`];
}

function githubAuth(remoteUrl: string, token?: string): string[] {
  if (!token) {
    // Local/file remotes (a mirror on disk) need no credentials.
    if (/^https?:/i.test(remoteUrl)) {
      throw new Error(`a GitHub token is needed to push to ${remoteUrl} (set github.tokenEnv)`);
    }
    return [];
  }
  return githubAuthHeader(token);
}

async function checkoutExists(dir: string): Promise<boolean> {
  try {
    return await Bun.file(join(dir, ".git", "HEAD")).exists();
  } catch {
    return false;
  }
}

async function git(runner: CommandRunner, cwd: string, args: string[]): Promise<void> {
  const result = await runner.run("git", args, { cwd, timeoutMs: 5 * 60_000 });
  if (result.exitCode !== 0) {
    // Leave the auth header (and its -c) out of the message.
    const printable = args.filter((arg, index) => arg !== "-c" && args[index - 1] !== "-c");
    throw new Error(
      `git ${printable.join(" ")} failed in ${cwd}: ${result.stderr.slice(0, 500)}`,
    );
  }
}
