// Which agent may use which app, as the person said: kept across restarts
// (ops 12-30: asked once, not again each time Mafold starts), and taken back
// in the menu of Mafold's icon in the menu bar (tray.ts). A no is not kept.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { log } from "../log";
import type { AppInfo, AppRule } from "./plan";

export interface AllowedApp {
  agent: string;
  /** The app's id. */
  app: string;
  name: string;
  /** Said yes to it only being looked at. */
  look?: true;
}

export class AllowedApps {
  private apps: AllowedApp[] = [];

  constructor(private readonly file: string) {
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
      if (Array.isArray(raw))
        for (const a of raw as Array<Partial<AllowedApp> | null>)
          if (a && typeof a.agent === "string" && typeof a.app === "string" && typeof a.name === "string") this.apps.push({ agent: a.agent, app: a.app, name: a.name, ...(a.look ? { look: true } : null) });
    } catch {
      // Nothing kept yet, or nothing readable: every app asks again.
    }
  }

  has(agent: string, app: string, rule: AppRule): boolean {
    return this.apps.some((a) => a.agent === agent && a.app === app && (!a.look || rule === "look"));
  }

  add(agent: string, app: Pick<AppInfo, "id" | "name">, rule: AppRule): void {
    this.apps = [...this.but(agent, app.id), { agent, app: app.id, name: app.name, ...(rule === "look" ? { look: true as const } : null) }];
    this.keep();
  }

  remove(agent: string, app: string): void {
    this.apps = this.but(agent, app);
    this.keep();
  }

  list(): readonly AllowedApp[] {
    return this.apps;
  }

  private but(agent: string, app: string): AllowedApp[] {
    return this.apps.filter((a) => a.agent !== agent || a.app !== app);
  }

  private keep(): void {
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      const next = `${this.file}.next`;
      writeFileSync(next, JSON.stringify(this.apps), { mode: 0o600 });
      renameSync(next, this.file);
    } catch (err) {
      log("computer runs: allowed apps not saved:", String(err));
    }
  }
}
