// The door an agent's program comes in by (cap `browser-runs`): a socket only
// this account on this computer can open — a Unix socket in a folder of the
// app's only the account may enter, on Windows a named pipe nobody can guess
// the name of — and a key, written for whoever may knock: `browser-door.json`
// (a computer run's, computerRuns/: `computer-door.json`) in the mafold home (`~/.mafold`, the cli's own), the account's alone to
// read. No TCP port, nothing a web page can reach: ego lite talks to its
// browser over Mojo for the same reason (ops 12-12), and Mojo between two
// programs rides this same kind of channel.
//
// It is open only while the page listens to `browser-runs` (index.ts): the
// page shows the agents' tabs, and with nobody to see them, nothing runs.
//
// One JSON object a line, either way (plan.ts):
//   → {"op":"hello","v":1,"token":"<the key's>","agent":"opsdu:claude-code"}   first, within 5 s
//   ← {"ev":"hello","v":1,"app":"<the shell's version>"}
//   → {"op":"run","id":"<the client's>","program":"…","profile":"default","timeout_ms":600000}
//   ← {"ev":"run","id":"<the client's>","run":"<the run>"}, then for the run:
//   ← {"ev":"state","run":"…","state":"working" | "needs-you" | "yours","why"?:"…","settings"?:true}
//   ← {"ev":"log","run":"…","text":"…"}
//   ← {"ev":"shot","run":"…","name":"…","jpeg":"<base64>"}
//   ← {"ev":"done","run":"…","ok":true,"value":<what the program returned>}
//   ← {"ev":"done","run":"…","ok":false,"error":"denied" | "program" | "timeout" | "stopped" | …,"message"?:"…"}
//   → {"op":"stop","run":"…"}
//   ← {"ev":"error","error":"frame" | "busy" | "profile","id"?:"<the client's>"}   a frame refused
// A connection that goes stops its runs: nobody would hear how they ended.

import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { log } from "../log";
import { DOOR_FILES, DOOR_VERSION, eventLine, HELLO_MS, LineReader, MAX_CLIENTS, MAX_UNREAD, readDoorRequest, type DoorEvent, type DoorRequest } from "./plan";

/** What the key file says. */
export interface DoorKey {
  v: number;
  /** The socket's path, or the pipe's name. */
  socket: string;
  token: string;
  pid: number;
  app: string;
}

/** Longer than this, a Unix socket's path doesn't fit its address (macOS: 104). */
const MAX_SOCKET_PATH = 100;

/** A client past its hello: the agent it said it is. Until the server vouches
 *  for that (the `browser` connection, a later step), the account is what's
 *  checked: only it can reach the socket and read the key. */
export class DoorClient {
  gone = false;

  constructor(
    private readonly sock: Socket,
    readonly agent: string,
  ) {}

  send(ev: DoorEvent): void {
    if (this.gone || this.sock.destroyed) return;
    // A client that stopped reading is let go before it fills the shell.
    if (this.sock.writableLength > MAX_UNREAD) {
      log("a door's client stopped reading");
      this.sock.destroy();
      return;
    }
    this.sock.write(eventLine(ev));
  }
}

export interface DoorOptions {
  /** Whose it is: its key, its socket and its pipe are named after it. */
  name: keyof typeof DOOR_FILES;
  /** The mafold home, where the key goes. */
  home: string;
  /** The app's own data, where the socket goes. */
  data: string;
  windows: boolean;
  app: string;
  request: (client: DoorClient, req: Exclude<DoorRequest, { op: "hello" }>) => void;
  gone: (client: DoorClient) => void;
}

export class Door {
  private server: Server | null = null;
  private opening: Promise<void> | null = null;
  private readonly sockets = new Set<Socket>();
  private token = "";
  private dir: string | null = null;

  constructor(private readonly o: DoorOptions) {}

  get isOpen(): boolean {
    return !!this.server;
  }

  /** Where the key is written. */
  get keyFile(): string {
    return join(this.o.home, DOOR_FILES[this.o.name]);
  }

  /** Open it, once: listening, then the key written. */
  open(): Promise<void> {
    if (this.server) return Promise.resolve();
    this.opening ??= this.listen().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private async listen(): Promise<void> {
    const token = randomBytes(32).toString("hex");
    const path = this.o.windows ? `\\\\.\\pipe\\mafold-${this.o.name}-${randomBytes(16).toString("hex")}` : this.socketPath();
    const server = createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (err) => log(`${this.o.name} door:`, String(err)));
    if (!this.o.windows) chmodSync(path, 0o600);
    this.server = server;
    this.token = token;
    const key: DoorKey = { v: DOOR_VERSION, socket: path, token, pid: process.pid, app: this.o.app };
    mkdirSync(this.o.home, { recursive: true });
    const tmp = `${this.keyFile}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(key)}\n`, { mode: 0o600 });
    renameSync(tmp, this.keyFile);
    log(`${this.o.name} door open`);
  }

  /** A folder of the app's only the account may enter, and the socket in it;
   *  in a folder of its own in the system's temp when that path is too long. */
  private socketPath(): string {
    const inData = join(this.o.data, `${this.o.name}-door`);
    let dir = inData;
    if (join(inData, "door.sock").length > MAX_SOCKET_PATH) dir = mkdtempSync(join(tmpdir(), "mafold-door-"));
    else mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    this.dir = dir === inData ? null : dir;
    const path = join(dir, "door.sock");
    rmSync(path, { force: true });
    return path;
  }

  /** Close it: nobody new comes in, everyone in goes, the key goes. */
  close(): void {
    const server = this.server;
    if (!server) return;
    this.server = null;
    server.close();
    for (const sock of this.sockets) sock.destroy();
    this.sockets.clear();
    try {
      const key = JSON.parse(readFileSync(this.keyFile, "utf8")) as Partial<DoorKey>;
      if (key.token === this.token) rmSync(this.keyFile, { force: true });
    } catch {
      /* already gone */
    }
    if (this.dir) rmSync(this.dir, { recursive: true, force: true });
    this.dir = null;
    this.token = "";
    log(`${this.o.name} door closed`);
  }

  private tokenIs(token: string): boolean {
    const a = Buffer.from(token);
    const b = Buffer.from(this.token);
    return this.token !== "" && a.length === b.length && timingSafeEqual(a, b);
  }

  private accept(sock: Socket): void {
    if (this.sockets.size >= MAX_CLIENTS) {
      sock.destroy();
      return;
    }
    this.sockets.add(sock);
    const lines = new LineReader();
    let client: DoorClient | null = null;
    let refused = false;
    const hello = setTimeout(() => sock.destroy(), HELLO_MS);
    sock.on("data", (chunk: Buffer) => {
      if (refused) return;
      const got = lines.push(chunk);
      if (!got) {
        log(`${this.o.name} door: a line too long`);
        sock.destroy();
        return;
      }
      for (const line of got) {
        if (sock.destroyed) return;
        const req = readDoorRequest(line);
        if (!client) {
          if (req?.op !== "hello" || req.v !== DOOR_VERSION || !this.tokenIs(req.token)) {
            refused = true;
            sock.end(`${JSON.stringify({ ev: "error", error: "hello" } satisfies DoorEvent)}\n`);
            clearTimeout(hello);
            return;
          }
          clearTimeout(hello);
          client = new DoorClient(sock, req.agent);
          client.send({ ev: "hello", v: DOOR_VERSION, app: this.o.app });
          continue;
        }
        if (!req || req.op === "hello") {
          client.send({ ev: "error", error: "frame" });
          continue;
        }
        this.o.request(client, req);
      }
    });
    sock.on("error", () => sock.destroy());
    sock.on("close", () => {
      clearTimeout(hello);
      this.sockets.delete(sock);
      if (!client) return;
      client.gone = true;
      this.o.gone(client);
    });
  }
}
