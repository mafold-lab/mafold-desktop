// Where the extension reaches the app: Chrome starts native/importHost.c, which
// comes in here with the key written beside it. A socket only this account can
// open, a pipe nobody can guess the name of on Windows: no TCP port, nothing a
// web page can reach (browserRuns/door.ts, the same kind of door for agents).

import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { log } from "../../log";
import { frame, FrameReader, readSaid, type Answer, type Said } from "./wire";

const KEY_MS = 5_000;
const MAX_LINES = 8;

/** One hello and what follows it: a page of the extension's, or its sync. */
export class Line {
  /** What the app made of it so far (index.ts). */
  onSaid: (s: Said) => void = () => {};
  onGone: () => void = () => {};
  constructor(private readonly sock: Socket) {}

  answer(a: Answer): void {
    if (!this.sock.destroyed) this.sock.write(frame(a));
  }

  /** `a`, and the line ends once it is through. */
  end(a: Answer): void {
    if (!this.sock.destroyed) this.sock.end(frame(a));
  }
}

export class ImportDoor {
  private server: Server | null = null;
  private opening: Promise<void> | null = null;
  private readonly sockets = new Set<Socket>();
  private key = Buffer.alloc(0);
  private temp: string | null = null;

  constructor(
    /** Where the host program and `door` are. */
    private readonly dir: string,
    private readonly windows: boolean,
    private readonly come: (line: Line) => void,
  ) {}

  open(): Promise<void> {
    if (this.server) return Promise.resolve();
    this.opening ??= this.listen().finally(() => (this.opening = null));
    return this.opening;
  }

  private async listen(): Promise<void> {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    let path = `\\\\.\\pipe\\mafold-import-${randomBytes(16).toString("hex")}`;
    if (!this.windows) {
      this.temp = mkdtempSync(join(tmpdir(), "mafold-import-"));
      path = join(this.temp, "door.sock");
    }
    const server = createServer((sock) => this.accept(sock));
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(path, () => {
        server.off("error", reject);
        resolve();
      });
    });
    server.on("error", (err) => log("import door:", String(err)));
    if (!this.windows) chmodSync(path, 0o600);
    this.server = server;
    const key = randomBytes(32).toString("hex");
    this.key = Buffer.from(key);
    writeFileSync(join(this.dir, "door"), `${path}\n${key}`, { mode: 0o600 });
  }

  close(): void {
    this.server?.close();
    if (this.server) rmSync(join(this.dir, "door"), { force: true });
    this.server = null;
    for (const s of this.sockets) s.destroy();
    if (this.temp) rmSync(this.temp, { recursive: true, force: true });
    this.temp = null;
  }

  private accept(sock: Socket): void {
    if (this.sockets.size >= MAX_LINES) {
      sock.destroy();
      return;
    }
    this.sockets.add(sock);
    const line = new Line(sock);
    const frames = new FrameReader();
    let key: Buffer | null = Buffer.alloc(0);
    const late = setTimeout(() => sock.destroy(), KEY_MS);
    sock.on("data", (chunk: Buffer) => {
      let rest = chunk;
      if (key) {
        key = Buffer.concat([key, chunk]);
        if (key.length < this.key.length) return;
        const said = key.subarray(0, this.key.length);
        if (!timingSafeEqual(said, this.key)) {
          sock.destroy();
          return;
        }
        rest = key.subarray(this.key.length);
        key = null;
        clearTimeout(late);
        this.come(line);
      }
      const got = frames.push(rest);
      if (!got) {
        sock.destroy();
        return;
      }
      for (const body of got) {
        const said = readSaid(body);
        if (!said) {
          log("import door: not a message");
          sock.destroy();
          return;
        }
        line.onSaid(said);
      }
    });
    sock.on("error", () => sock.destroy());
    sock.on("close", () => {
      clearTimeout(late);
      this.sockets.delete(sock);
      line.onGone();
    });
  }
}
