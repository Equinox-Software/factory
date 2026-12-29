import type { Issue } from "../forgejo/api.ts";
import type { Llm } from "../agents/cli.ts";

/** One council member's verdict on a PR. */
export interface Review {
  model: string;
  score: number;
  verdict: string;
  requiredChanges: string[];
}

export interface CouncilOutcome {
  score: number;
  approved: boolean;
  reviews: Review[];
  feedback: string;
}

interface ParsedReview {
  score: number;
  verdict: string;
  requiredChanges: string[];
}

/**
 * Pulls the review JSON out of an LLM answer. Models wrap it in prose or
 * fences, so the first balanced {...} block that parses wins.
 */
export function parseReview(text: string): ParsedReview | null {
  const candidates: string[] = [];
  const fenced = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1]);
  candidates.push(...fenced, text);

  for (const candidate of candidates) {
    let start = candidate.indexOf("{");
    while (start !== -1) {
      const block = balancedObject(candidate, start);
      if (block) {
        try {
          const parsed = JSON.parse(block) as Record<string, unknown>;
          const score = Number(parsed.score);
          if (Number.isFinite(score) && score >= 1 && score <= 10 && "score" in parsed) {
            const changes = parsed.required_changes ?? parsed.requiredChanges ?? [];
            return {
              score,
              verdict: String(parsed.verdict ?? parsed.summary ?? ""),
              requiredChanges: Array.isArray(changes) ? changes.map(String) : [String(changes)],
            };
          }
        } catch {
          // not JSON - keep looking
        }
      }
      start = candidate.indexOf("{", start + 1);
    }
  }
  return null;
}

function balancedObject(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** Combines the reviews into one score and the feedback the agent gets. */
export function aggregate(
  reviews: Review[],
  threshold: number,
  mode: "average" | "min" = "average",
): CouncilOutcome {
  const scores = reviews.map((review) => review.score);
  const score = scores.length === 0
    ? 0
    : mode === "min"
      ? Math.min(...scores)
      : Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10;

  const feedbackLines = reviews.flatMap((review) => [
    `### ${review.model} - ${review.score}/10`,
    review.verdict,
    ...review.requiredChanges.map((change) => `- ${change}`),
  ]);

  return {
    score,
    approved: score >= threshold,
    reviews,
    feedback: feedbackLines.join("\n").trim(),
  };
}

export function councilPrompt(issue: Issue, diff: string): string {
  return `You are a strict senior code reviewer on an AI software factory council.
Review the pull request below for correctness, tests, regressions, security and style.

Score it from 1 to 10:
- 9-10: correct, tested, minimal, no regressions - merge-ready.
- 7-8: mostly right, but something must change first.
- 3-6: real problems (bugs, missing tests, broken edge cases).
- 1-2: wrong or harmful.

Only give 9+ if you would merge it yourself without changes.

Issue #${issue.number} (${issue.repo.owner}/${issue.repo.name}): ${issue.title}

${issue.body}

Pull request diff:

\`\`\`diff
${diff}
\`\`\`

Answer with exactly one JSON object and nothing else:
{"score": <1-10>, "verdict": "<one paragraph>", "required_changes": ["<change>", "..."]}`;
}

/** Asks every council model and keeps the valid reviews. */
export async function runCouncil(
  models: Llm[],
  issue: Issue,
  diff: string,
): Promise<Review[]> {
  const prompt = councilPrompt(issue, diff);
  const settled = await Promise.allSettled(models.map((model) => model.ask(prompt)));
  const reviews: Review[] = [];
  settled.forEach((result, index) => {
    if (result.status !== "fulfilled") return;
    const parsed = parseReview(result.value);
    if (!parsed) return;
    reviews.push({
      model: models[index].model,
      score: parsed.score,
      verdict: parsed.verdict,
      requiredChanges: parsed.requiredChanges,
    });
  });
  return reviews;
}

/** The reviews as a comment on the pull request. */
export function scoreComment(outcome: CouncilOutcome, threshold: number): string {
  const rows = outcome.reviews.map((review) => `| ${review.model} | ${review.score}/10 | ${review.verdict.replace(/\|/g, "/")} |`);
  return [
    `## Council score: ${outcome.score}/10 (threshold ${threshold}) - ${outcome.approved ? "approved" : "changes required"}`,
    "",
    "| Model | Score | Verdict |",
    "|---|---|---|",
    ...rows,
    "",
    outcome.approved
      ? "Merging."
      : ["### Required changes", ...outcome.reviews.flatMap((review) => review.requiredChanges.map((change) => `- ${change}`))].join("\n"),
  ].join("\n");
}
