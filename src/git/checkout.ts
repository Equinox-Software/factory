import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "../shared/process.ts";
import { checkoutExists, git } from "./git.ts";
import { gitAuthArgs } from "./providers.ts";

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
  const auth = gitAuthArgs({ kind: "forgejo" }, input.token);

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
    await git(runner, dir, [...gitAuthArgs({ kind: "github" }, input.upstreamToken), "fetch", "upstream", "--prune"]);
  }

  await git(runner, dir, [...auth, "fetch", "origin", "--prune"]);
  await git(runner, dir, ["checkout", input.baseBranch]);
  await git(runner, dir, [...auth, "pull", "--ff-only", "origin", input.baseBranch]);
  // A re-run resets the branch to the current main instead of continuing a stale attempt.
  await git(runner, dir, ["checkout", "-B", input.branch]);
  return dir;
}
