import { homedir } from "node:os";
import { join } from "node:path";

/** The checkout of the factory itself, with its bin/ and skills/ folders. */
export const FACTORY_ROOT = join(import.meta.dir, "..", "..");

/** Expands a leading "~" to the home directory. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return homedir() + path.slice(1);
  return path;
}
