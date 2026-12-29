#!/usr/bin/env bun
import { boardCli } from "../src/cli/board.ts";

boardCli(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error) => {
    console.error(`board: ${(error as Error).message}`);
    process.exit(2);
  });
