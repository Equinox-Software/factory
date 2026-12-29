import { readFile, unlink, writeFile } from "node:fs/promises";

/**
 * A one-line PID lock so two factory runs never work at the same time - this
 * host is memory-limited and every run may start builds and dev servers.
 */
export async function acquireLock(path: string): Promise<() => Promise<void>> {
  try {
    const existing = await readFile(path, "utf8").catch(() => "");
    const pid = Number(existing.trim());
    if (pid && processExists(pid)) {
      throw new Error(`another factory run is active (pid ${pid}, lock ${path})`);
    }
    if (pid) await unlink(path).catch(() => {});
    await writeFile(path, String(process.pid), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`another factory run is active (lock ${path})`);
    }
    throw error;
  }
  return async () => {
    await unlink(path).catch(() => {});
  };
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
