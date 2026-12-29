// One round of work on an issue: implement, check, review. Every step either
// passes or ends the round.

import type { Issue, PullRequest } from "../forgejo/api.ts";
import { assessCapacity } from "../host/resources.ts";
import { clip } from "../shared/text.ts";
import { aggregate, runCouncil, scoreComment } from "./council.ts";
import { implementerPrompt } from "./implementer-prompt.ts";
import type { FactoryRuntime } from "./runtime.ts";
import type { TaskBoard } from "./task-board.ts";

/** An issue on its branch, and how far it got. */
export interface Work {
  issue: Issue;
  board: TaskBoard;
  branch: string;
  baseBranch: string;
  checkoutDir: string;
  hasChangelog: boolean;
  testCommand: string | null;
  /** Opened in the first round that passes the checks. */
  pull?: PullRequest;
  /** Of the last review. */
  score?: number;
  /** What the next round has to fix. */
  feedback: string;
}

export type RoundEnd =
  | { kind: "approved"; pull: PullRequest; score: number }
  | { kind: "rejected"; feedback: string }
  | { kind: "no-capacity"; reason?: string };

const rejected = (feedback: string): RoundEnd => ({ kind: "rejected", feedback });

export async function playRound(runtime: FactoryRuntime, work: Work, round: number): Promise<RoundEnd> {
  return (
    (await checkCapacity(runtime)) ??
    (await implement(runtime, work, round)) ??
    (await checkChangelog(runtime, work)) ??
    (await runTests(runtime, work)) ??
    (await review(runtime, work, await openPull(runtime, work)))
  );
}

async function checkCapacity({ resources, config }: FactoryRuntime): Promise<RoundEnd | null> {
  const capacity = assessCapacity(await resources(), config.resources);
  return capacity.ok ? null : { kind: "no-capacity", reason: capacity.reason };
}

async function implement(runtime: FactoryRuntime, work: Work, round: number): Promise<RoundEnd | null> {
  const { issue, checkoutDir } = work;
  const { maxIterations } = runtime.config.agent;
  runtime.log(`iteration ${round}/${maxIterations}: running the implementer`);
  const prompt = implementerPrompt({
    issue,
    repo: { ...issue.repo, defaultBranch: work.baseBranch, checkoutDir, branch: work.branch },
    skills: runtime.skills,
    homelab: runtime.homelab,
    testCommand: work.testCommand,
    hasChangelog: work.hasChangelog,
    board: work.board.promptInfo(),
    iteration: round,
    maxIterations,
    previousFeedback: work.feedback,
  });
  const { exitCode, stdout, stderr } = await runtime.agent.run(prompt, checkoutDir);

  await work.board.note(`round ${round}: implementer ${exitCode === 0 ? "finished" : `exited ${exitCode}`}\n${clip(stdout || stderr, 800)}`);
  if (exitCode === 0) return null;
  runtime.log(`implementer exited ${exitCode}, feeding it back`);
  return rejected(`The previous run failed (exit ${exitCode}). Fix whatever broke:\n${clip(stderr || stdout, 3000)}`);
}

async function checkChangelog(runtime: FactoryRuntime, work: Work): Promise<RoundEnd | null> {
  const gate = await runtime.changelog?.check(work.checkoutDir, `origin/${work.baseBranch}`);
  if (!gate || gate.ok) return null;
  runtime.log("changelog missing in a feat/fix commit, feeding it back");
  return rejected(`The changelog check failed:\n${gate.reason}\nUpdate changelog.md, commit and push.`);
}

async function runTests(runtime: FactoryRuntime, { issue, checkoutDir, testCommand }: Work): Promise<RoundEnd | null> {
  if (!testCommand) return null;
  const noCapacity = await checkCapacity(runtime);
  if (noCapacity) return noCapacity;

  runtime.log(`running the test command for ${issue.repo.name}: ${testCommand}`);
  const { exitCode, stdout, stderr } = await runtime.runTests(issue.repo.name, checkoutDir);
  if (exitCode === 0) return null;
  runtime.log(`tests failed (exit ${exitCode}), feeding it back`);
  return rejected(`The test command \`${testCommand}\` failed. Make it pass:\n${clip(stdout || stderr, 4000)}`);
}

async function openPull(runtime: FactoryRuntime, work: Work): Promise<PullRequest> {
  if (work.pull) return work.pull;
  const { issue } = work;
  work.pull = await runtime.forgejo.createPull(issue.repo, {
    title: `${issue.title} (#${issue.number})`,
    head: work.branch,
    base: work.baseBranch,
    body: `Implements #${issue.number}.\n\n${issue.body}`.trim(),
  });
  runtime.log(`opened pull request #${work.pull.number}: ${work.pull.url}`);
  return work.pull;
}

async function review(runtime: FactoryRuntime, work: Work, pull: PullRequest): Promise<RoundEnd> {
  const { forgejo, council, log } = runtime;
  const { threshold, aggregate: mode } = runtime.config.council;
  const { issue } = work;
  const reviews = await runCouncil(council, issue, await forgejo.pullDiff(issue.repo, pull.number));
  if (reviews.length === 0) {
    return rejected("The council returned no usable review. Keep the change clean, push it and try again.");
  }
  const outcome = aggregate(reviews, threshold, mode);
  work.score = outcome.score;
  await forgejo.comment(issue.repo, pull.number, scoreComment(outcome, threshold));
  log(`council scored ${outcome.score}/10 (${reviews.map(({ model, score }) => `${model}=${score}`).join(", ")})`);
  return outcome.approved ? { kind: "approved", pull, score: outcome.score } : rejected(outcome.feedback);
}
