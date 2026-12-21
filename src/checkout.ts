import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "./llm.ts";

export interface CheckoutInput {
  /** e.g. https://git.example/owner/repo.git */
  cloneUrl: string;
  workdir: string;
  repoName: string;
  branch: string;
  baseBranch: string;
  /** Forgejo token, passed per git command so it never lands in .git/config. */
  token?: string;
}

/**
 * Clones (or updates) the repo and puts it on a fresh branch based on the
 * current base branch. Returns the checkout directory.
 */
export async function prepareCheckout(runner: CommandRunner, input: CheckoutInput): Promise<string> {
  await mkdir(input.workdir, { recursive: true });
  const dir = join(input.workdir, input.repoName);
  const auth = input.token
    ? ["-c", `http.extraHeader=Authorization: token ${input.token}`]
    : [];

  const exists = await checkoutExists(dir);
  if (exists) {
    await git(runner, dir, [...auth, "fetch", "origin", "--prune"]);
  } else {
    await git(runner, input.workdir, [...auth, "clone", input.cloneUrl, input.repoName]);
  }

  await git(runner, dir, ["checkout", input.baseBranch]);
  await git(runner, dir, [...auth, "pull", "--ff-only", "origin", input.baseBranch]);
  // A re-run resets the branch to the current main instead of continuing a stale attempt.
  await git(runner, dir, ["checkout", "-B", input.branch]);
  return dir;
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
