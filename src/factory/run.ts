// One run of the factory: pick an issue, claim it, work on it in rounds, and
// merge the result or hand it to a human.

import type { Issue, PullRequest } from "../forgejo/api.ts";
import { assessCapacity } from "../host/resources.ts";
import { slugify } from "../shared/text.ts";
import { syncMilestone } from "./milestones.ts";
import { collectIssues } from "./queue.ts";
import { playRound, type Work } from "./round.ts";
import type { FactoryRunResult, FactoryRuntime, RunOptions } from "./runtime.ts";
import { TaskBoard } from "./task-board.ts";

/** Picks one issue, implements it, gets it reviewed, merges it or escalates. */
export async function runOnce(runtime: FactoryRuntime, options: RunOptions = {}): Promise<FactoryRunResult> {
  const { config, forgejo, log } = runtime;

  const capacity = assessCapacity(await runtime.resources(), config.resources);
  if (!capacity.ok) return { status: "skipped", reason: capacity.reason };

  const issues = await collectIssues(runtime, options);
  if (issues.length === 0) return { status: "idle" };
  const issue = issues[Math.floor(runtime.random() * issues.length) % issues.length];
  log(`picked issue #${issue.number} "${issue.title}" (${issue.repo.owner}/${issue.repo.name})`);

  if (options.dryRun) {
    log(`dry run: would branch ${branchName(issue)} and implement it`);
    return { status: "dry-run", issue };
  }

  const repo = await forgejo.getRepo(issue.repo);
  if (repo.mirror) {
    return {
      status: "skipped",
      issue,
      reason: `${issue.repo.owner}/${issue.repo.name} is a pull mirror; pushes and PRs are not accepted`,
    };
  }

  const task = `${issue.repo.name}#${issue.number}`;
  const board = new TaskBoard(runtime.board, task, log);
  const claim = await board.claim(issue.title);
  if (claim && !claim.won) {
    return { status: "skipped", issue, reason: `board: ${claim.winner ?? "another agent"} already holds ${task}` };
  }

  try {
    return await workOn(runtime, await startWork(runtime, issue, board, repo.defaultBranch));
  } catch (error) {
    // Nobody works on it any more, so the next run may pick it up.
    await board.release();
    throw error;
  }
}

const branchName = (issue: Issue): string => `ai/issue-${issue.number}-${slugify(issue.title)}`;

async function startWork(runtime: FactoryRuntime, issue: Issue, board: TaskBoard, baseBranch: string): Promise<Work> {
  const { config, forgejo } = runtime;
  await forgejo.addLabels(issue.repo, issue.number, [config.labels.working]);
  const branch = branchName(issue);
  const checkoutDir = await runtime.prepareCheckout(issue.repo, branch, baseBranch);
  return {
    issue,
    board,
    branch,
    baseBranch,
    checkoutDir,
    hasChangelog: (await runtime.changelog?.exists(checkoutDir)) ?? false,
    testCommand: config.agent.testCommands[issue.repo.name] ?? null,
    feedback: "",
  };
}

async function workOn(runtime: FactoryRuntime, work: Work): Promise<FactoryRunResult> {
  const { maxIterations } = runtime.config.agent;
  for (let round = 1; round <= maxIterations; round++) {
    const end = await playRound(runtime, work, round);
    if (end.kind === "approved") return merge(runtime, work, end.pull, end.score, round);
    if (end.kind === "no-capacity") {
      await work.board.release();
      return { status: "skipped", issue: work.issue, reason: end.reason };
    }
    work.feedback = end.feedback;
  }
  return escalate(runtime, work);
}

async function merge(runtime: FactoryRuntime, work: Work, pull: PullRequest, score: number, iterations: number): Promise<FactoryRunResult> {
  const { config, forgejo, log } = runtime;
  const { issue } = work;
  await forgejo.mergePull(issue.repo, pull.number, "squash");
  await forgejo.addLabels(issue.repo, issue.number, [config.labels.done]);
  await forgejo.closeIssue(issue.repo, issue.number);
  log(`merged pull request #${pull.number}`);
  await work.board.landed(`merged PR #${pull.number} at council score ${score}/10`);
  await syncMilestone(runtime, issue, work.checkoutDir, work.baseBranch);
  return { status: "merged", issue, pull, score, iterations };
}

/** Hands the issue to a human, with what was still wrong. */
async function escalate(runtime: FactoryRuntime, { issue, board, pull, score, feedback }: Work): Promise<FactoryRunResult> {
  const { config, forgejo } = runtime;
  const { maxIterations } = config.agent;
  const lastScore = score === undefined ? "" : ` (last council score ${score}/10)`;
  await forgejo.addLabels(issue.repo, issue.number, [config.labels.needsHuman]);
  await forgejo.comment(issue.repo, issue.number, `The factory gave up after ${maxIterations} rounds${lastScore}.\n\n${feedback}`.trim());
  await board.landed(`needs a human after ${maxIterations} rounds${lastScore}`);
  return { status: "escalated", issue, pull, score, iterations: maxIterations };
}
