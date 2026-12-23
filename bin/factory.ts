#!/usr/bin/env bun
/**
 * Software factory CLI.
 *
 *   bun run bin/factory.ts run    --config factory.config.json [--repo my-app] [--issue 12] [--dry-run]
 *   bun run bin/factory.ts seed   --config factory.config.json --file issues.json
 *   bun run bin/factory.ts clone  <url> [--name my-app] [--into ~/factory-work]
 *   bun run bin/factory.ts doctor --config factory.config.json
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { defaultConfig, forgejoToken, loadConfigFile, originUrl, upstreamUrl } from "../src/config.ts";
import { configuredProviders, gitAuthArgs, parseRepoUrl, providerForUrl, providerHost, providerToken } from "../src/providers.ts";
import { Board, QdrantStore } from "../src/board.ts";
import { HttpForgejo } from "../src/forgejo.ts";
import { cliAgent, cliLlm, ProcessRunner } from "../src/llm.ts";
import { aiSettings, describeAi } from "../src/ai-backends.ts";
import { discoverSkillsFrom } from "../src/skills.ts";
import { loadHomelab } from "../src/homelab.ts";
import { cloneProject, prepareCheckout, syncToUpstream } from "../src/checkout.ts";
import { checkChangelog, CHANGELOG } from "../src/changelog.ts";
import { acquireLock } from "../src/lock.ts";
import { readResources, assessCapacity } from "../src/resources.ts";
import { runOnce, seedIssues, type RunOptions } from "../src/factory.ts";
import type { SeedDraft } from "../src/prompts.ts";
import { expandHome } from "../src/util.ts";

const [command, ...rest] = process.argv.slice(2);

interface Flags {
  config: string;
  repo?: string;
  issue?: number;
  dryRun: boolean;
  file?: string;
  name?: string;
  into?: string;
  provider?: string;
  /** Non-flag arguments, e.g. the clone URL. */
  positionals: string[];
}

function parseFlags(args: string[]): Flags {
  const flags: Flags = { config: "factory.config.json", dryRun: false, positionals: [] };
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--config": flags.config = args[++i]; break;
      case "--repo": flags.repo = args[++i]; break;
      case "--issue": flags.issue = Number(args[++i]); break;
      case "--file": flags.file = args[++i]; break;
      case "--name": flags.name = args[++i]; break;
      case "--into": flags.into = args[++i]; break;
      case "--provider": flags.provider = args[++i]; break;
      case "--dry-run": flags.dryRun = true; break;
      default:
        if (args[i].startsWith("--")) throw new Error(`unknown flag ${args[i]}`);
        flags.positionals.push(args[i]);
    }
  }
  return flags;
}

function log(line: string): void {
  console.error(`[factory ${new Date().toISOString().slice(11, 19)}] ${line}`);
}

async function main(): Promise<number> {
  const flags = parseFlags(rest);
  // clone can run without a config file: providers and the workspace are
  // optional then, and defaults apply.
  const hasConfig = await Bun.file(expandHome(flags.config)).exists();
  const config = command === "clone" && !hasConfig ? defaultConfig() : await loadConfigFile(flags.config);
  // doctor also works anonymously (public repos read fine without a token),
  // and clone uses the token of whichever provider it clones from.
  const token = command === "doctor" || command === "clone"
    ? (process.env[config.forgejo.tokenEnv] ?? "")
    : forgejoToken(config);
  const forgejo = new HttpForgejo(config.forgejo.url, token);
  const runner = new ProcessRunner();

  switch (command) {
    case "run": {
      const workdir = expandHome(config.workdir);
      await mkdir(workdir, { recursive: true });
      const release = await acquireLock(join(workdir, ".factory.lock"));
      try {
        const ai = aiSettings(config);
        log(
          `ai: implementer=${ai.implementer.cli} [${ai.implementer.models.join(", ")}] council=${ai.reviewers.cli} [${ai.reviewers.models.join(", ")}]`,
        );
        const skills = await discoverSkillsFrom(config.skillsDirs);
        const homelab = config.homelab
          ? await loadHomelab(config.homelab.dir, config.homelab.portsFile)
          : null;
        log(`skills: ${skills.map((skill) => skill.name).join(", ") || "none"}`);

        const options: RunOptions = {
          dryRun: flags.dryRun,
          repo: flags.repo,
          issueNumber: flags.issue,
        };
        const result = await runOnce(
          {
            config,
            forgejo,
            agent: cliAgent(
              ai.implementer,
              ai.implementer.models[0],
              runner,
              (ai.implementer.timeoutMinutes ?? config.agent.timeoutMinutes) * 60_000,
            ),
            council: ai.reviewers.models.map((model) =>
              cliLlm(ai.reviewers, model, runner, (ai.reviewers.timeoutMinutes ?? 15) * 60_000),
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
                upstreamToken: process.env[config.github.tokenEnv],
              }),
            changelog: {
              exists: (cwd) => Bun.file(join(cwd, CHANGELOG)).exists(),
              check: (cwd, baseRef) => checkChangelog(runner, cwd, baseRef),
            },
            syncUpstream: (repo, cwd, baseBranch) =>
              syncToUpstream(runner, {
                dir: cwd,
                baseBranch,
                githubToken: process.env[config.github.tokenEnv],
              }),
            skills,
            homelab,
            board: config.board
              ? new Board({
                  store: new QdrantStore({ url: config.board.url, collection: config.board.collection }),
                  agent: config.board.agent,
                  claimTtlMs: config.board.claimTtlMinutes * 60_000,
                })
              : undefined,
            log,
            random: Math.random,
          },
          options,
        );
        console.log(JSON.stringify(result, null, 2));
        return result.status === "escalated" ? 1 : 0;
      } finally {
        await release();
      }
    }

    case "seed": {
      if (!flags.file) throw new Error("seed needs --file issues.json");
      const drafts = (await Bun.file(expandHome(flags.file)).json()) as SeedDraft[];
      const created = await seedIssues(forgejo, config.forgejo.owner, drafts, config.labels.ready);
      for (const issue of created) log(`created #${issue.number} ${issue.title} (${issue.url})`);
      return 0;
    }

    case "clone": {
      const url = flags.positionals[0];
      if (!url) throw new Error("clone needs a repository URL: factory clone <url> [--name my-app] [--into ~/factory-work]");
      const repo = parseRepoUrl(url);
      const fallbackName = url.replace(/\/+$/, "").split(/[/:]/).pop()?.replace(/\.git$/i, "");
      const name = flags.name ?? repo?.name ?? fallbackName;
      if (!name) throw new Error(`cannot work out a project name from ${url} - pass --name`);

      let entry = providerForUrl(config, url);
      if (flags.provider) {
        entry = configuredProviders(config).find((candidate) => candidate.name === flags.provider) ?? null;
        if (!entry) {
          throw new Error(`no provider named ${flags.provider} - configured: ${configuredProviders(config).map((candidate) => candidate.name).join(", ")}`);
        }
      }
      if (entry && repo && providerHost(entry.provider.url) !== repo.host) {
        // Never send a provider's token to a different host.
        throw new Error(`provider ${entry.name} is for ${providerHost(entry.provider.url)}, but ${url} is on ${repo.host}`);
      }
      const providerAuthToken = entry ? providerToken(entry.provider) : "";
      const auth = entry ? gitAuthArgs(entry.provider, providerAuthToken) : [];
      const workdir = expandHome(flags.into ?? config.workdir);
      const result = await cloneProject(runner, {
        // With a provider token, clone over https with its auth; otherwise
        // keep the URL as given (ssh keeps working with the user's keys).
        url: entry && repo && auth.length > 0 ? repo.cloneUrl : url,
        workdir,
        name,
        auth,
      });
      const via = entry ? ` via ${entry.name}${providerAuthToken ? "" : " (no token)"}` : " (anonymous)";
      log(`${result.reused ? "updated" : "cloned"} ${url} in ${result.dir}${via}`);
      console.log(result.dir);
      return 0;
    }

    case "doctor": {
      const snapshot = await readResources();
      console.log("resources:", snapshot, assessCapacity(snapshot, config.resources));
      console.log("providers:");
      for (const { name, provider } of configuredProviders(config)) {
        const providerAuthToken = providerToken(provider);
        const state = provider.tokenEnv ? (providerAuthToken ? " (set)" : " (missing)") : "";
        console.log(
          `  ${name.padEnd(12)} ${provider.kind.padEnd(9)} ${provider.url} owner=${provider.owner || "-"} token=${provider.tokenEnv || "-"}${state}`,
        );
      }
      const skills = await discoverSkillsFrom(config.skillsDirs);
      console.log(`skills (${skills.length}):`, skills.map((skill) => skill.name).join(", "));
      if (config.homelab) {
        const homelab = await loadHomelab(config.homelab.dir, config.homelab.portsFile);
        console.log(`homelab: ${homelab.ports.length} dev ports, ${homelab.services.length} quadlet services`);
      }
      console.log("council models:", config.council.models.join(", "));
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
      if (config.board) {
        try {
          const board = new Board({
            store: new QdrantStore({ url: config.board.url, collection: config.board.collection }),
            agent: config.board.agent,
          });
          const status = await board.status();
          console.log(
            `board: ${config.board.url} collection=${config.board.collection} entries=${status.total}`,
            status.channels,
          );
        } catch (error) {
          console.log(`board: unreachable at ${config.board.url} (${(error as Error).message})`);
        }
      }
      for (const name of config.repos) {
        const info = await forgejo.getRepo({ owner: config.forgejo.owner, name });
        console.log(`repo ${name}: branch=${info.defaultBranch} mirror=${info.mirror} ${info.htmlUrl}`);
      }
      return 0;
    }

    default:
      console.error("usage: factory.ts run|seed|clone|doctor --config factory.config.json [...]");
      return 2;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`factory: ${(error as Error).message}`);
    process.exit(2);
  });
