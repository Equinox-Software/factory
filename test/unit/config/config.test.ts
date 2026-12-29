import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { defaultConfig } from "../../../src/config/defaults.ts";
import { forgejoToken, parseConfig, validateConfig } from "../../../src/config/load.ts";
import { originUrl, upstreamUrl } from "../../../src/git/remotes.ts";
import { configText } from "./minimal.ts";

describe("config", () => {
  test("defaults fill everything a minimal config leaves out", () => {
    const config = parseConfig(configText({ repos: ["storefront"] }));

    expect(config.repos).toEqual(["storefront"]);
    expect(config.forgejo.tokenEnv).toBe("FORGEJO_TOKEN");
    expect(config.council.threshold).toBe(9);
    expect(config.labels.ready).toBe("ai-factory");
    expect(config.agent.maxIterations).toBeGreaterThan(0);
  });

  test("nested values override only their own key", () => {
    const config = parseConfig(
      configText({
        repos: ["a"],
        forgejo: { url: "http://forge.local:3000" },
        council: { threshold: 8 },
      }),
    );

    expect(config.forgejo.url).toBe("http://forge.local:3000");
    expect(config.forgejo.owner).toBe("acme"); // kept
    expect(config.council.threshold).toBe(8);
    expect(config.council.aggregate).toBe("average"); // default kept
  });

  test("arrays replace the default instead of merging", () => {
    const config = parseConfig(
      configText({ repos: ["a", "b"], council: { models: ["x/one"] } }),
    );
    expect(config.council.models).toEqual(["x/one"]);
  });

  test("the default skill roots are vendored in the repo, not on the machine", () => {
    const repoRoot = join(import.meta.dir, "..", "..", "..");
    const dirs = defaultConfig().skillsDirs;
    expect(dirs.length).toBeGreaterThan(0);
    for (const dir of dirs) {
      expect(dir.startsWith("~")).toBe(false);
      expect(dir.startsWith(repoRoot)).toBe(true);
    }
  });

  test("invalid json is reported", () => {
    expect(() => parseConfig("{ nope")).toThrow(/not valid JSON/);
  });

  test("every problem is listed at once", () => {
    const config = parseConfig(configText({ repos: ["a"] }));
    config.repos = [];
    config.council.models = [];
    config.council.threshold = 42;

    const errors = validateConfig(config);
    expect(errors.length).toBe(3);
    expect(errors.join("\n")).toContain("repos");
    expect(errors.join("\n")).toContain("threshold");
  });

  test("the Forgejo server has to be named", () => {
    expect(() => parseConfig(JSON.stringify({ repos: ["a"] }))).toThrow(/forgejo\.url[^]*forgejo\.owner/);
  });

  test("parseConfig throws on invalid values", () => {
    expect(() => parseConfig(configText({ repos: ["a"], council: { aggregate: "median" } })))
      .toThrow(/invalid config/);
  });

  test("the board is optional but validated when present", () => {
    expect(parseConfig(configText({ repos: ["a"] })).board).toBeNull();

    const config = defaultConfig();
    config.board = { url: "nope", collection: "", agent: "", claimTtlMinutes: 0 };
    const errors = validateConfig(config).join("\n");

    expect(errors).toContain("board.url");
    expect(errors).toContain("board.collection");
    expect(errors).toContain("board.agent");
    expect(errors).toContain("board.claimTtlMinutes");
  });

  test("a board object replaces the null default", () => {
    const config = parseConfig(
      configText({
        repos: ["a"],
        board: { url: "http://q:6333", collection: "swarm", agent: "factory", claimTtlMinutes: 30 },
      }),
    );
    expect(config.board).toEqual({
      url: "http://q:6333",
      collection: "swarm",
      agent: "factory",
      claimTtlMinutes: 30,
    });
  });

  test("the token comes from the environment, never the config", () => {
    const config = parseConfig(configText({ repos: ["a"] }));
    expect(forgejoToken(config, { FORGEJO_TOKEN: "secret" })).toBe("secret");
    expect(() => forgejoToken(config, {})).toThrow(/FORGEJO_TOKEN is not set/);
  });

  test("a custom token env var is honoured", () => {
    const config = parseConfig(configText({ repos: ["a"], forgejo: { tokenEnv: "OTHER_TOKEN" } }));
    expect(forgejoToken(config, { OTHER_TOKEN: "t" })).toBe("t");
  });

  test("origin is Forgejo and upstream is GitHub", () => {
    const config = parseConfig(configText({ repos: ["storefront"] }));
    expect(originUrl(config, { owner: "acme", name: "storefront" })).toBe("https://git.example.com/acme/storefront.git");
    expect(upstreamUrl(config, "storefront")).toBe("https://github.com/PXNX/storefront.git");
  });

  test("a per-repo override wins for the upstream URL", () => {
    const config = parseConfig(
      configText({ repos: ["storefront"], github: { repos: { storefront: "Equinox-Software/storefront" } } }),
    );
    expect(upstreamUrl(config, "storefront")).toBe("https://github.com/Equinox-Software/storefront.git");
  });

  test("a separate git URL and a custom GitHub base are honoured", () => {
    const config = parseConfig(
      configText({
        repos: ["a"],
        forgejo: { gitUrl: "ssh://git@forge.test" },
        github: { url: "https://github.example" },
      }),
    );
    expect(originUrl(config, { owner: "o", name: "r" })).toBe("ssh://git@forge.test/o/r.git");
    expect(upstreamUrl(config, "a")).toBe("https://github.example/PXNX/a.git");
  });

  test("trailing slashes in the Forgejo URL do not double up", () => {
    const config = parseConfig(configText({ repos: ["a"], forgejo: { url: "https://forge.test/" } }));
    expect(originUrl(config, { owner: "o", name: "r" })).toBe("https://forge.test/o/r.git");
  });

  test("extra providers fill their optional fields", () => {
    const config = parseConfig(
      configText({ repos: ["a"], providers: { bitbucket: { url: "https://bitbucket.org", owner: "acme" } } }),
    );
    expect(config.providers.bitbucket).toEqual({
      kind: "generic",
      url: "https://bitbucket.org",
      owner: "acme",
      tokenEnv: "",
      user: "",
    });
  });

  test("providers are optional but validated", () => {
    expect(parseConfig(configText({ repos: ["a"] })).providers).toEqual({});
    const config = defaultConfig();
    config.providers = { bad: { kind: "nope" as never, url: "ftp://host", owner: "", tokenEnv: "", user: "" } };
    const errors = validateConfig(config).join("\n");
    expect(errors).toContain("providers.bad.kind");
    expect(errors).toContain("providers.bad.url");
  });
});
