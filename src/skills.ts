import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { expandHome } from "./util.ts";

export interface Skill {
  id: string;
  name: string;
  description: string;
  path: string;
}

/** Reads the YAML frontmatter of a SKILL.md: name and description. */
export function parseSkillFrontmatter(markdown: string): { name?: string; description?: string } | null {
  const match = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return null;
  const fields: Record<string, string> = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
    if (!field) continue;
    let value = field[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields[field[1]] = value;
  }
  return fields;
}

/** Finds every `<dir>/<id>/SKILL.md`; broken symlinks are skipped. */
export async function discoverSkills(dir: string): Promise<Skill[]> {
  const root = expandHome(dir);
  let entries: string[];
  try {
    entries = await readdir(root);
  } catch {
    return [];
  }
  const skills: Skill[] = [];
  for (const id of entries.sort()) {
    const path = join(root, id, "SKILL.md");
    let text: string;
    try {
      text = await Bun.file(path).text();
    } catch {
      continue;
    }
    const front = parseSkillFrontmatter(text);
    if (!front?.name) continue;
    skills.push({ id, name: front.name, description: front.description ?? "", path });
  }
  return skills;
}

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "this", "that", "from", "into", "when", "use", "uses",
  "a", "an", "of", "on", "in", "to", "is", "it", "or", "as", "by", "be", "at", "we",
]);

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 2 && !STOP_WORDS.has(word)),
  );
}

/**
 * Ranks skills by how many words their description shares with the task text,
 * so the prompt can point the agent at the ones that likely apply.
 */
export function rankSkills(skills: Skill[], taskText: string): Skill[] {
  const taskWords = words(taskText);
  return skills
    .map((skill) => ({
      skill,
      overlap: [...words(`${skill.name} ${skill.description}`)].filter((w) => taskWords.has(w)).length,
    }))
    .filter((entry) => entry.overlap > 0)
    .sort((a, b) => b.overlap - a.overlap || a.skill.id.localeCompare(b.skill.id))
    .map((entry) => entry.skill);
}

/** The catalog block put into agent prompts. */
export function skillsBlock(skills: Skill[], taskText: string): string {
  if (skills.length === 0) return "No skills are installed on this machine.";
  const ranked = rankSkills(skills, taskText);
  const lines = [
    "Installed skills (load the matching SKILL.md with the read tool before the task):",
    ...skills.map((skill) => `- ${skill.name}: ${skill.description}`),
  ];
  if (ranked.length > 0) {
    lines.push(
      "",
      "Likely relevant here (read them first):",
      ...ranked.slice(0, 3).map((skill) => `- ${skill.path}`),
    );
  }
  return lines.join("\n");
}
