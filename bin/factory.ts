#!/usr/bin/env bun
/**
 * Software factory CLI.
 *
 *   bun run bin/factory.ts run    --config factory.config.json [--repo my-app] [--issue 12] [--dry-run]
 *   bun run bin/factory.ts seed   --config factory.config.json --file issues.json
 *   bun run bin/factory.ts doctor --config factory.config.json
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { forgejoToken, loadConfigFile, originUrl, upstreamUrl } from "../src/config.ts";
import { Board, QdrantStore } from "../src/board.ts";
import { HttpForgejo } from "../src/forgejo.ts";
import { opencodeAgent, opencodeLlm, ProcessRunner } from "../src/llm.ts";
import { discoverSkillsFrom } from "../src/skills.ts";
import { loadHomelab } from "../src/homelab.ts";
import { prepareCheckout, syncToUpstream } from "../src/checkout.ts";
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
}

function parseFlags(args: string[]): Flags {
  const flags: Flags = { config: "factory.config.json", dryRun: false };
  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case "--config": flags.config = args[++i]; break;
      case "--repo": flags.repo = args[++i]; break;
      case "--issue": flags.issue = Number(args[++i]); break;
      case "--file": flags.file = args[++i]; break;
      case "--dry-run": flags.dryRun = true; break;
      default: throw new Error(`unknown flag ${args[i]}`);
    }
  }
  return flags;
}

function log(line: string): void {
  console.error(`[factory ${new Date().toISOString().slice(11, 19)}] ${line}`);
}

async function main(): Promise<number> {
  const flags = parseFlags(rest);
  const config = await loadConfigFile(flags.config);
  // doctor also works anonymously (public repos read fine without a token)
  const token = command === "doctor"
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
            agent: opencodeAgent(config.agent.model, runner, config.agent.timeoutMinutes * 60_000),
            council: config.council.models.map((model) => opencodeLlm(model, runner)),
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

    case "doctor": {
      const snapshot = await readResources();
      console.log("resources:", snapshot, assessCapacity(snapshot, config.resources));
      const skills = await discoverSkillsFrom(config.skillsDirs);
      console.log(`skills (${skills.length}):`, skills.map((skill) => skill.name).join(", "));
      if (config.homelab) {
        const homelab = await loadHomelab(config.homelab.dir, config.homelab.portsFile);
        console.log(`homelab: ${homelab.ports.length} dev ports, ${homelab.services.length} quadlet services`);
      }
      console.log("council models:", config.council.models.join(", "));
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
      console.error("usage: factory.ts run|seed|doctor --config factory.config.json [...]");
      return 2;
  }
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`factory: ${(error as Error).message}`);
    process.exit(2);
  });
