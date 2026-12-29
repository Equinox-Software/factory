import { describe, expect, test } from "bun:test";
import { backendEnv, cliInvocation, defaultBaseUrlEnv, describeAi, expandEnv } from "../../../src/agents/invocation.ts";
import { aiSettings, type AiBackend } from "../../../src/agents/settings.ts";
import { defaultConfig } from "../../../src/config/defaults.ts";
import { parseConfig } from "../../../src/config/load.ts";
import type { FactoryConfig } from "../../../src/config/types.ts";
import { configText } from "../config/minimal.ts";

function withAi(ai: unknown): FactoryConfig {
  return { ...defaultConfig(), ai } as FactoryConfig;
}

function makeBackend(partial: Partial<AiBackend> = {}): AiBackend {
  return { cli: "opencode", extraArgs: [], env: {}, autonomy: false, ...partial };
}

describe("aiSettings", () => {
  test("defaults to opencode with the existing agent and council models", () => {
    const config = defaultConfig();
    const settings = aiSettings(config);
    expect(settings.implementer).toMatchObject({
      cli: "opencode",
      autonomy: true,
      models: [config.agent.model],
      extraArgs: [],
      env: {},
    });
    expect(settings.reviewers).toMatchObject({
      cli: "opencode",
      autonomy: false,
      models: config.council.models,
    });
  });

  test("reads the ai block from JSON, including role overrides", () => {
    const config = parseConfig(
      configText({
        repos: ["demo"],
        ai: {
          cli: "claude",
          env: { ANTHROPIC_API_KEY: "$MY_KEY" },
          extraArgs: ["--shared"],
          implementer: { model: "claude-sonnet", autonomy: false, extraArgs: ["--impl"] },
          reviewers: { cli: "codex", models: ["gpt-a", "gpt-b"], env: { OPENAI_BASE_URL: "http://localhost:8080/v1" } },
        },
      }),
    );
    const settings = aiSettings(config);
    expect(settings.implementer.cli).toBe("claude");
    expect(settings.implementer.models).toEqual(["claude-sonnet"]);
    expect(settings.implementer.autonomy).toBe(false);
    expect(settings.implementer.extraArgs).toEqual(["--shared", "--impl"]);
    expect(settings.implementer.env).toEqual({ ANTHROPIC_API_KEY: "$MY_KEY" });

    expect(settings.reviewers.cli).toBe("codex");
    expect(settings.reviewers.models).toEqual(["gpt-a", "gpt-b"]);
    expect(settings.reviewers.env).toEqual({
      ANTHROPIC_API_KEY: "$MY_KEY",
      OPENAI_BASE_URL: "http://localhost:8080/v1",
    });
    expect(settings.reviewers.extraArgs).toEqual(["--shared"]);
  });

  test("agy is accepted as an AI CLI", () => {
    const settings = aiSettings(withAi({ cli: "agy", model: "gemini-4-neon" }));
    expect(settings.implementer.cli).toBe("agy");
    expect(settings.reviewers.cli).toBe("agy");
    expect(settings.implementer.models).toEqual(["gemini-4-neon"]);
  });

  test("a shared model is the implementer, shared models are the reviewers", () => {
    const settings = aiSettings(withAi({ model: "impl", models: ["rev"] }));
    expect(settings.implementer.models).toEqual(["impl"]);
    expect(settings.reviewers.models).toEqual(["rev"]);
  });

  test("one reviewer model can be given with model", () => {
    const settings = aiSettings(withAi({ reviewers: { model: "only" } }));
    expect(settings.reviewers.models).toEqual(["only"]);
  });

  test("rejects bad values with the location", () => {
    expect(() => aiSettings(withAi({ cli: "nope" }))).toThrow(/ai\.cli must be one of/);
    expect(() => aiSettings(withAi({ cli: "custom" }))).toThrow(/cli "custom" needs a command/);
    expect(() => aiSettings(withAi({ env: { KEY: 3 } }))).toThrow(/ai\.env\.KEY must be a string/);
    expect(() => aiSettings(withAi({ extraArgs: "--x" }))).toThrow(/ai\.extraArgs must be an array/);
    expect(() => aiSettings(withAi({ reviewers: { models: [] } }))).toThrow(/at least one model/);
    expect(() => aiSettings(withAi({ timeoutMinutes: 0 }))).toThrow(/positive number/);
    expect(() => aiSettings(withAi({ implementer: [] }))).toThrow(/ai\.implementer must be an object/);
  });
});

describe("backend environment", () => {
  test("expands $VAR and ${VAR}, keeps literals and $$", () => {
    const backend = makeBackend({
      env: {
        ANTHROPIC_API_KEY: "$MY_KEY",
        OPENAI_BASE_URL: "http://${HOST}:11434/v1",
        LITERAL: "plain",
        DOLLAR: "$$HOME",
      },
    });
    expect(backendEnv(backend, { MY_KEY: "sk-1", HOST: "localhost" })).toEqual({
      ANTHROPIC_API_KEY: "sk-1",
      OPENAI_BASE_URL: "http://localhost:11434/v1",
      LITERAL: "plain",
      DOLLAR: "$HOME",
    });
  });

  test("a missing referenced variable fails with the key", () => {
    expect(() => backendEnv(makeBackend({ env: { KEY: "$NOT_SET_ANYWHERE" } }), {})).toThrow(
      /ai\.env\.KEY references \$NOT_SET_ANYWHERE, which is not set/,
    );
    expect(expandEnv("$A and ${B}", { A: "1", B: "2" })).toBe("1 and 2");
  });

  test("baseUrl fills the CLI's variable, and explicit env wins", () => {
    expect(backendEnv(makeBackend({ cli: "claude", baseUrl: "http://localhost:4000" }), {})).toEqual({
      ANTHROPIC_BASE_URL: "http://localhost:4000",
    });
    expect(backendEnv(makeBackend({ cli: "codex", baseUrl: "http://localhost:11434/v1" }), {})).toEqual({
      OPENAI_BASE_URL: "http://localhost:11434/v1",
    });
    expect(defaultBaseUrlEnv("claude")).toBe("ANTHROPIC_BASE_URL");
    expect(defaultBaseUrlEnv("agy")).toBe("AGY_LLM_GATEWAY_URL");
    expect(backendEnv(makeBackend({ cli: "agy", baseUrl: "https://gateway.example" }), {})).toEqual({
      AGY_LLM_GATEWAY_URL: "https://gateway.example",
    });
    expect(
      backendEnv(
        makeBackend({ baseUrl: "http://a", baseUrlEnv: "MY_URL", env: { MY_URL: "http://b" } }),
        {},
      ),
    ).toEqual({ MY_URL: "http://b" });
  });
});

describe("cliInvocation", () => {
  test("opencode", () => {
    expect(cliInvocation(makeBackend({ autonomy: true }), "m", "do it", "implementer")).toEqual({
      cmd: "opencode",
      args: ["run", "--model", "m", "--auto", "do it"],
    });
    expect(cliInvocation(makeBackend(), "m", "review", "reviewers")).toEqual({
      cmd: "opencode",
      args: ["run", "--model", "m", "review"],
    });
  });

  test("agy", () => {
    expect(cliInvocation(makeBackend({ cli: "agy", autonomy: true }), "gemini-4-neon", "do it", "implementer")).toEqual({
      cmd: "agy",
      args: [
        "--model",
        "gemini-4-neon",
        "--output-format",
        "text",
        "--dangerously-skip-permissions",
        "--print",
        "do it",
      ],
    });
    expect(cliInvocation(makeBackend({ cli: "agy" }), "gemini-4-neon", "review", "reviewers")).toEqual({
      cmd: "agy",
      args: ["--model", "gemini-4-neon", "--output-format", "text", "--print", "review"],
    });
    expect(
      cliInvocation(makeBackend({ cli: "agy", extraArgs: ["--effort", "high"] }), "m", "x", "reviewers").args,
    ).toEqual(["--model", "m", "--output-format", "text", "--effort", "high", "--print", "x"]);
  });

  test("claude", () => {
    expect(cliInvocation(makeBackend({ cli: "claude", autonomy: true }), "m", "do it", "implementer")).toEqual({
      cmd: "claude",
      args: [
        "-p",
        "--model",
        "m",
        "--output-format",
        "text",
        "--dangerously-skip-permissions",
        "do it",
      ],
    });
    expect(cliInvocation(makeBackend({ cli: "claude" }), "m", "review", "reviewers").args).not.toContain(
      "--dangerously-skip-permissions",
    );
  });

  test("codex", () => {
    expect(cliInvocation(makeBackend({ cli: "codex", autonomy: true, extraArgs: ["--json"] }), "m", "do it", "implementer")).toEqual({
      cmd: "codex",
      args: ["exec", "--model", "m", "--full-auto", "--json", "do it"],
    });
  });

  test("custom templates substitute the prompt and model", () => {
    const custom = makeBackend({ cli: "custom", command: ["my-agent", "--model", "{model}", "-p", "{prompt}"] });
    expect(cliInvocation(custom, "m", "hello", "implementer")).toEqual({
      cmd: "my-agent",
      args: ["--model", "m", "-p", "hello"],
    });
    // No placeholder: the prompt is appended.
    const appended = makeBackend({ cli: "custom", command: ["my-agent", "--batch"] });
    expect(cliInvocation(appended, "m", "hello", "reviewers")).toEqual({
      cmd: "my-agent",
      args: ["--batch", "hello"],
    });
  });
});

describe("describeAi", () => {
  test("summarizes each role", () => {
    const settings = aiSettings(withAi({ cli: "claude", baseUrl: "http://localhost:4000", env: { ANTHROPIC_API_KEY: "literal" } }));
    const lines = describeAi(settings);
    expect(lines[0]).toContain("implementer");
    expect(lines[0]).toContain("cli=claude (autonomous)");
    expect(lines[1]).toContain("cli=claude");
    expect(lines[0]).toContain("ANTHROPIC_BASE_URL, ANTHROPIC_API_KEY");
  });
});
