// Which agent CLI runs the implementer and the council, with which models:
// the `ai` block of factory.config.json.

import type { FactoryConfig } from "../config/types.ts";

export const AI_CLIS = ["opencode", "claude", "codex", "agy", "custom"] as const;
export type AiCli = (typeof AI_CLIS)[number];

export type AiRoleName = "implementer" | "reviewers";

export interface AiBackend {
  cli: AiCli;
  /** argv template for cli "custom"; {prompt} and {model} are substituted. */
  command?: string[];
  /** Extra argv appended after the built-in options. */
  extraArgs: string[];
  /** Child environment; $VAR / ${VAR} values come from the parent env. */
  env: Record<string, string>;
  /** Base URL of an OpenAI/Anthropic-compatible server (local models, proxies). */
  baseUrl?: string;
  /** Env var the base URL is put in; defaults per CLI. */
  baseUrlEnv?: string;
  /** Auto-approve the CLI's tool permissions (the implementer needs it). */
  autonomy: boolean;
  /** Overrides agent.timeoutMinutes for this role. */
  timeoutMinutes?: number;
}

export interface AiRole extends AiBackend {
  /** Model ids passed to the CLI - one for the implementer, one per reviewer. */
  models: string[];
}

export interface AiSettings {
  implementer: AiRole;
  reviewers: AiRole;
}

type Raw = Record<string, unknown>;

interface RawBackend {
  cli?: AiCli;
  command?: string[];
  extraArgs?: string[];
  env?: Record<string, string>;
  baseUrl?: string;
  baseUrlEnv?: string;
  autonomy?: boolean;
  timeoutMinutes?: number;
  model?: string;
  models?: string[];
}

function isObject(value: unknown): value is Raw {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function objectAt(value: unknown, where: string): Raw {
  if (value === undefined || value === null) return {};
  if (!isObject(value)) throw new Error(`${where} must be an object`);
  return value;
}

function readCli(value: unknown, where: string): AiCli | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !(AI_CLIS as readonly string[]).includes(value)) {
    throw new Error(`${where}.cli must be one of ${AI_CLIS.join(", ")}`);
  }
  return value as AiCli;
}

function readString(value: unknown, where: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.trim() === "") throw new Error(`${where} must be a non-empty string`);
  return value;
}

function readStrings(value: unknown, where: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string" || entry.trim() === "")) {
    throw new Error(`${where} must be an array of non-empty strings`);
  }
  return value as string[];
}

function readEnv(value: unknown, where: string): Record<string, string> | undefined {
  if (value === undefined) return undefined;
  const raw = objectAt(value, where);
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (typeof entry !== "string") throw new Error(`${where}.${key} must be a string`);
    out[key] = entry;
  }
  return out;
}

function readBoolean(value: unknown, where: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "boolean") throw new Error(`${where} must be true or false`);
  return value;
}

function readNumber(value: unknown, where: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${where} must be a positive number`);
  }
  return value;
}

function readBackend(value: unknown, where: string): RawBackend {
  const raw = objectAt(value, where);
  const backend: RawBackend = {
    cli: readCli(raw.cli, where),
    command: readStrings(raw.command, `${where}.command`),
    extraArgs: readStrings(raw.extraArgs, `${where}.extraArgs`),
    env: readEnv(raw.env, `${where}.env`),
    baseUrl: readString(raw.baseUrl, `${where}.baseUrl`),
    baseUrlEnv: readString(raw.baseUrlEnv, `${where}.baseUrlEnv`),
    autonomy: readBoolean(raw.autonomy, `${where}.autonomy`),
    timeoutMinutes: readNumber(raw.timeoutMinutes, `${where}.timeoutMinutes`),
    model: readString(raw.model, `${where}.model`),
    models: readStrings(raw.models, `${where}.models`),
  };
  return Object.fromEntries(Object.entries(backend).filter(([, entry]) => entry !== undefined)) as RawBackend;
}

function mergeBackend(shared: RawBackend, role: RawBackend, roleName: AiRoleName): AiBackend {
  const cli = role.cli ?? shared.cli ?? "opencode";
  const command = role.command ?? shared.command;
  if (cli === "custom" && (command === undefined || command.length === 0)) {
    throw new Error(`ai: cli "custom" needs a command, e.g. ["my-agent", "--print", "{prompt}"]`);
  }
  return {
    cli,
    command,
    extraArgs: [...(shared.extraArgs ?? []), ...(role.extraArgs ?? [])],
    env: { ...(shared.env ?? {}), ...(role.env ?? {}) },
    baseUrl: role.baseUrl ?? shared.baseUrl,
    baseUrlEnv: role.baseUrlEnv ?? shared.baseUrlEnv,
    autonomy: role.autonomy ?? shared.autonomy ?? (roleName === "implementer"),
    timeoutMinutes: role.timeoutMinutes ?? shared.timeoutMinutes,
  };
}

/**
 * Resolves the `ai` block against the existing agent/council models:
 * `ai.model` is the implementer model, `ai.models` the reviewer list, and the
 * role objects override any shared field.
 */
export function aiSettings(config: FactoryConfig): AiSettings {
  const raw = objectAt(config.ai, "ai");
  const shared = readBackend(raw, "ai");
  const implementerRaw = readBackend(raw.implementer, "ai.implementer");
  const reviewersRaw = readBackend(raw.reviewers, "ai.reviewers");

  const implementerModel = implementerRaw.model ?? shared.model ?? config.agent.model;
  const reviewerModels =
    reviewersRaw.models ??
    (reviewersRaw.model ? [reviewersRaw.model] : undefined) ??
    shared.models ??
    config.council.models;
  if (reviewerModels.length === 0) throw new Error("ai.reviewers needs at least one model");

  return {
    implementer: { ...mergeBackend(shared, implementerRaw, "implementer"), models: [implementerModel] },
    reviewers: { ...mergeBackend(shared, reviewersRaw, "reviewers"), models: reviewerModels },
  };
}
