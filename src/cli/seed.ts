import { forgejoToken } from "../config/load.ts";
import type { FactoryConfig } from "../config/types.ts";
import { seedIssues, type SeedDraft } from "../factory/queue.ts";
import { HttpForgejo } from "../forgejo/http.ts";
import { expandHome } from "../shared/paths.ts";
import type { Flags } from "./flags.ts";
import { log } from "./log.ts";

/** Creates the issues of a JSON file, ready for the factory. */
export async function seedCommand(config: FactoryConfig, flags: Flags): Promise<number> {
  const forgejo = new HttpForgejo(config.forgejo.url, forgejoToken(config));
  if (!flags.file) throw new Error("seed needs --file issues.json");
  const drafts = (await Bun.file(expandHome(flags.file)).json()) as SeedDraft[];
  const created = await seedIssues(forgejo, config.forgejo.owner, drafts, config.labels.ready);
  for (const issue of created) log(`created #${issue.number} ${issue.title} (${issue.url})`);
  return 0;
}
