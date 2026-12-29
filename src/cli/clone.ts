import type { FactoryConfig } from "../config/types.ts";
import { cloneProject } from "../git/clone.ts";
import { configuredProviders, gitAuthArgs, parseRepoUrl, providerForUrl, providerHost, providerToken, type ProviderEntry, type RepoUrl } from "../git/providers.ts";
import { expandHome } from "../shared/paths.ts";
import { ProcessRunner } from "../shared/process.ts";
import type { Flags } from "./flags.ts";
import { log } from "./log.ts";

/** The provider asked for, or else the one the URL belongs to. */
function providerFor(config: FactoryConfig, url: string, repo: RepoUrl | null, wanted: string | undefined): ProviderEntry | null {
  if (!wanted) return providerForUrl(config, url);
  const providers = configuredProviders(config);
  const entry = providers.find(({ name }) => name === wanted);
  if (!entry) throw new Error(`no provider named ${wanted} - configured: ${providers.map(({ name }) => name).join(", ")}`);
  if (repo && providerHost(entry.provider.url) !== repo.host) {
    // Never send a provider's token to a different host.
    throw new Error(`provider ${entry.name} is for ${providerHost(entry.provider.url)}, but ${url} is on ${repo.host}`);
  }
  return entry;
}

/** Clones a repository into the workspace and prints its folder. */
export async function cloneCommand(config: FactoryConfig, flags: Flags): Promise<number> {
  const url = flags.positionals[0];
  if (!url) throw new Error("clone needs a repository URL: factory clone <url> [--name my-app] [--into ~/factory-work]");
  const repo = parseRepoUrl(url);
  const fallbackName = url.replace(/\/+$/, "").split(/[/:]/).pop()?.replace(/\.git$/i, "");
  const name = flags.name ?? repo?.name ?? fallbackName;
  if (!name) throw new Error(`cannot work out a project name from ${url} - pass --name`);

  const entry = providerFor(config, url, repo, flags.provider);
  const providerAuthToken = entry ? providerToken(entry.provider) : "";
  const auth = entry ? gitAuthArgs(entry.provider, providerAuthToken) : [];
  const workdir = expandHome(flags.into ?? config.workdir);
  const result = await cloneProject(new ProcessRunner(), {
    // With a provider token, clone over https with its auth; otherwise
    // keep the URL as given (ssh keeps working with the user's keys).
    url: entry && repo && auth.length > 0 ? repo.cloneUrl : url,
    workdir,
    name,
    auth,
  });
  const via = entry ? ` via ${entry.name}${providerAuthToken ? "" : " (no token)"}` : " (anonymous)";
  log(`${result.reused ? "updated" : "cloned"} ${url} in ${result.dir}${via}`);
  console.log(result.dir);
  return 0;
}
