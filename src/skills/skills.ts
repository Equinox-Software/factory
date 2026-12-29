import { lstat, readdir, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import { expandHome } from "../shared/paths.ts";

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

/**
 * Finds every `SKILL.md` under a directory (bounded depth, symlinks followed
 * once), so flat skill folders and nested ones - like Claude's synced bucket -
 * both work. A skill's id is its folder name; a missing dir yields nothing.
 */
export async function discoverSkills(dir: string, options: { maxDepth?: number } = {}): Promise<Skill[]> {
  const root = expandHome(dir);
  const maxDepth = options.maxDepth ?? 5;
  const skills: Skill[] = [];
  const seenIds = new Set<string>();
  const seenDirs = new Set<string>();

  const visit = async (path: string, depth: number): Promise<void> => {
    let real: string;
    try {
      real = await realpath(path);
    } catch {
      return;
    }
    if (seenDirs.has(real)) return; // symlink loop or repeated entry
    seenDirs.add(real);

    const skillFile = join(path, "SKILL.md");
    try {
      const text = await Bun.file(skillFile).text();
      const front = parseSkillFrontmatter(text);
      const id = basename(path);
      if (front?.name && !seenIds.has(id)) {
        seenIds.add(id);
        skills.push({ id, name: front.name, description: front.description ?? "", path: skillFile });
      }
    } catch {
      // not a skill root - keep walking
    }

    if (depth >= maxDepth) return;
    let entries: string[];
    try {
      entries = await readdir(path);
    } catch {
      return;
    }
    for (const entry of entries.sort()) {
      if (entry.startsWith(".") || entry === "node_modules") continue;
      const child = join(path, entry);
      const stat = await lstat(child).catch(() => null);
      if (stat && (stat.isDirectory() || stat.isSymbolicLink())) await visit(child, depth + 1);
    }
  };

  await visit(root, 0);
  return skills;
}

/** The union over several roots, deduplicated by skill id (earlier roots win). */
export async function discoverSkillsFrom(dirs: string[]): Promise<Skill[]> {
  const byId = new Map<string, Skill>();
  for (const dir of dirs) {
    for (const skill of await discoverSkills(dir)) {
      if (!byId.has(skill.id)) byId.set(skill.id, skill);
    }
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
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
