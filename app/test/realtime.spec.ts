import { SELF } from "cloudflare:test";
import { describe, it, expect } from "vitest";

const BASE = "https://example.com";

interface Task {
  id: string;
  title: string;
  column: string;
}

async function createBoard(): Promise<string> {
  const res = await SELF.fetch(`${BASE}/api/boards`, { method: "POST", redirect: "manual" });
  return new URL(res.headers.get("location") ?? "").pathname;
}

// A pretend player: opens the board's live connection and remembers the latest board it was sent.
async function join(path: string) {
  const res = await SELF.fetch(`${BASE}${path}/ws`, { headers: { Upgrade: "websocket" } });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  let latest: Task[] | null = null;
  ws.addEventListener("message", (event) => {
    const msg = JSON.parse(event.data as string);
    if (msg.type === "state") latest = msg.tasks;
  });
  ws.accept();

  const player = {
    send: (msg: unknown) => ws.send(JSON.stringify(msg)),
    tasks: (): Task[] => latest ?? [],
    // Like a player watching their screen: waits up to 1 second for the board to look right.
    async waitUntil(check: (tasks: Task[]) => boolean, timeoutMs = 1000): Promise<Task[]> {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const now = latest;
        if (now && check(now)) return now;
        await new Promise((r) => setTimeout(r, 10));
      }
      throw new Error("Timed out. Last board seen: " + JSON.stringify(latest));
    },
    close: () => ws.close(),
  };
  await player.waitUntil(() => true); // the initial board arrives on joining
  return player;
}

describe("S1.3 Real-time sync", () => {
  it("refuses a live connection to a board that doesn't exist", async () => {
    const res = await SELF.fetch(`${BASE}/b/quiet-otter-lantern-07/ws`, {
      headers: { Upgrade: "websocket" },
    });
    expect(res.status).toBe(404);
  });

  it("a new player gets the empty board straight away", async () => {
    const a = await join(await createBoard());
    expect(a.tasks()).toEqual([]);
    a.close();
  });

  it("when A adds a task, B sees it within 1 second", async () => {
    const path = await createBoard();
    const a = await join(path);
    const b = await join(path);
    a.send({ type: "add", title: "Smelt iron" });
    const seen = await b.waitUntil((t) => t.some((x) => x.title === "Smelt iron"));
    expect(seen[0].column).toBe("todo");
    a.close();
    b.close();
  });

  it("when A moves a task, B sees the move within 1 second", async () => {
    const path = await createBoard();
    const a = await join(path);
    const b = await join(path);
    a.send({ type: "add", title: "Chop wood" });
    const [task] = await a.waitUntil((t) => t.length === 1);
    a.send({ type: "move", id: task.id, column: "doing" });
    await b.waitUntil((t) => t[0]?.column === "doing");
    a.close();
    b.close();
  });

  it("a player who joins later sees the tasks already there", async () => {
    const path = await createBoard();
    const a = await join(path);
    a.send({ type: "add", title: "Chop wood" });
    a.send({ type: "add", title: "Build a boat" });
    await a.waitUntil((t) => t.length === 2);
    a.close();
    const c = await join(path);
    expect(c.tasks().map((t) => t.title)).toEqual(["Chop wood", "Build a boat"]);
    c.close();
  });

  it("ignores invalid changes and trims spaces", async () => {
    const a = await join(await createBoard());
    a.send({ type: "add", title: "" });
    a.send({ type: "add", title: "x".repeat(121) });
    a.send({ type: "add", title: 42 });
    a.send({ type: "fly", title: "Nope" });
    a.send({ type: "move", id: "no-such-task", column: "done" });
    a.send({ type: "add", title: "  Fish  " });
    const [task] = await a.waitUntil((t) => t.length === 1);
    expect(task.title).toBe("Fish");
    a.send({ type: "move", id: task.id, column: "trash" }); // not a real column
    a.send({ type: "move", id: task.id, column: "done" });
    await a.waitUntil((t) => t[0].column === "done");
    a.close();
  });
});
describe("S1.5 Reconnect (heartbeat)", () => {
  it("answers a heartbeat ping with pong", async () => {
    const path = await createBoard();
    const res = await SELF.fetch(`${BASE}${path}/ws`, { headers: { Upgrade: "websocket" } });
    expect(res.status).toBe(101);
    const ws = res.webSocket!;
    const received: string[] = [];
        ws.addEventListener("message", (event) => {
      received.push(event.data as string);
    });
    ws.accept();
    ws.send("ping");
    const start = Date.now();
    while (!received.includes("pong") && Date.now() - start < 1000) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(received).toContain("pong");
    ws.close();
  });
});