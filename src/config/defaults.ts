import { join } from "node:path";
import { FACTORY_ROOT } from "../shared/paths.ts";
import type { FactoryConfig } from "./types.ts";

export function defaultConfig(): FactoryConfig {
  return {
    forgejo: {
      url: "https://git.example.com",
      tokenEnv: "FORGEJO_TOKEN",
      owner: "acme",
    },
    repos: [],
    github: {
      owner: "PXNX",
      tokenEnv: "GITHUB_TOKEN",
      repos: {},
    },
    labels: {
      ready: "ai-factory",
      working: "ai-factory/working",
      needsHuman: "ai-factory/needs-human",
      done: "ai-factory/done",
    },
    workdir: "~/factory-work",
    providers: {},
    // Vendored in the repo (skills/), so every machine and run sees the same
    // skill set; .opencode/skills holds this project's own OpenCode skills.
    skillsDirs: [join(FACTORY_ROOT, "skills"), join(FACTORY_ROOT, ".opencode/skills")],
    homelab: {
      dir: "~/homelab-quadlets",
      portsFile: "scripts/dev-ports.tsv",
    },
    board: null,
    agent: {
      model: "opencode/subq-savant-1.4-free",
      maxIterations: 3,
      timeoutMinutes: 45,
      testCommands: {},
    },
    council: {
      models: [
        "console-openrouter/anthropic/claude-sonnet-latest",
        "console-openrouter/openai/gpt-latest",
        "console-openrouter/google/gemini-pro-latest",
      ],
      threshold: 9,
      aggregate: "average",
    },
    resources: {
      minAvailableMb: 1536,
      minDiskFreeMb: 2048,
    },
  };
}
