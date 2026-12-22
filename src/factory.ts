import type {
  CommandResult,
  CouncilOutcome,
  FactoryRunResult,
  Issue,
  PullRequest,
  RepoRef,
  ResourceSnapshot,
} from "./types.ts";
import type { FactoryConfig } from "./config.ts";
import type { ForgejoApi } from "./forgejo.ts";
import type { Llm } from "./llm.ts";
import { aggregate, runCouncil } from "./council.ts";
import { implementerPrompt, type BoardPromptInfo, type SeedDraft } from "./prompts.ts";
import { assessCapacity } from "./resources.ts";
import type { Skill } from "./skills.ts";
import type { HomelabContext } from "./homelab.ts";
import type { GateResult } from "./changelog.ts";
import { isMilestoneComplete } from "./milestones.ts";
import type { SyncResult } from "./checkout.ts";
import { clip, slugify } from "./util.ts";
import type { Board } from "./board.ts";
import { join } from "node:path";

/** Everything the loop touches, injectable so tests run without network or LLMs. */
export interface FactoryRuntime {
  config: FactoryConfig;
  forgejo: ForgejoApi;
  agent: { run(prompt: string, cwd: string): Promise<CommandResult> };
  council: Llm[];
  resources: () => Promise<ResourceSnapshot>;
  runTests: (repoName: string, cwd: string) => Promise<CommandResult>;
  prepareCheckout: (repo: RepoRef, branch: string, base: string) => Promise<string>;
  /** Changelog policy of the checkout (absent: no changelog handling). */
  changelog?: {
    exists: (cwd: string) => Promise<boolean>;
    check: (cwd: string, baseRef: string) => Promise<GateResult>;
  };
  /** Merges Forgejo's commits into GitHub once a milestone is done (absent: never). */
  syncUpstream?: (repo: RepoRef, cwd: string, baseBranch: string) => Promise<SyncResult>;
  skills: Skill[];
  homelab: HomelabContext | null;
  /** Shared coordination board (absent: the factory runs without one). */
  board?: Board;
  log: (line: string) => void;
  random: () => number;
}

export interface RunOptions {
  dryRun?: boolean;
  /** Only this repo / issue, instead of a random one from the queue. */
  repo?: string;
  issueNumber?: number;
}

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
    log(`dry run: would branch ai/issue-${issue.number}-${slugify(issue.title)} and implement it`);
    return { status: "dry-run", issue };
  }

  const repoInfo = await forgejo.getRepo(issue.repo);
  if (repoInfo.mirror) {
    return {
      status: "skipped",
      issue,
      reason: `${issue.repo.owner}/${issue.repo.name} is a pull mirror; pushes and PRs are not accepted`,
    };
  }

  const task = `${issue.repo.name}#${issue.number}`;
  await boardOp(runtime, (board) => board.announce(`picked ${task} "${issue.title}"`));
  const assignment = await boardOp(runtime, (board) => board.assign(task, { text: issue.title }));
  if (assignment && !assignment.won) {
    return {
      status: "skipped",
      issue,
      reason: `board: ${assignment.winner ?? "another agent"} already holds ${task}`,
    };
  }

  const labels = config.labels;
  await forgejo.addLabels(issue.repo, issue.number, [labels.working]);
  const branch = `ai/issue-${issue.number}-${slugify(issue.title)}`;
  const checkoutDir = await runtime.prepareCheckout(issue.repo, branch, repoInfo.defaultBranch);

  const testCommand = config.agent.testCommands[issue.repo.name] ?? null;
  const hasChangelog = runtime.changelog ? await runtime.changelog.exists(checkoutDir) : false;
  let pull: PullRequest | null = null;
  let feedback = "";
  let lastScore: number | undefined;

  for (let iteration = 1; iteration <= config.agent.maxIterations; iteration++) {
    const beforeRun = assessCapacity(await runtime.resources(), config.resources);
    if (!beforeRun.ok) {
      await boardOp(runtime, (board) => board.release(task));
      return { status: "skipped", issue, reason: beforeRun.reason };
    }

    log(`iteration ${iteration}/${config.agent.maxIterations}: running the implementer`);
    const agentResult = await runtime.agent.run(
      implementerPrompt({
        issue,
        repo: {
          owner: issue.repo.owner,
          name: issue.repo.name,
          defaultBranch: repoInfo.defaultBranch,
          checkoutDir,
          branch,
        },
        skills: runtime.skills,
        homelab: runtime.homelab,
        testCommand,
        hasChangelog,
        board: runtime.board ? boardPrompt(runtime.board, task) : undefined,
        iteration,
        maxIterations: config.agent.maxIterations,
        previousFeedback: feedback,
      }),
      checkoutDir,
    );

    await boardOp(runtime, (board) =>
      board.note(
        `round ${iteration}: implementer ${agentResult.exitCode === 0 ? "finished" : `exited ${agentResult.exitCode}`}\n${clip(agentResult.stdout || agentResult.stderr, 800)}`,
        { task },
      ),
    );

    if (agentResult.exitCode !== 0) {
      feedback = `The previous run failed (exit ${agentResult.exitCode}). Fix whatever broke:\n${clip(agentResult.stderr || agentResult.stdout, 3000)}`;
      log(`implementer exited ${agentResult.exitCode}, feeding it back`);
      continue;
    }

    if (runtime.changelog) {
      const gate = await runtime.changelog.check(checkoutDir, `origin/${repoInfo.defaultBranch}`);
      if (!gate.ok) {
        feedback = `The changelog check failed:\n${gate.reason}\nUpdate changelog.md, commit and push.`;
        log("changelog missing in a feat/fix commit, feeding it back");
        continue;
      }
    }

    if (testCommand) {
      const beforeTests = assessCapacity(await runtime.resources(), config.resources);
      if (!beforeTests.ok) {
        await boardOp(runtime, (board) => board.release(task));
        return { status: "skipped", issue, reason: beforeTests.reason };
      }

      log(`running the test command for ${issue.repo.name}: ${testCommand}`);
      const tests = await runtime.runTests(issue.repo.name, checkoutDir);
      if (tests.exitCode !== 0) {
        feedback = `The test command \`${testCommand}\` failed. Make it pass:\n${clip(tests.stdout || tests.stderr, 4000)}`;
        log(`tests failed (exit ${tests.exitCode}), feeding it back`);
        continue;
      }
    }

    if (!pull) {
      pull = await forgejo.createPull(issue.repo, {
        title: `${issue.title} (#${issue.number})`,
        head: branch,
        base: repoInfo.defaultBranch,
        body: `Implements #${issue.number}.\n\n${issue.body}`.trim(),
      });
      log(`opened pull request #${pull.number}: ${pull.url}`);
    }

    const diff = await forgejo.pullDiff(issue.repo, pull.number);
    const reviews = await runCouncil(runtime.council, issue, diff);
    if (reviews.length === 0) {
      feedback = "The council returned no usable review. Keep the change clean, push it and try again.";
      continue;
    }
    const outcome = aggregate(reviews, config.council.threshold, config.council.aggregate);
    lastScore = outcome.score;
    await forgejo.comment(issue.repo, pull.number, scoreComment(outcome, config.council.threshold));
    log(`council scored ${outcome.score}/10 (${reviews.map((r) => `${r.model}=${r.score}`).join(", ")})`);

    if (outcome.approved) {
      await forgejo.mergePull(issue.repo, pull.number, "squash");
      await forgejo.addLabels(issue.repo, issue.number, [labels.done]);
      await forgejo.closeIssue(issue.repo, issue.number);
      log(`merged pull request #${pull.number}`);
      await boardOp(runtime, (board) =>
        board.landed(task, `merged PR #${pull!.number} at council score ${outcome.score}/10`),
      );
      await syncMilestone(runtime, issue, checkoutDir, repoInfo.defaultBranch);
      return { status: "merged", issue, pull, score: outcome.score, iterations: iteration };
    }
    feedback = outcome.feedback;
  }

  await forgejo.addLabels(issue.repo, issue.number, [labels.needsHuman]);
  await forgejo.comment(
    issue.repo,
    issue.number,
    `The factory gave up after ${config.agent.maxIterations} rounds` +
      (lastScore !== undefined ? ` (last council score ${lastScore}/10)` : "") +
      `.\n\n${feedback}`.trim(),
  );
  await boardOp(runtime, (board) =>
    board.landed(
      task,
      `needs a human after ${config.agent.maxIterations} rounds` +
        (lastScore !== undefined ? ` (last council score ${lastScore}/10)` : ""),
    ),
  );
  return { status: "escalated", issue, pull: pull ?? undefined, score: lastScore, iterations: config.agent.maxIterations };
}

/** Board failures never fail the factory run - the board is coordination, not the work itself. */
async function boardOp<T>(
  runtime: FactoryRuntime,
  operation: (board: Board) => Promise<T>,
): Promise<T | null> {
  if (!runtime.board) return null;
  try {
    return await operation(runtime.board);
  } catch (error) {
    runtime.log(`board: ${(error as Error).message}`);
    return null;
  }
}

/** The board instructions for the implementer prompt. */
function boardPrompt(board: Board, task: string): BoardPromptInfo {
  const { url, collection } = board.describe();
  const env = [
    ...(url ? [`BOARD_QDRANT_URL=${url}`] : []),
    ...(collection ? [`BOARD_COLLECTION=${collection}`] : []),
    "BOARD_AGENT=implementer",
  ].join(" ");
  const cli = join(import.meta.dir, "..", "bin", "board.ts");
  return {
    url: url ?? "(Qdrant)",
    collection: collection ?? "factory-swarm",
    agent: "implementer",
    task,
    command: `${env} bun ${cli}`,
  };
}

/**
 * After a merge: when that closed the last open issue of its milestone,
 * Forgejo's new commits are merged into GitHub (upstream).
 */
async function syncMilestone(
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

async function collectIssues(runtime: FactoryRuntime, options: RunOptions): Promise<Issue[]> {
  const { config, forgejo } = runtime;
  const names = options.repo ? [options.repo] : config.repos;
  const issues: Issue[] = [];
  for (const name of names) {
    const repo = { owner: config.forgejo.owner, name };
    const open = await forgejo.listOpenIssues(repo, config.labels.ready);
    issues.push(...open);
  }
  return options.issueNumber
    ? issues.filter((issue) => issue.number === options.issueNumber)
    : issues;
}

/** Creates the issues the factory then works through. */
export async function seedIssues(
  forgejo: ForgejoApi,
  owner: string,
  drafts: SeedDraft[],
  readyLabel: string,
): Promise<Issue[]> {
  const created: Issue[] = [];
  for (const draft of drafts) {
    const repo = { owner, name: draft.repo };
    const issue = await forgejo.createIssue(repo, draft.title, draft.body ?? "");
    await forgejo.addLabels(repo, issue.number, [readyLabel]);
    created.push(issue);
  }
  return created;
}

function scoreComment(outcome: CouncilOutcome, threshold: number): string {
  const rows = outcome.reviews.map((review) => `| ${review.model} | ${review.score}/10 | ${review.verdict.replace(/\|/g, "/")} |`);
  return [
    `## Council score: ${outcome.score}/10 (threshold ${threshold}) - ${outcome.approved ? "approved" : "changes required"}`,
    "",
    "| Model | Score | Verdict |",
    "|---|---|---|",
    ...rows,
    "",
    outcome.approved
      ? "Merging."
      : ["### Required changes", ...outcome.reviews.flatMap((review) => review.requiredChanges.map((change) => `- ${change}`))].join("\n"),
  ].join("\n");
}
