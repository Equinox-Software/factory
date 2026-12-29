import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultConfig } from "../../../src/config/defaults.ts";
import { discoverSkills, discoverSkillsFrom, parseSkillFrontmatter, rankSkills, skillsBlock, type Skill } from "../../../src/skills/skills.ts";

function skillDir(skills: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "skills-"));
  for (const [id, content] of Object.entries(skills)) {
    mkdirSync(join(dir, id), { recursive: true });
    writeFileSync(join(dir, id, "SKILL.md"), content);
  }
  return dir;
}

const FRONT = (name: string, description: string) => `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

describe("skills", () => {
  test("frontmatter is parsed with quotes stripped", () => {
    const parsed = parseSkillFrontmatter(`---\nname: "my-skill"\ndescription: 'does things'\n---\nbody`);
    expect(parsed).toEqual({ name: "my-skill", description: "does things" });
  });

  test("missing frontmatter is null", () => {
    expect(parseSkillFrontmatter("# just markdown")).toBeNull();
  });

  test("skills are discovered from subfolders with a SKILL.md", async () => {
    const dir = skillDir({
      alpha: FRONT("alpha", "first"),
      beta: FRONT("beta", "second"),
      broken: "no frontmatter",
    });
    mkdirSync(join(dir, "empty"));

    const skills = await discoverSkills(dir);
    expect(skills.map((s) => s.name)).toEqual(["alpha", "beta"]);
    expect(skills[0].path).toBe(join(dir, "alpha", "SKILL.md"));
  });

  test("a missing skills dir is an empty list", async () => {
    expect(await discoverSkills("/definitely/not/there")).toEqual([]);
  });

  test("nested skill folders are found (Claude's synced bucket)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "skills-"));
    const nested = join(dir, "synced", "bucket-uuid", "pdf");
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(nested, "SKILL.md"), FRONT("pdf", "work with PDFs"));

    const skills = await discoverSkills(dir);
    expect(skills.map((s) => s.id)).toEqual(["pdf"]);
    expect(skills[0].path).toBe(join(nested, "SKILL.md"));
  });

  test("symlinked skill folders are followed once", async () => {
    const target = skillDir({ linked: FRONT("linked", "behind a symlink") });
    const root = mkdtempSync(join(tmpdir(), "skills-"));
    const { symlinkSync } = await import("node:fs");
    // A junction needs no special rights on Windows; elsewhere the type is ignored.
    symlinkSync(join(target, "linked"), join(root, "linked"), "junction");
    symlinkSync(join(root, "linked"), join(root, "loop"), "junction");

    const skills = await discoverSkills(root);
    expect(skills.map((s) => s.id)).toEqual(["linked"]);
  });

  test("the repo's vendored catalog is complete and machine-independent", async () => {
    const skills = await discoverSkillsFrom(defaultConfig().skillsDirs);
    const ids = skills.map((skill) => skill.id);
    expect(ids).toContain("pdf");
    expect(ids).toContain("deslop-ui");
    // Junk under Claude's .trash/.staging must never leak in.
    expect(ids).not.toContain("artifact-emulator");
    expect(skills.every((skill) => !skill.path.includes("/.replaced-"))).toBe(true);
  });

  test("several roots are merged, deduplicated by id, earlier roots win", async () => {
    const first = skillDir({ shared: FRONT("shared", "from opencode"), onlyFirst: FRONT("only-first", "a") });
    const second = skillDir({ shared: FRONT("shared", "from claude"), onlySecond: FRONT("only-second", "b") });

    const skills = await discoverSkillsFrom([first, second, "/definitely/not/there"]);
    expect(skills.map((s) => s.id)).toEqual(["onlyFirst", "onlySecond", "shared"]);
    expect(skills.find((s) => s.id === "shared")?.description).toBe("from opencode");
  });

  test("skills rank by word overlap with the task", () => {
    const skills: Skill[] = [
      { id: "ui", name: "polish-ui", description: "improve the layout and spacing of a screen", path: "" },
      { id: "links", name: "audit-links", description: "check navigation and broken links", path: "" },
      { id: "db", name: "db-guide", description: "database migrations", path: "" },
    ];
    const ranked = rankSkills(skills, "Fix the broken navigation links in the layout");
    expect(ranked.map((s) => s.id)).toEqual(["links", "ui"]);
  });

  test("the catalog lists every skill and points at the likely ones", () => {
    const skills: Skill[] = [
      { id: "a", name: "alpha", description: "does alpha", path: "/skills/a/SKILL.md" },
      { id: "b", name: "beta", description: "does beta", path: "/skills/b/SKILL.md" },
    ];
    const block = skillsBlock(skills, "please do beta");
    expect(block).toContain("- alpha: does alpha");
    expect(block).toContain("- beta: does beta");
    expect(block).toContain("Likely relevant here");
    expect(block).toContain("/skills/b/SKILL.md");
  });

  test("no skills is said explicitly", () => {
    expect(skillsBlock([], "x")).toContain("No skills");
  });
});
