import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills, parseSkillFrontmatter, rankSkills, skillsBlock, type Skill } from "../src/skills.ts";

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
