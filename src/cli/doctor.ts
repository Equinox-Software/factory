import { describeAi } from "../agents/invocation.ts";
import { aiSettings } from "../agents/settings.ts";
import { openBoard } from "../board/connect.ts";
import type { FactoryConfig } from "../config/types.ts";
import { HttpForgejo } from "../forgejo/http.ts";
import { configuredProviders, providerToken } from "../git/providers.ts";
import { loadHomelab } from "../host/homelab.ts";
import { assessCapacity, readResources } from "../host/resources.ts";
import { discoverSkillsFrom } from "../skills/skills.ts";

function showProviders(config: FactoryConfig): void {
  console.log("providers:");
  for (const { name, provider } of configuredProviders(config)) {
    const providerAuthToken = providerToken(provider);
    const state = provider.tokenEnv ? (providerAuthToken ? " (set)" : " (missing)") : "";
    console.log(
      `  ${name.padEnd(12)} ${provider.kind.padEnd(9)} ${provider.url} owner=${provider.owner || "-"} token=${provider.tokenEnv || "-"}${state}`,
    );
  }
}

function showAi(config: FactoryConfig): void {
  try {
    const ai = aiSettings(config);
    console.log("ai backends:");
    for (const line of describeAi(ai)) console.log(`  ${line}`);
    for (const role of [ai.implementer, ai.reviewers]) {
      const binary = role.cli === "custom" ? role.command?.[0] : role.cli;
      if (binary && !Bun.which(binary)) console.log(`  warning: ${binary} is not on PATH`);
    }
  } catch (error) {
    console.log(`ai: ${(error as Error).message}`);
  }
}

async function showBoard(settings: NonNullable<FactoryConfig["board"]>): Promise<void> {
  try {
    const status = await openBoard(settings).status();
    console.log(
      `board: ${settings.url} collection=${settings.collection} entries=${status.total}`,
      status.channels,
    );
  } catch (error) {
    console.log(`board: unreachable at ${settings.url} (${(error as Error).message})`);
  }
}

/** Shows what the factory would work with. Runs without a token: public repos can be read anyway. */
export async function doctorCommand(config: FactoryConfig): Promise<number> {
  const forgejo = new HttpForgejo(config.forgejo.url, process.env[config.forgejo.tokenEnv] ?? "");
  const snapshot = await readResources();
  console.log("resources:", snapshot, assessCapacity(snapshot, config.resources));
  showProviders(config);
  const skills = await discoverSkillsFrom(config.skillsDirs);
  console.log(`skills (${skills.length}):`, skills.map((skill) => skill.name).join(", "));
  if (config.homelab) {
    const homelab = await loadHomelab(config.homelab.dir, config.homelab.portsFile);
    console.log(`homelab: ${homelab.ports.length} dev ports, ${homelab.services.length} quadlet services`);
  }
  console.log("council models:", config.council.models.join(", "));
  showAi(config);
  if (config.board) await showBoard(config.board);
  for (const name of config.repos) {
    const info = await forgejo.getRepo({ owner: config.forgejo.owner, name });
    console.log(`repo ${name}: branch=${info.defaultBranch} mirror=${info.mirror} ${info.htmlUrl}`);
  }
  return 0;
}
