import type { Issue } from "./types.ts";
import { skillsBlock, type Skill } from "./skills.ts";
import { homelabBlock, type HomelabContext } from "./homelab.ts";

export interface BoardPromptInfo {
  url: string;
  collection: string;
  /** Name this agent writes under. */
  agent: string;
  /** Task id shared by everyone working on this issue. */
  task: string;
  /** Ready-to-run command prefix (env vars + the board CLI path). */
  command: string;
}

/** Tells the implementer how to use the shared swarm board. */
export function boardBlock(board: BoardPromptInfo): string {
  return [
    "## Shared board",
    `You share a coordination board with the orchestrator and any sibling agents: Qdrant at ${board.url}, collection ${board.collection}.`,
    `Your agent name is ${board.agent}; your task id is ${board.task}. Every command below is ready to run from the checkout:`,
    "",
    "```sh",
    `${board.command} inbox`,
    `${board.command} post notes "what you found"`,
    `${board.command} post subtasks "a smaller piece" --parent ${board.task}`,
    `${board.command} post landed "done: summary" --task ${board.task}`,
    `${board.command} list --channel assign`,
    `${board.command} search "some words"`,
    "```",
    "",
    "Read your inbox before you start, post notes as you learn things another agent would need, and do not edit files that a live assignment in `list --channel assign` already covers.",
  ].join("\n");
}

export interface ImplementerInput {
  issue: Issue;
  repo: { owner: string; name: string; defaultBranch: string; checkoutDir: string; branch: string };
  skills: Skill[];
  homelab: HomelabContext | null;
  /** Test command the factory runs afterwards; the agent must make it pass. */
  testCommand: string | null;
  /** The repo has a changelog.md that feat/fix commits must update. */
  hasChangelog?: boolean;
  /** Shared swarm board, when the factory has one configured. */
  board?: BoardPromptInfo;
  iteration: number;
  maxIterations: number;
  /** Council notes or test failures from the previous round. */
  previousFeedback: string;
}

/** The prompt for one implementer run. Each run is a fresh opencode session. */
export function implementerPrompt(input: ImplementerInput): string {
  const { issue, repo } = input;
  const lines = [
    "You are an autonomous engineer in the software factory. Work alone, without asking questions.",
    "",
    `## Task: ${issue.repo.owner}/${issue.repo.name} issue #${issue.number}`,
    `Title: ${issue.title}`,
    "",
    issue.body || "(no description)",
    "",
    "## Workspace",
    `- Checkout: ${repo.checkoutDir} (you are already in it)`,
    `- Branch: ${repo.branch}, created from ${repo.defaultBranch}. Commit and push to this branch only - never to ${repo.defaultBranch}.`,
    "- The factory opens the pull request; you only push the branch.",
    "",
    "## How to work",
    "1. Read the relevant code and the project's README/AGENTS docs before changing anything.",
    "2. Implement the feature or fix the bug the issue asks for - minimal, in the project's style.",
    "3. Add or update tests for what you changed and run the project's whole check set.",
    input.testCommand
      ? `4. The factory will run \`${input.testCommand}\` after you - it must pass.`
      : "4. Run the project's tests, formatter and type check yourself.",
    "5. Commit everything with a conventional commit message and `git push -u origin HEAD`.",
    ...(input.hasChangelog
      ? [
          "- This repo has a changelog.md: every feat/fix commit must update it too. One entry per UTC day - merge into the existing day's entry instead of adding a second one, and write it in plain user-facing words.",
        ]
      : []),
    "",
    "## Host constraints",
    homelabBlock(input.homelab),
    "",
    "## Skills",
    skillsBlock(input.skills, `${issue.title} ${issue.body}`),
    ...(input.board ? ["", boardBlock(input.board)] : []),
  ];

  if (input.previousFeedback) {
    lines.push(
      "",
      `## Round ${input.iteration} of ${input.maxIterations}: the council wants more`,
      "The previous attempt was rejected. Fix these points, then push again:",
      "",
      input.previousFeedback,
    );
  } else {
    lines.push("", `## Round 1 of ${input.maxIterations}`);
  }

  lines.push(
    "",
    "When done, reply with a short summary of what changed and the commands you ran.",
  );
  return lines.join("\n");
}

export interface SeedDraft {
  repo: string;
  title: string;
  body?: string;
}
