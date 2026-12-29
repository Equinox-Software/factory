import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Bun runs a compiled program from a virtual folder, which holds none of the other files. */
const isCompiled = /~BUN|\$bunfs/.test(import.meta.dir);

/** The checkout of the factory itself, with its bin/ and skills/ folders. The compiled program lies in its dist/. */
export const FACTORY_ROOT = isCompiled ? join(dirname(process.execPath), "..") : join(import.meta.dir, "..", "..");

/** Expands a leading "~" to the home directory. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return homedir() + path.slice(1);
  return path;
}
