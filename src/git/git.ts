import { join } from "node:path";
import type { CommandRunner } from "../shared/process.ts";

export async function checkoutExists(dir: string): Promise<boolean> {
  try {
    return await Bun.file(join(dir, ".git", "HEAD")).exists();
  } catch {
    return false;
  }
}

/** Runs git and throws, without the credentials, when it fails. */
export async function git(runner: CommandRunner, cwd: string, args: string[]): Promise<void> {
  const result = await runner.run("git", args, { cwd, timeoutMs: 5 * 60_000 });
  if (result.exitCode !== 0) {
    // Leave the auth header (and its -c) out of the message.
    const printable = args.filter((arg, index) => arg !== "-c" && args[index - 1] !== "-c");
    throw new Error(
      `git ${printable.join(" ")} failed in ${cwd}: ${result.stderr.slice(0, 500)}`,
    );
  }
}
