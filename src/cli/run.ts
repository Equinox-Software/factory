import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { cliAgent, cliLlm } from "../agents/cli.ts";
import { aiSettings, type AiSettings } from "../agents/settings.ts";
import { openBoard } from "../board/connect.ts";
import { forgejoToken } from "../config/load.ts";
import type { FactoryConfig } from "../config/types.ts";
import { runOnce } from "../factory/run.ts";
import type { FactoryRuntime } from "../factory/runtime.ts";
import { HttpForgejo } from "../forgejo/http.ts";
import { CHANGELOG, checkChangelog } from "../git/changelog.ts";
import { prepareCheckout } from "../git/checkout.ts";
import { originUrl, upstreamUrl } from "../git/remotes.ts";
import { syncToUpstream } from "../git/sync.ts";
import { loadHomelab } from "../host/homelab.ts";
import { readResources } from "../host/resources.ts";
import { acquireLock } from "../shared/lock.ts";
import { expandHome } from "../shared/paths.ts";
import { ProcessRunner } from "../shared/process.ts";
import { discoverSkillsFrom } from "../skills/skills.ts";
import type { Flags } from "./flags.ts";
import { log } from "./log.ts";

const REVIEW_TIMEOUT_MINUTES = 15;

/** Connects the factory to the real Forgejo, git, agent CLIs and host. */
async function createRuntime(config: FactoryConfig, ai: AiSettings, workdir: string, token: string): Promise<FactoryRuntime> {
  const runner = new ProcessRunner();
  const githubToken = process.env[config.github.tokenEnv];
  return {
    config,
    forgejo: new HttpForgejo(config.forgejo.url, token),
    agent: cliAgent(
      ai.implementer,
      ai.implementer.models[0],
      runner,
      (ai.implementer.timeoutMinutes ?? config.agent.timeoutMinutes) * 60_000,
    ),
    council: ai.reviewers.models.map((model) =>
      cliLlm(ai.reviewers, model, runner, (ai.reviewers.timeoutMinutes ?? REVIEW_TIMEOUT_MINUTES) * 60_000),
    ),
    resources: readResources,
    runTests: async (repoName: string, cwd: string) => {
      const testCommand = config.agent.testCommands[repoName];
      if (!testCommand) return { exitCode: 0, stdout: "", stderr: "" };
      return runner.run("bash", ["-lc", testCommand], {
        cwd,
        timeoutMs: config.agent.timeoutMinutes * 60_000,
      });
    },
    prepareCheckout: (repo, branch, base) =>
      prepareCheckout(runner, {
        originUrl: originUrl(config, repo),
        upstreamUrl: upstreamUrl(config, repo.name),
        workdir,
        repoName: repo.name,
        branch,
        baseBranch: base,
        token,
        upstreamToken: githubToken,
      }),
    changelog: {
      exists: (cwd) => Bun.file(join(cwd, CHANGELOG)).exists(),
      check: (cwd, baseRef) => checkChangelog(runner, cwd, baseRef),
    },
    syncUpstream: (repo, cwd, baseBranch) =>
      syncToUpstream(runner, {
        dir: cwd,
        baseBranch,
        githubToken,
      }),
    skills: await discoverSkillsFrom(config.skillsDirs),
    homelab: config.homelab ? await loadHomelab(config.homelab.dir, config.homelab.portsFile) : null,
    board: config.board ? openBoard(config.board) : undefined,
    log,
    random: Math.random,
  };
}

/** Works on one issue and prints the result as JSON. */
export async function runCommand(config: FactoryConfig, flags: Flags): Promise<number> {
  const token = forgejoToken(config);
  const workdir = expandHome(config.workdir);
  await mkdir(workdir, { recursive: true });
  const release = await acquireLock(join(workdir, ".factory.lock"));
  try {
    const ai = aiSettings(config);
    log(
      `ai: implementer=${ai.implementer.cli} [${ai.implementer.models.join(", ")}] council=${ai.reviewers.cli} [${ai.reviewers.models.join(", ")}]`,
    );
    const runtime = await createRuntime(config, ai, workdir, token);
    log(`skills: ${runtime.skills.map((skill) => skill.name).join(", ") || "none"}`);

    const result = await runOnce(runtime, { dryRun: flags.dryRun, repo: flags.repo, issueNumber: flags.issue });
    console.log(JSON.stringify(result, null, 2));
    return result.status === "escalated" ? 1 : 0;
  } finally {
    await release();
  }
}
