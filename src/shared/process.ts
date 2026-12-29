export interface CommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface CommandOptions {
  cwd?: string;
  timeoutMs?: number;
  /** Extra environment on top of process.env (BYOK keys, local base URLs). */
  env?: Record<string, string>;
}

/** Runs an external command; tests substitute a fake. */
export interface CommandRunner {
  run(cmd: string, args: string[], opts?: CommandOptions): Promise<CommandResult>;
}

/** Spawns real processes with a hard timeout. */
export class ProcessRunner implements CommandRunner {
  async run(
    cmd: string,
    args: string[],
    opts: CommandOptions = {},
  ): Promise<CommandResult> {
    const proc = Bun.spawn([cmd, ...args], {
      cwd: opts.cwd,
      stdout: "pipe",
      stderr: "pipe",
      env: opts.env ? { ...process.env, ...opts.env } : process.env,
    });
    const timer = opts.timeoutMs
      ? setTimeout(() => proc.kill(), opts.timeoutMs)
      : null;
    try {
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ]);
      const exitCode = await proc.exited;
      return { exitCode, stdout, stderr };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
