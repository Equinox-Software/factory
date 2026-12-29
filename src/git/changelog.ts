import type { CommandRunner } from "../shared/process.ts";

export const CHANGELOG = "changelog.md";

export interface GateResult {
  ok: boolean;
  reason?: string;
}

const isFeatureOrFix = (subject: string) => /^[0-9a-f]+ (feat|fix)(\([^)]*\))?!?:/.test(subject);

/**
 * A repo with a changelog.md must update it in every feat/fix commit.
 * Checks the commits between [baseRef] (e.g. origin/main) and HEAD.
 */
export async function checkChangelog(
  runner: CommandRunner,
  cwd: string,
  baseRef: string,
): Promise<GateResult> {
  const hasChangelog = await runner.run("git", ["cat-file", "-e", `${baseRef}:${CHANGELOG}`], { cwd });
  if (hasChangelog.exitCode !== 0) return { ok: true };

  const log = await runner.run("git", ["log", "--format=%h %s", `${baseRef}..HEAD`], { cwd });
  if (log.exitCode !== 0) {
    return { ok: false, reason: `could not read the commit log: ${log.stderr.slice(0, 200)}` };
  }
  const featureCommits = log.stdout.split(/\r?\n/).filter(Boolean).filter(isFeatureOrFix);
  if (featureCommits.length === 0) return { ok: true };

  const changed = await runner.run("git", ["diff", "--name-only", `${baseRef}...HEAD`], { cwd });
  if (changed.exitCode !== 0) {
    return { ok: false, reason: `could not read the changed files: ${changed.stderr.slice(0, 200)}` };
  }
  const touched = changed.stdout
    .split(/\r?\n/)
    .map((line) => line.trim().toLowerCase())
    .filter(Boolean);

  if (touched.includes(CHANGELOG)) return { ok: true };
  return {
    ok: false,
    reason:
      `${CHANGELOG} exists but was not updated, and these commits are features or fixes:\n` +
      featureCommits.map((commit) => `  ${commit}`).join("\n"),
  };
}
