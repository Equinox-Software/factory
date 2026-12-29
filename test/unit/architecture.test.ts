import { describe, expect, test } from "bun:test";
import { join, posix } from "node:path";
import { Glob } from "bun";

const ROOT = join(import.meta.dir, "..", "..");

/** Which folders of src/ a folder may import from, besides itself. */
const MAY_IMPORT: Record<string, string[]> = {
  shared: [],
  config: ["shared"],
  forgejo: ["shared"],
  host: ["shared"],
  skills: ["shared"],
  git: ["shared", "config"],
  agents: ["shared", "config"],
  board: ["shared", "config"],
  mcp: ["shared", "board"],
  factory: ["shared", "config", "forgejo", "host", "skills", "git", "agents", "board"],
  cli: ["shared", "config", "forgejo", "host", "skills", "git", "agents", "board", "factory"],
};

const files = [...new Glob("{src,bin,mcp}/**/*.ts").scanSync(ROOT)].map((file) => file.replaceAll("\\", "/"));
const imports = new Map<string, string[]>();
for (const file of files) {
  const text = await Bun.file(join(ROOT, file)).text();
  imports.set(
    file,
    [...text.matchAll(/(?:from|import)\s*\(?"(\.[^"]+)"/g)].map((match) => posix.join(posix.dirname(file), match[1])),
  );
}
const folderOf = (file: string): string => file.split("/")[1];

describe("architecture", () => {
  test("every folder of src has its rule and no file lies next to them", () => {
    const folders = new Set(files.filter((file) => file.startsWith("src/")).map(folderOf));
    expect([...folders].sort()).toEqual(Object.keys(MAY_IMPORT).sort());
  });

  test("folders only import from the ones below them", () => {
    const wrong = files
      .filter((file) => file.startsWith("src/"))
      .flatMap((file) =>
        imports
          .get(file)!
          .filter((target) => folderOf(target) !== folderOf(file) && !MAY_IMPORT[folderOf(file)].includes(folderOf(target)))
          .map((target) => `${file} -> ${target}`),
      );
    expect(wrong).toEqual([]);
  });

  test("nothing in src imports an entry point", () => {
    expect(files.filter((file) => imports.get(file)!.some((target) => !target.startsWith("src/")))).toEqual([]);
  });

  test("no file imports itself in a circle", () => {
    const done = new Set<string>();
    const visit = (file: string, path: string[]): string[] => {
      if (path.includes(file)) return [...path.slice(path.indexOf(file)), file];
      if (done.has(file)) return [];
      for (const target of imports.get(file) ?? []) {
        const circle = visit(target, [...path, file]);
        if (circle.length > 0) return circle;
      }
      done.add(file);
      return [];
    };
    expect(files.flatMap((file) => visit(file, []))).toEqual([]);
  });
});
