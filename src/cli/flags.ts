export interface Flags {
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

export function parseFlags(args: string[]): Flags {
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
