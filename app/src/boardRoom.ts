import { DurableObject } from "cloudflare:workers";

const DAY_MS = 24 * 60 * 60 * 1000;
export const INACTIVITY_DAYS = 30;
export const MAX_TASKS = 300;
export const MAX_TITLE_LENGTH = 120;
export const COLUMNS = ["todo", "doing", "done"] as const;
export type Column = (typeof COLUMNS)[number];

// Everything we store about a board.
// expiresAt and keepForever are here from day one for auto-delete and paid permanence.
export interface BoardInfo {
  id: string;
  createdAt: number;
  lastActiveAt: number;
  expiresAt: number | null;
  keepForever: boolean;
  status: "active" | "expired";
}

export interface Task {
  id: string;
  title: string;
  column: Column;
  position: number;
  createdAt: number;
}

// One BoardRoom per board. Everyone who opens the same link talks to the same room.
export class BoardRoom extends DurableObject<Env> {
    constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Answer heartbeat "ping" with "pong" automatically, without waking the room (costs nothing).
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }
  // Creates the board if this room is empty. Returns false if a board already lives here.
  async create(id: string): Promise<boolean> {
    const existing = await this.ctx.storage.get<BoardInfo>("board");
    if (existing) return false;
    const now = Date.now();
    const board: BoardInfo = {
      id,
      createdAt: now,
      lastActiveAt: now,
      expiresAt: now + INACTIVITY_DAYS * DAY_MS,
      keepForever: false,
      status: "active",
    };
    await this.ctx.storage.put("board", board);
    this.ensureTables();
    return true;
  }

  // Returns the board, or null if this room was never created.
  // Only reads, so visiting a made-up link stores nothing.
  async get(): Promise<BoardInfo | null> {
    return (await this.ctx.storage.get<BoardInfo>("board")) ?? null;
  }

  // A player's live connection (from /b/<id>/ws) arrives here.
  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("Expected a WebSocket", { status: 426 });
    }
    const board = await this.get();
    if (!board) return new Response("Board not found", { status: 404 });
    this.ensureTables();

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // "Hibernation" style: the room can sleep between messages, so idle boards cost nothing.
    this.ctx.acceptWebSocket(server);
    server.send(this.stateMessage()); // new player gets the whole board straight away
    return new Response(null, { status: 101, webSocket: client });
  }

  // A player sent a change, e.g. {"type":"add","title":"Smelt iron"}
  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== "string" || raw.length > 2000) return;
    let msg: unknown;
    try {
      msg = JSON.parse(raw);
    } catch {
      return; // not JSON: ignore
    }
    if (this.applyChange(msg)) this.broadcast();
  }

  async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    try {
      ws.close(code, reason);
    } catch {
      // already closed
    }
  }

  // Checks a change and saves it. Returns false (and changes nothing) if it's invalid.
  private applyChange(msg: unknown): boolean {
    if (typeof msg !== "object" || msg === null) return false;
    const m = msg as Record<string, unknown>;
    const sql = this.ctx.storage.sql;

    if (m.type === "add") {
      const title = typeof m.title === "string" ? m.title.trim() : "";
      if (title.length < 1 || title.length > MAX_TITLE_LENGTH) return false;
      const count = Number(sql.exec("SELECT COUNT(*) AS n FROM tasks").one().n);
      if (count >= MAX_TASKS) return false;
      const now = Date.now();
      sql.exec(
        "INSERT INTO tasks (id, title, col, position, created_at) VALUES (?, ?, 'todo', ?, ?)",
        crypto.randomUUID(), title, now, now,
      );
      return true;
    }

    if (m.type === "move") {
      if (typeof m.id !== "string") return false;
      if (!COLUMNS.includes(m.column as Column)) return false;
      const result = sql.exec(
        "UPDATE tasks SET col = ?, position = ? WHERE id = ?",
        m.column as string, Date.now(), m.id,
      );
      return result.rowsWritten > 0; // false if no task has that id
    }

    return false; // unknown type: ignore
  }

  private listTasks(): Task[] {
    return this.ctx.storage.sql
      .exec("SELECT id, title, col, position, created_at FROM tasks ORDER BY position, id")
      .toArray()
      .map((r) => ({
        id: String(r.id),
        title: String(r.title),
        column: r.col as Column,
        position: Number(r.position),
        createdAt: Number(r.created_at),
      }));
  }

  private stateMessage(): string {
    return JSON.stringify({ type: "state", tasks: this.listTasks() });
  }

  // Sends the latest board to every connected player.
  private broadcast(): void {
    const message = this.stateMessage();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(message);
      } catch {
        // that player's connection just dropped; they'll get the board when they reconnect
      }
    }
  }

  private ensureTables(): void {
    this.ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      col TEXT NOT NULL,
      position REAL NOT NULL,
      created_at INTEGER NOT NULL
    )`);
  }
}