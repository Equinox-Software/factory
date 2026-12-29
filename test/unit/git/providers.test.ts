import { describe, expect, test } from "bun:test";
import { parseConfig } from "../../../src/config/load.ts";
import type { GitProvider } from "../../../src/config/types.ts";
import { configuredProviders, gitAuthArgs, parseRepoUrl, providerCloneUrl, providerForUrl, providerHost, providerToken } from "../../../src/git/providers.ts";
import { configText } from "../config/minimal.ts";

const config = () => parseConfig(configText({ repos: ["demo"] }));

const provider = (kind: GitProvider["kind"], extra: Partial<GitProvider> = {}): GitProvider => ({
  kind,
  url: "https://host.test",
  owner: "acme",
  tokenEnv: "",
  user: "",
  ...extra,
});

describe("parseRepoUrl", () => {
  test("https URLs, with or without .git and a trailing slash", () => {
    const expected = {
      host: "github.com",
      owner: "PXNX",
      name: "storefront",
      cloneUrl: "https://github.com/PXNX/storefront.git",
      url: "https://github.com/PXNX/storefront.git",
    };
    expect(parseRepoUrl("https://github.com/PXNX/storefront.git")).toEqual(expected);
    expect(parseRepoUrl("https://github.com/PXNX/storefront/")).toEqual({ ...expected, url: "https://github.com/PXNX/storefront" });
  });

  test("scp-like and ssh:// URLs", () => {
    expect(parseRepoUrl("git@github.com:PXNX/storefront.git")).toMatchObject({
      host: "github.com",
      owner: "PXNX",
      name: "storefront",
      cloneUrl: "https://github.com/PXNX/storefront.git",
    });
    expect(parseRepoUrl("ssh://git@forge.local:2222/team/app.git")).toMatchObject({ host: "forge.local:2222", owner: "team", name: "app" });
  });

  test("a local http forge keeps its scheme for cloning", () => {
    expect(parseRepoUrl("http://127.0.0.1:8080/e2e/demo.git")?.cloneUrl).toBe("http://127.0.0.1:8080/e2e/demo.git");
  });

  test("nested owners and credentials", () => {
    expect(parseRepoUrl("https://user:pass@gitlab.com/group/sub/app")).toMatchObject({ host: "gitlab.com", owner: "group/sub", name: "app" });
  });

  test("junk is rejected", () => {
    for (const value of ["", "nope", "https://github.com", "https://github.com/only-owner", "ftp://host/owner/repo"]) {
      expect(parseRepoUrl(value)).toBeNull();
    }
  });
});

describe("providers", () => {
  test("the forgejo and github roles are always configured", () => {
    const entries = configuredProviders(config());
    expect(entries.map((entry) => entry.name)).toEqual(["forgejo", "github"]);
    expect(entries[0].provider).toMatchObject({ kind: "forgejo", owner: "acme", tokenEnv: "FORGEJO_TOKEN" });
    expect(entries[1].provider).toMatchObject({ kind: "github", url: "https://github.com", owner: "PXNX" });
  });

  test("extra providers are added, and can override a role", () => {
    const withProviders = parseConfig(
      configText({
        repos: ["a"],
        providers: {
          bitbucket: { kind: "bitbucket", url: "https://bitbucket.org", owner: "acme" },
          github: { url: "https://github.example.com", owner: "mirror" },
        },
      }),
    );
    const entries = configuredProviders(withProviders);
    expect(entries.map((entry) => entry.name)).toContain("bitbucket");
    expect(entries.find((entry) => entry.name === "github")?.provider.url).toBe("https://github.example.com");
  });

  test("a repository URL finds its provider by host", () => {
    const base = config();
    expect(providerForUrl(base, "https://github.com/PXNX/x.git")?.name).toBe("github");
    expect(providerForUrl(base, "https://git.example.com/acme/x.git")?.name).toBe("forgejo");
    expect(providerForUrl(base, "git@github.com:PXNX/x.git")?.name).toBe("github");
    expect(providerForUrl(base, "https://gitlab.com/g/x")).toBeNull();
    expect(providerForUrl(base, "nonsense")).toBeNull();
  });

  test("clone URLs use the provider base and owner", () => {
    expect(providerCloneUrl(provider("github", { url: "https://github.com/" }), "storefront")).toBe("https://github.com/acme/storefront.git");
    expect(providerCloneUrl(provider("github", { owner: "" }), "storefront")).toBe("https://host.test/storefront.git");
  });

  test("tokens come from the environment, never the provider", () => {
    expect(providerToken(provider("github", { tokenEnv: "GH_TOKEN" }), { GH_TOKEN: "t" })).toBe("t");
    expect(providerToken(provider("github", { tokenEnv: "GH_TOKEN" }), {})).toBe("");
    expect(providerToken(provider("github"), { GH_TOKEN: "t" })).toBe("");
  });

  test("each host family gets its auth header, and no token means none", () => {
    expect(gitAuthArgs(provider("forgejo"), "")).toEqual([]);
    expect(gitAuthArgs(provider("forgejo"), "t")).toEqual(["-c", "http.extraHeader=Authorization: token t"]);
    const header = (kind: GitProvider["kind"], user = ""): string => gitAuthArgs(provider(kind, { user }), "t")[1];
    const encoded = (value: string): string => Buffer.from(value).toString("base64");

    expect(header("github")).toBe(`http.extraHeader=Authorization: basic ${encoded("x-access-token:t")}`);
    expect(header("gitlab")).toBe(`http.extraHeader=Authorization: basic ${encoded("oauth2:t")}`);
    expect(header("bitbucket")).toBe(`http.extraHeader=Authorization: basic ${encoded("x-token-auth:t")}`);
    expect(header("bitbucket", "me")).toBe(`http.extraHeader=Authorization: basic ${encoded("me:t")}`);
    expect(header("generic", "bot")).toBe(`http.extraHeader=Authorization: basic ${encoded("bot:t")}`);
  });

  test("providerHost tolerates junk", () => {
    expect(providerHost("https://GitHub.com/x")).toBe("github.com");
    expect(providerHost("nope")).toBe("");
  });
});
