// The issues the factory works through.

import type { ForgejoApi, Issue } from "../forgejo/api.ts";
import type { FactoryRuntime, RunOptions } from "./runtime.ts";

/** The issues that are ready, of all repos or only the wanted ones. */
export async function collectIssues(runtime: FactoryRuntime, options: RunOptions): Promise<Issue[]> {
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

export interface SeedDraft {
  repo: string;
  title: string;
  body?: string;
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
