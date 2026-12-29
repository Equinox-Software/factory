// Git providers: which host a repository URL belongs to, how its token is
// sent to git, and where a provider's clone URLs live. Pure helpers - the
// network/process work happens in clone.ts, checkout.ts and sync.ts.

import type { FactoryConfig, GitProvider } from "../config/types.ts";

export interface ProviderEntry {
  name: string;
  provider: GitProvider;
}

/** The host part of a provider URL, lowercased, with a non-default port. */
export function providerHost(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * Every provider the config knows, by name: the forgejo and github roles
 * first, then the extra `providers` entries (which can override them).
 */
export function configuredProviders(config: FactoryConfig): ProviderEntry[] {
  const entries = new Map<string, GitProvider>();
  entries.set("forgejo", {
    kind: "forgejo",
    url: config.forgejo.url,
    owner: config.forgejo.owner,
    tokenEnv: config.forgejo.tokenEnv,
    user: "",
  });
  entries.set("github", {
    kind: "github",
    url: "https://github.com",
    owner: config.github.owner,
    tokenEnv: config.github.tokenEnv,
    user: "",
  });
  for (const [name, provider] of Object.entries(config.providers)) entries.set(name, provider);
  return [...entries.entries()].map(([name, provider]) => ({ name, provider }));
}

export interface RepoUrl {
  /** Host with a non-default port, lowercased, e.g. "github.com". */
  host: string;
  /** Everything between host and repo name (may be nested, e.g. a/b). */
  owner: string;
  name: string;
  /**
   * Clone URL without credentials: http(s) keeps its scheme, ssh becomes
   * https (the form that takes a provider token).
   */
  cloneUrl: string;
  /** The input, normalized (no trailing slash). */
  url: string;
}

/**
 * Understands https(s), ssh://, git:// and scp-like
 * (git@host:owner/repo.git) repository URLs.
 */
export function parseRepoUrl(input: string): RepoUrl | null {
  const trimmed = input.trim().replace(/\/+$/, "");
  if (!trimmed) return null;

  let host = "";
  let path = "";
  let scheme = "https";
  if (trimmed.includes("://")) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      return null;
    }
    if (!["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return null;
    host = url.host.toLowerCase();
    path = url.pathname;
    // A local http forge stays http; ssh clones move to https for tokens.
    if (url.protocol === "http:") scheme = "http";
  } else {
    // scp-like: [user@]host:path
    const match = /^(?:[^@/]+@)?([^:/]+):(.+)$/.exec(trimmed);
    if (!match) return null;
    host = match[1].toLowerCase();
    path = match[2];
  }

  const parts = path.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const name = (parts[parts.length - 1] ?? "").replace(/\.git$/i, "");
  const owner = parts.slice(0, -1).join("/");
  if (!host || !owner || !name) return null;
  return { host, owner, name, cloneUrl: `${scheme}://${host}/${owner}/${name}.git`, url: trimmed };
}

/** The provider whose host matches the repository URL, if any. */
export function providerForUrl(config: FactoryConfig, url: string): ProviderEntry | null {
  const repo = parseRepoUrl(url);
  if (!repo) return null;
  let match: ProviderEntry | null = null;
  for (const entry of configuredProviders(config)) {
    if (providerHost(entry.provider.url) === repo.host) match = entry;
  }
  return match;
}

/** The clone URL of a repo under a provider's base URL and owner. */
export function providerCloneUrl(provider: GitProvider, repoName: string): string {
  const base = provider.url.replace(/\/+$/, "");
  return provider.owner ? `${base}/${provider.owner}/${repoName}.git` : `${base}/${repoName}.git`;
}

/** The token for a provider from the environment (never stored in config). */
export function providerToken(provider: GitProvider, env: Record<string, string | undefined> = process.env): string {
  return provider.tokenEnv ? (env[provider.tokenEnv] ?? "") : "";
}

function basic(user: string, token: string): string {
  return `Authorization: basic ${Buffer.from(`${user}:${token}`).toString("base64")}`;
}

/**
 * `git -c` arguments that authenticate a clone/push without writing the token
 * into .git/config. Each host family expects a different header:
 * Forgejo/Gitea a token header, GitHub an x-access-token basic header,
 * GitLab oauth2, Bitbucket x-token-auth (or the configured user).
 */
export function gitAuthArgs(provider: Pick<GitProvider, "kind"> & Partial<GitProvider>, token = ""): string[] {
  if (!token) return [];
  let header: string;
  switch (provider.kind) {
    case "forgejo":
    case "gitea":
      header = `Authorization: token ${token}`;
      break;
    case "github":
      header = basic("x-access-token", token);
      break;
    case "gitlab":
      header = basic("oauth2", token);
      break;
    case "bitbucket":
      header = basic(provider.user || "x-token-auth", token);
      break;
    default:
      header = basic(provider.user || "x-access-token", token);
  }
  return ["-c", `http.extraHeader=${header}`];
}
