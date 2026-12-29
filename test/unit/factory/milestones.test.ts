import { describe, expect, test } from "bun:test";
import { isMilestoneComplete } from "../../../src/factory/milestones.ts";

describe("isMilestoneComplete", () => {
  test("all issues closed", () => {
    expect(isMilestoneComplete([
      { number: 1, state: "closed" },
      { number: 2, state: "closed" },
    ])).toBe(true);
  });

  test("one open issue blocks it", () => {
    expect(isMilestoneComplete([
      { number: 1, state: "closed" },
      { number: 2, state: "open" },
    ])).toBe(false);
  });

  test("an empty milestone is not complete", () => {
    expect(isMilestoneComplete([])).toBe(false);
  });
});
