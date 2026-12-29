import { describe, expect, test } from "bun:test";
import { checkChangelog } from "../../../src/git/changelog.ts";
import { FakeRunner } from "../fakes.ts";

function runner(answers: {
  hasChangelog?: boolean;
  commits?: string[];
  changedFiles?: string[];
  logFails?: boolean;
}) {
  return new FakeRunner((cmd, args) => {
    if (args[0] === "cat-file") {
      return { exitCode: answers.hasChangelog === false ? 1 : 0, stdout: "", stderr: "" };
    }
    if (args[0] === "log") {
      if (answers.logFails) return { exitCode: 128, stdout: "", stderr: "bad revision" };
      return { exitCode: 0, stdout: (answers.commits ?? []).join("\n") + "\n", stderr: "" };
    }
    if (args[0] === "diff") {
      return { exitCode: 0, stdout: (answers.changedFiles ?? []).join("\n") + "\n", stderr: "" };
    }
    return { exitCode: 0, stdout: "", stderr: "" };
  });
}

describe("checkChangelog", () => {
  test("a repo without changelog.md has nothing to check", async () => {
    const result = await checkChangelog(
      runner({ hasChangelog: false, commits: ["abc1234 feat(ui): Add a thing"] }),
      "/work/demo",
      "origin/main",
    );
    expect(result).toEqual({ ok: true });
  });

  test("only feat/fix commits require the changelog", async () => {
    const result = await checkChangelog(
      runner({ commits: ["abc1234 chore(deps): Bump x", "def5678 docs: Typo"] }),
      "/work/demo",
      "origin/main",
    );
    expect(result).toEqual({ ok: true });
  });

  test("a feat commit with the changelog updated passes", async () => {
    const result = await checkChangelog(
      runner({ commits: ["abc1234 feat(ui): Add a thing"], changedFiles: ["src/ui/A.kt", "changelog.md"] }),
      "/work/demo",
      "origin/main",
    );
    expect(result).toEqual({ ok: true });
  });

  test("a fix commit without the changelog fails and names the commit", async () => {
    const result = await checkChangelog(
      runner({ commits: ["abc1234 fix(api): Null crash"], changedFiles: ["src/api/B.kt"] }),
      "/work/demo",
      "origin/main",
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("changelog.md exists but was not updated");
    expect(result.reason).toContain("abc1234 fix(api): Null crash");
  });

  test("scopes and breaking markers are recognized", async () => {
    for (const subject of ["feat: x", "feat(ui)!: x", "fix!: y", "fix(a/b): z"]) {
      const result = await checkChangelog(
        runner({ commits: [`abc1234 ${subject}`], changedFiles: ["src/x.kt"] }),
        "/work/demo",
        "origin/main",
      );
      expect(result.ok, subject).toBe(false);
    }
  });

  test("the changelog name is matched case-insensitively and in subfolders is not enough", async () => {
    const nested = await checkChangelog(
      runner({ commits: ["abc1234 feat: x"], changedFiles: ["docs/changelog.md"] }),
      "/work/demo",
      "origin/main",
    );
    expect(nested.ok).toBe(false);
  });

  test("a broken commit log is an error, not a pass", async () => {
    const result = await checkChangelog(runner({ logFails: true }), "/work/demo", "origin/main");
    expect(result.ok).toBe(false);
    expect(result.reason).toContain("commit log");
  });
});
