/** Progress goes to stderr; stdout is for results. */
export function log(line: string): void {
  console.error(`[factory ${new Date().toISOString().slice(11, 19)}] ${line}`);
}
