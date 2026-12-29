import { describe, expect, test } from "bun:test";
import { aggregate, councilPrompt, parseReview, runCouncil, type Review } from "../../../src/factory/council.ts";
import type { Issue } from "../../../src/forgejo/api.ts";
import { fakeLlm, reviewJson } from "../fakes.ts";

const issue: Issue = {
  number: 7,
  repo: { owner: "acme", name: "demo" },
  title: "Add a widget",
  body: "It should do the thing.",
  labels: [],
  url: "",
};

function review(score: number, model = "m"): Review {
  return { model, score, verdict: "v", requiredChanges: [] };
}

describe("parseReview", () => {
  test("plain JSON", () => {
    expect(parseReview('{"score": 8, "verdict": "ok", "required_changes": ["a"]}')).toEqual({
      score: 8,
      verdict: "ok",
      requiredChanges: ["a"],
    });
  });

  test("fenced JSON inside prose", () => {
    const parsed = parseReview(`Sure! Here you go:\n\`\`\`json\n{"score": 9, "verdict": "great"}\n\`\`\`\nThanks.`);
    expect(parsed?.score).toBe(9);
    expect(parsed?.requiredChanges).toEqual([]);
  });

  test("the first valid object wins over invalid ones", () => {
    const parsed = parseReview(`{"note": "no score here"} then {"score": 5, "verdict": "meh"}`);
    expect(parsed?.score).toBe(5);
  });

  test("scores outside 1-10 are rejected", () => {
    expect(parseReview('{"score": 11}')).toBeNull();
    expect(parseReview('{"score": 0}')).toBeNull();
    expect(parseReview('{"score": "high"}')).toBeNull();
  });

  test("broken JSON is rejected", () => {
    expect(parseReview('{"score": 7, "verdict": "unterminated')).toBeNull();
    expect(parseReview("no json at all")).toBeNull();
  });

  test("braces inside strings do not break balancing", () => {
    const parsed = parseReview('{"score": 6, "verdict": "use {curly} braces"}');
    expect(parsed?.verdict).toBe("use {curly} braces");
  });

  test("camelCase requiredChanges is accepted too", () => {
    expect(parseReview('{"score": 4, "requiredChanges": ["x"]}')?.requiredChanges).toEqual(["x"]);
  });
});

describe("aggregate", () => {
  test("averages the council", () => {
    const outcome = aggregate([review(9), review(10), review(8)], 9);
    expect(outcome.score).toBe(9);
    expect(outcome.approved).toBe(true);
  });

  test("rounds to one decimal", () => {
    expect(aggregate([review(8), review(9), review(9)], 9).score).toBe(8.7);
  });

  test("min mode is as strict as the harshest reviewer", () => {
    const outcome = aggregate([review(10), review(8), review(10)], 9, "min");
    expect(outcome.score).toBe(8);
    expect(outcome.approved).toBe(false);
  });

  test("below the threshold is not approved and yields feedback", () => {
    const outcome = aggregate(
      [{ model: "a", score: 6, verdict: "buggy", requiredChanges: ["fix null case"] }],
      9,
    );
    expect(outcome.approved).toBe(false);
    expect(outcome.feedback).toContain("a - 6/10");
    expect(outcome.feedback).toContain("fix null case");
  });

  test("an empty council is a zero", () => {
    expect(aggregate([], 9).score).toBe(0);
    expect(aggregate([], 9).approved).toBe(false);
  });
});

describe("the council", () => {
  test("the prompt contains the issue and the diff and asks for JSON", () => {
    const prompt = councilPrompt(issue, "+added line");
    expect(prompt).toContain("#7");
    expect(prompt).toContain("Add a widget");
    expect(prompt).toContain("+added line");
    expect(prompt).toContain('"score"');
    expect(prompt).toContain("9-10");
  });

  test("every model is asked and valid answers are kept", async () => {
    const models = [
      fakeLlm("a", reviewJson(9)),
      fakeLlm("b", reviewJson(7, "needs tests", ["add a test"])),
      fakeLlm("c", "no json here"),
    ];
    const reviews = await runCouncil(models, issue, "diff");
    expect(reviews.map((r) => r.model)).toEqual(["a", "b"]);
    expect(reviews[1].requiredChanges).toEqual(["add a test"]);
  });

  test("a failing model does not sink the council", async () => {
    const models = [
      fakeLlm("a", new Error("rate limited")),
      fakeLlm("b", reviewJson(9)),
    ];
    const reviews = await runCouncil(models, issue, "diff");
    expect(reviews.map((r) => r.model)).toEqual(["b"]);
  });
});
