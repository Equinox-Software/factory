import type { FactoryConfig } from "../config/types.ts";

/**
 * The GitHub URL of a repo: origin is always Forgejo, upstream always GitHub.
 * A per-repo override wins over the default owner.
 */
export function upstreamUrl(config: FactoryConfig, repoName: string): string {
  const path = config.github.repos[repoName] ?? `${config.github.owner}/${repoName}`;
  return `${(config.github.url ?? "https://github.com").replace(/\/+$/, "")}/${path}.git`;
}

/** The Forgejo clone URL of a repo (the origin remote). */
export function originUrl(config: FactoryConfig, repo: { owner: string; name: string }): string {
  const base = (config.forgejo.gitUrl ?? config.forgejo.url).replace(/\/+$/, "");
  return `${base}/${repo.owner}/${repo.name}.git`;
}
