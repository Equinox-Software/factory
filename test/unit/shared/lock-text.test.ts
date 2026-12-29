import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireLock } from "../../../src/shared/lock.ts";
import { clip, slugify } from "../../../src/shared/text.ts";

describe("lock", () => {
  test("one holder at a time, released by the returned function", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "lock-")), "factory.lock");

    const release = await acquireLock(path);
    await expect(acquireLock(path)).rejects.toThrow(/another factory run is active/);

    await release();
    const releaseAgain = await acquireLock(path);
    await releaseAgain();
  });

  test("a stale lock from a dead pid is taken over", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lock-"));
    const path = join(dir, "factory.lock");
    await Bun.write(path, "999999");

    const release = await acquireLock(path);
    await release();
  });
});

describe("util", () => {
  test("slugs are lowercase, ascii and bounded", () => {
    expect(slugify("Fix the Ümlaut BUG!!")).toBe("fix-the-uemlaut-bug");
    expect(slugify("äöüß")).toBe("aeoeuess");
    expect(slugify("")).toBe("issue");
    expect(slugify("x".repeat(100)).length).toBe(40);
    expect(slugify("many   spaces   here")).toBe("many-spaces-here");
  });

  test("clip keeps head and tail", () => {
    const text = "a".repeat(100) + "b".repeat(100);
    const clipped = clip(text, 50);
    expect(clipped.length).toBeLessThan(text.length);
    expect(clipped).toContain("chars cut");
    expect(clipped.startsWith("a")).toBe(true);
    expect(clipped.endsWith("b")).toBe(true);
    expect(clip("short", 50)).toBe("short");
  });
});
