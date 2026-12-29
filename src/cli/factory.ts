import { defaultConfig } from "../config/defaults.ts";
import { loadConfigFile } from "../config/load.ts";
import type { FactoryConfig } from "../config/types.ts";
import { expandHome } from "../shared/paths.ts";
import { cloneCommand } from "./clone.ts";
import { doctorCommand } from "./doctor.ts";
import { parseFlags, type Flags } from "./flags.ts";
import { runCommand } from "./run.ts";
import { seedCommand } from "./seed.ts";

const COMMANDS: Record<string, (config: FactoryConfig, flags: Flags) => Promise<number>> = {
  run: runCommand,
  seed: seedCommand,
  clone: cloneCommand,
  doctor: doctorCommand,
};

/** Runs one command and returns the exit code. */
export async function factoryCli([command = "", ...args]: string[]): Promise<number> {
  const run = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  if (!run) {
    console.error(`usage: factory.ts ${Object.keys(COMMANDS).join("|")} --config factory.config.json [...]`);
    return 2;
  }
  const flags = parseFlags(args);
  // Cloning works without a config file, with the default providers and workspace.
  const needsConfig = command !== "clone" || (await Bun.file(expandHome(flags.config)).exists());
  return run(needsConfig ? await loadConfigFile(flags.config) : defaultConfig(), flags);
}
