import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { expandHome } from "../shared/paths.ts";

export interface HomelabContext {
  /** Registered dev-server ports: project -> port. */
  ports: Array<{ project: string; port: number }>;
  /** Quadlet-managed services (container names without the suffix). */
  services: string[];
}

/** Parses the dev-ports registry (whitespace-separated: project, port, optional note). */
export function parsePortsTsv(tsv: string): Array<{ project: string; port: number }> {
  return tsv
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split(/\s+/))
    .flatMap((cells) => {
      const port = Number(cells[1]);
      return cells[0] && Number.isInteger(port) && port > 0 ? [{ project: cells[0], port }] : [];
    });
}

/**
 * Reads the homelab-quadlets repo: the port registry and the quadlet service
 * list. Missing files are fine - the factory just knows less.
 */
export async function loadHomelab(dir: string, portsFile: string): Promise<HomelabContext> {
  const root = expandHome(dir);

  let ports: Array<{ project: string; port: number }> = [];
  try {
    ports = parsePortsTsv(await Bun.file(join(root, portsFile)).text());
  } catch {
    // no registry on this host
  }

  let services: string[] = [];
  try {
    services = (await readdir(join(root, "quadlets")))
      .filter((file) => file.endsWith(".container"))
      .map((file) => file.replace(/\.container$/, ""))
      .sort();
  } catch {
    // no quadlets directory
  }

  return { ports, services };
}

/**
 * Environment rules for agent prompts: this machine is shared with always-on
 * services and has a memory limit, so builds must be serialized and bounded,
 * and dev servers must use their registered port.
 */
export function homelabBlock(context: HomelabContext | null): string {
  const lines = [
    "Host rules (shared homelab machine, memory-limited):",
    "- Run only ONE heavy job (test suite, Gradle build) at a time; never start parallel builds.",
    "- Bound every build/test run with a timeout and stop servers you started.",
    "- Check free memory (free -h) before a big build; if less than ~2 GB is available, wait instead of starting.",
    "- Use `devserve start <project>` for a dev server if it exists; never bind another project's port.",
  ];
  if (context && context.ports.length > 0) {
    lines.push(
      "- Registered dev ports: " +
        context.ports.map((entry) => `${entry.project}=${entry.port}`).join(", "),
    );
  }
  if (context && context.services.length > 0) {
    lines.push(
      "- Quadlet services on this host (do not disturb them): " + context.services.join(", "),
    );
  }
  return lines.join("\n");
}
