#!/usr/bin/env bun
/**
 * Software factory CLI.
 *
 *   bun run bin/factory.ts run    --config factory.config.json [--repo my-app] [--issue 12] [--dry-run]
 *   bun run bin/factory.ts seed   --config factory.config.json --file issues.json
 *   bun run bin/factory.ts clone  <url> [--name my-app] [--into ~/factory-work]
 *   bun run bin/factory.ts doctor --config factory.config.json
 */
import { factoryCli } from "../src/cli/factory.ts";

factoryCli(process.argv.slice(2))
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(`factory: ${(error as Error).message}`);
    process.exit(2);
  });
