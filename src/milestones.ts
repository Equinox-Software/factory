/**
 * A milestone is done when it has issues and none of them is still open.
 * The factory then merges Forgejo's new commits into GitHub (upstream).
 */
export function isMilestoneComplete(
  issues: Array<{ number: number; state: "open" | "closed" }>,
): boolean {
  return issues.length > 0 && issues.every((issue) => issue.state === "closed");
}
