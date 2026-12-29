import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { homelabBlock, loadHomelab, parsePortsTsv } from "../../../src/host/homelab.ts";

describe("homelab", () => {
  test("the port registry is parsed, comments and junk skipped", () => {
    const tsv = [
      "# project\tport\tnote",
      "storefront\t3010",
      "chronicle-sv\t3040\tapp",
      "station-sv           3021",
      "",
      "broken\tnot-a-port",
      "\tempty\t",
    ].join("\n");

    expect(parsePortsTsv(tsv)).toEqual([
      { project: "storefront", port: 3010 },
      { project: "chronicle-sv", port: 3040 },
      { project: "station-sv", port: 3021 },
    ]);
  });

  test("ports and quadlet services are read from the repo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "homelab-"));
    mkdirSync(join(dir, "scripts"));
    mkdirSync(join(dir, "quadlets"));
    writeFileSync(join(dir, "scripts", "dev-ports.tsv"), "storefront\t3010\n");
    writeFileSync(join(dir, "quadlets", "forgejo.container"), "");
    writeFileSync(join(dir, "quadlets", "immich-server.container"), "");
    writeFileSync(join(dir, "quadlets", "homelab.network"), "");

    const context = await loadHomelab(dir, "scripts/dev-ports.tsv");
    expect(context.ports).toEqual([{ project: "storefront", port: 3010 }]);
    expect(context.services).toEqual(["forgejo", "immich-server"]);
  });

  test("a missing repo just yields empty context", async () => {
    expect(await loadHomelab("/definitely/not/there", "x.tsv")).toEqual({ ports: [], services: [] });
  });

  test("the rules block mentions the limits, ports and services", () => {
    const block = homelabBlock({
      ports: [{ project: "storefront", port: 3010 }],
      services: ["forgejo"],
    });

    expect(block).toContain("ONE heavy job");
    expect(block).toContain("free -h");
    expect(block).toContain("storefront=3010");
    expect(block).toContain("forgejo");
    expect(block).toContain("devserve");
  });

  test("without context the general rules remain", () => {
    const block = homelabBlock(null);
    expect(block).toContain("ONE heavy job");
    expect(block).not.toContain("Registered dev ports");
  });
});
