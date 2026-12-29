import type { CommandRunner } from "../shared/process.ts";
import { git } from "./git.ts";
import { gitAuthArgs } from "./providers.ts";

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
  const auth = pushAuth(remote.stdout.trim(), input.githubToken);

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

function pushAuth(remoteUrl: string, token?: string): string[] {
  // Local/file remotes (a mirror on disk) need no credentials.
  if (!token && /^https?:/i.test(remoteUrl)) {
    throw new Error(`a GitHub token is needed to push to ${remoteUrl} (set github.tokenEnv)`);
  }
  return gitAuthArgs({ kind: "github" }, token);
}
