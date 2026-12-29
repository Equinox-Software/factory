import { describe, expect, test } from "bun:test";
import { Board, stableId } from "../../../src/board/board.ts";
import { QdrantStore, qdrantFilter } from "../../../src/board/qdrant.ts";
import { MemoryBoardStore } from "../fakes.ts";

function setup(agent = "alice") {
  const store = new MemoryBoardStore();
  let clock = 1_000_000;
  const make = (name = agent, token?: string) =>
    new Board({
      store,
      agent: name,
      now: () => clock,
      ...(token ? { claimToken: () => token } : {}),
    });
  return {
    store,
    board: make(),
    make,
    tick: (ms = 1000) => {
      clock += ms;
    },
    setClock: (value: number) => {
      clock = value;
    },
  };
}

describe("Board", () => {
  test("entries are written to a channel and come back newest first", async () => {
    const { board, tick } = setup();
    await board.announce("first");
    tick();
    await board.note("second", { task: "demo#1" });

    const entries = await board.list();

    expect(entries.map((entry) => entry.text)).toEqual(["second", "first"]);
    expect(entries[0].channel).toBe("notes");
    expect(entries[0].task).toBe("demo#1");
    expect(entries[0].agent).toBe("alice");
    expect(entries[0].tsMs).toBeGreaterThan(entries[1].tsMs);
  });

  test("notes are searchable by all their words", async () => {
    const { board } = setup();
    await board.note("the parser handles umlauts");
    await board.note("the council found something else");

    expect((await board.search("parser umlauts")).map((entry) => entry.text)).toEqual([
      "the parser handles umlauts",
    ]);
    expect(await board.search("parser zulu")).toEqual([]);
  });

  test("an assignment election picks exactly one winner", async () => {
    const { store, make } = setup();
    const high = make("alice", "bbbbbbbb");
    const low = make("bob", "aaaaaaaa");

    const [alice, bob] = await Promise.all([high.assign("demo#1"), low.assign("demo#1")]);

    expect(bob.won).toBe(true);
    expect(alice.won).toBe(false);
    expect(alice.winner).toBe("bob");
    // the loser removed its claim
    expect(await store.scroll({ channel: "assign", task: "demo#1" })).toHaveLength(1);
  });

  test("re-assigning your own task is idempotent", async () => {
    const { board } = setup();
    expect((await board.assign("t")).won).toBe(true);
    expect((await board.assign("t")).won).toBe(true);
  });

  test("landed work cannot be claimed again and its claims are retired", async () => {
    const { store, board, make } = setup();
    await board.assign("t");
    await board.landed("t", "merged");

    const late = await make("bob").assign("t");

    expect(late.won).toBe(false);
    expect(late.reason).toBe("landed");
    const claims = await store.scroll({ channel: "assign", task: "t" });
    expect(claims).toHaveLength(1);
    expect(claims[0].payload.status).toBe("landed");
  });

  test("a stale claim is ignored and can be taken over", async () => {
    const { board, make, tick } = setup();
    await board.assign("t");
    tick(3 * 60 * 60 * 1000); // past the 2h default lease

    expect((await make("bob").assign("t")).won).toBe(true);
  });

  test("release gives a task up", async () => {
    const { board, make } = setup();
    await board.assign("t");
    expect(await board.release("t")).toBe(1);
    expect((await make("bob").assign("t")).won).toBe(true);
  });

  test("inbox carries broadcasts, my claims and open subtasks - not other agents' claims", async () => {
    const { board, make } = setup();
    const bob = make("bob");
    await board.announce("everyone read this");
    await board.assign("mine");
    await bob.assign("theirs");
    await board.subtask("mine", "a smaller piece");

    const inbox = await board.inbox();
    const texts = inbox.map((entry) => entry.text);

    expect(texts).toContain("everyone read this");
    expect(texts).toContain("claiming mine");
    expect(texts).toContain("a smaller piece");
    expect(texts.some((text) => text.includes("theirs"))).toBe(false);
  });

  test("posted subtasks default to open and landings to done", async () => {
    const { board } = setup();
    const subtask = await board.post("subtasks", "piece", { parent: "t" });
    const landing = await board.post("landed", "finished", { task: "t" });

    expect(subtask.status).toBe("open");
    expect(landing.status).toBe("done");
    expect((await board.inbox()).map((entry) => entry.text)).toContain("piece");
  });

  test("status counts every channel", async () => {
    const { board, tick } = setup();
    await board.announce("hi");
    tick();
    await board.note("n");
    tick();
    await board.assign("t");

    const status = await board.status();

    expect(status.total).toBe(3);
    expect(status.channels).toMatchObject({ announce: 1, notes: 1, assign: 1, landed: 0, subtasks: 0 });
    expect(status.latest?.text).toBe("claiming t");
  });

  test("describe names the agent and the store", () => {
    const { board } = setup();
    expect(board.describe()).toEqual({ agent: "alice", url: "memory://board", collection: "memory" });
  });
});

describe("stableId", () => {
  test("is deterministic and distinct per key", () => {
    expect(stableId("a")).toBe(stableId("a"));
    expect(stableId("a")).not.toBe(stableId("b"));
    expect(stableId("a")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });
});

describe("qdrantFilter", () => {
  test("empty filter stays empty", () => {
    expect(qdrantFilter({})).toBeUndefined();
  });

  test("maps keywords, full text and a time range", () => {
    expect(qdrantFilter({ channel: "notes", agent: "a", text: "x y", sinceMs: 5 })).toEqual({
      must: [
        { key: "channel", match: { value: "notes" } },
        { key: "agent", match: { value: "a" } },
        { key: "text", match: { text: "x y" } },
        { key: "ts_ms", range: { gte: 5 } },
      ],
    });
  });
});

describe("QdrantStore", () => {
  test("creates the payload indexes and speaks the scroll API", async () => {
    const calls: Array<{ url: string; method: string; body?: any }> = [];
    const fakeFetch = (async (input: any, init: any) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      if (method === "GET" && url.endsWith("/collections/swarm")) {
        return new Response(JSON.stringify({ result: { payload_schema: {} } }), { status: 200 });
      }
      if (url.includes("/points/scroll")) {
        return new Response(
          JSON.stringify({
            result: { points: [{ id: "11111111-1111-1111-1111-111111111111", payload: { channel: "notes", text: "hi", ts_ms: 1 } }] },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ result: true }), { status: 200 });
    }) as typeof fetch;

    const store = new QdrantStore({ url: "http://qdrant:6333/", collection: "swarm", fetch: fakeFetch });
    const points = await store.scroll({ channel: "notes", text: "hi" }, { order: "desc", limit: 5 });

    expect(points[0].payload.text).toBe("hi");
    expect(store.describe()).toEqual({ url: "http://qdrant:6333", collection: "swarm" });
    const indexFields = calls
      .filter((call) => call.url.includes("/index?wait=true"))
      .map((call) => call.body.field_name);
    expect(indexFields).toContain("text");
    expect(indexFields).toContain("ts_ms");
    expect(indexFields).toContain("channel");
    const scroll = calls.find((call) => call.url.includes("/points/scroll"))!;
    expect(scroll.body).toMatchObject({
      limit: 5,
      with_payload: true,
      order_by: { key: "ts_ms", direction: "desc" },
      filter: {
        must: [
          { key: "channel", match: { value: "notes" } },
          { key: "text", match: { text: "hi" } },
        ],
      },
    });
  });

  test("an HTTP error becomes a QdrantError", async () => {
    const store = new QdrantStore({
      url: "http://qdrant:6333",
      collection: "swarm",
      fetch: (async () => new Response("boom", { status: 500 })) as unknown as typeof fetch,
    });
    await expect(store.count()).rejects.toThrow(/500/);
  });
});
