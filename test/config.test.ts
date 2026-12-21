import { describe, expect, test } from "bun:test";
import { defaultConfig, forgejoToken, parseConfig, validateConfig } from "../src/config.ts";

describe("config", () => {
  test("defaults fill everything a minimal config leaves out", () => {
    const config = parseConfig(JSON.stringify({ repos: ["storefront"] }));

    expect(config.repos).toEqual(["storefront"]);
    expect(config.forgejo.tokenEnv).toBe("FORGEJO_TOKEN");
    expect(config.council.threshold).toBe(9);
    expect(config.labels.ready).toBe("ai-factory");
    expect(config.agent.maxIterations).toBeGreaterThan(0);
  });

  test("nested values override only their own key", () => {
    const config = parseConfig(
      JSON.stringify({
        repos: ["a"],
        forgejo: { url: "http://forge.local:3000" },
        council: { threshold: 8 },
      }),
    );

    expect(config.forgejo.url).toBe("http://forge.local:3000");
    expect(config.forgejo.owner).toBe("acme"); // default kept
    expect(config.council.threshold).toBe(8);
    expect(config.council.aggregate).toBe("average"); // default kept
  });

  test("arrays replace the default instead of merging", () => {
    const config = parseConfig(
      JSON.stringify({ repos: ["a", "b"], council: { models: ["x/one"] } }),
    );
    expect(config.council.models).toEqual(["x/one"]);
  });

  test("invalid json is reported", () => {
    expect(() => parseConfig("{ nope")).toThrow(/not valid JSON/);
  });

  test("every problem is listed at once", () => {
    const config = defaultConfig();
    config.repos = [];
    config.council.models = [];
    config.council.threshold = 42;

    const errors = validateConfig(config);
    expect(errors.length).toBe(3);
    expect(errors.join("\n")).toContain("repos");
    expect(errors.join("\n")).toContain("threshold");
  });

  test("parseConfig throws on invalid values", () => {
    expect(() => parseConfig(JSON.stringify({ repos: ["a"], council: { aggregate: "median" } })))
      .toThrow(/invalid config/);
  });

  test("the token comes from the environment, never the config", () => {
    const config = parseConfig(JSON.stringify({ repos: ["a"] }));
    expect(forgejoToken(config, { FORGEJO_TOKEN: "secret" })).toBe("secret");
    expect(() => forgejoToken(config, {})).toThrow(/FORGEJO_TOKEN is not set/);
  });

  test("a custom token env var is honoured", () => {
    const config = parseConfig(JSON.stringify({ repos: ["a"], forgejo: { tokenEnv: "OTHER_TOKEN" } }));
    expect(forgejoToken(config, { OTHER_TOKEN: "t" })).toBe("t");
  });
});
