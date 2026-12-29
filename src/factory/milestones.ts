import type { Issue } from "../forgejo/api.ts";
import type { FactoryRuntime } from "./runtime.ts";

/**
 * A milestone is done when it has issues and none of them is still open.
 * The factory then merges Forgejo's new commits into GitHub (upstream).
 */
export function isMilestoneComplete(
  issues: Array<{ number: number; state: "open" | "closed" }>,
): boolean {
  return issues.length > 0 && issues.every((issue) => issue.state === "closed");
}

/**
 * After a merge: when that closed the last open issue of its milestone,
 * Forgejo's new commits are merged into GitHub (upstream).
 */
export async function syncMilestone(
  runtime: FactoryRuntime,
  issue: Issue,
  checkoutDir: string,
  baseBranch: string,
): Promise<void> {
  if (!issue.milestone || !runtime.syncUpstream) return;
  const { forgejo, log } = runtime;
  try {
    const issues = await forgejo.listMilestoneIssues(issue.repo, issue.milestone.id);
    if (!isMilestoneComplete(issues)) return;

    log(`milestone "${issue.milestone.title}" is complete - syncing Forgejo commits to GitHub`);
    const sync = await runtime.syncUpstream(issue.repo, checkoutDir, baseBranch);
    if (sync.pushed) {
      log(`pushed ${sync.commits} commit(s) to upstream/${baseBranch}`);
      await forgejo.comment(
        issue.repo,
        issue.number,
        `Milestone "${issue.milestone.title}" is complete - ${sync.commits} commit(s) synced from Forgejo to GitHub.`,
      );
    }
  } catch (error) {
    const message = (error as Error).message;
    log(`milestone sync failed: ${message}`);
    await forgejo
      .comment(issue.repo, issue.number, `The milestone sync to GitHub failed: ${message}`)
      .catch(() => {});
  }
}
