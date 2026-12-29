import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { CommandRunner } from "../shared/process.ts";
import { checkoutExists, git } from "./git.ts";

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
