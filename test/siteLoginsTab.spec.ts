// Whose tab may be offered a login (siteLogins/index.ts), with Electron and the
// shell stood in for: never one an agent's run holds, an agent's own profile's,
// incognito's, or a frame inside the site; and never one the tab has left.

import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WebContents } from "electron";

const e = vi.hoisted(() => ({ hear: (_e: unknown, _m: unknown) => {}, at: { partition: "persist:mafold-sites" } as { partition: string; profile?: string } | null, onPage: true }));
vi.mock("electron", () => ({ ipcMain: { on: (_c: string, fn: typeof e.hear) => (e.hear = fn) }, clipboard: {}, dialog: {}, systemPreferences: {} }));
vi.mock("../src/main/log", () => ({ log: () => {} }));
vi.mock("../src/main/sites", () => ({ pageSite: () => (e.onPage ? {} : null) }));
vi.mock("../src/main/siteSessions", () => ({ siteSessionOf: () => e.at }));

import { SiteLogins } from "../src/main/siteLogins";
import type { KeptLogin, LoginStore } from "../src/main/siteLogins/store";
import { matches } from "../src/main/siteLogins/match";
import type { Shell } from "../src/main/shell";

const L: KeptLogin = { id: "1", origin: "https://a.com", user: "me", pass: "secret", modified: 1, used: 1, from: "mafold" };
let held = false;
let agents = false;
let said: { kind: string; id: string; box?: unknown }[];
let sent: unknown[][];
let tab: EventEmitter & { mainFrame: { url: string } };
let logins: SiteLogins;

beforeEach(() => {
  held = agents = false;
  said = [];
  sent = [];
  e.at = { partition: "persist:mafold-sites" };
  e.onPage = true;
  const frame = { processId: 1, routingId: 1, url: "https://a.com/login", send: (...a: unknown[]) => void sent.push(a) };
  tab = Object.assign(new EventEmitter(), { id: 7, isDestroyed: () => false, getType: () => "webview", getZoomFactor: () => 1.5, mainFrame: frame, session: {} });
  const shell = {
    emit: (_n: string, p: string) => void said.push(JSON.parse(p)),
    browserRuns: { holds: () => held },
    browserProfiles: { agentsOwn: () => agents },
  } as unknown as Shell;
  const store = { forPage: (_p: string, url: string) => (matches(L.origin, url) ? [L] : []), used: () => {}, never: () => [] } as unknown as LoginStore;
  logins = new SiteLogins(shell, store);
  logins.keep(true);
});
const press = (frame: object = tab.mainFrame) => e.hear({ sender: tab as unknown as WebContents, senderFrame: frame }, { t: "field", box: { x: 10, y: 20, width: 100, height: 40 } });

describe("whose tab is offered one", () => {
  it("the person's: names only, where the field is at the tab's zoom", () => {
    press();
    expect(said).toEqual([expect.objectContaining({ kind: "offer", tab: 7, box: { x: 15, y: 30, width: 150, height: 60 }, logins: [{ id: "1", site: "a.com", user: "me", from: "mafold" }] })]);
    expect(logins.fill(said[0].id, "1")).toBe(true);
    expect(sent).toEqual([[expect.any(String), { origin: "https://a.com", user: "me", pass: "secret" }]]);
  });
  it("never one in an agent's hands, nor put in once it is", () => {
    held = true;
    press();
    expect(said).toEqual([]);
    held = false;
    press();
    held = true;
    expect(logins.fill(said[0].id, "1")).toBe(false);
    expect(sent).toEqual([]);
  });
  it("never an agent's own profile, incognito, another window's tab, or while it is off", () => {
    agents = true;
    press();
    agents = false;
    e.at = { partition: "mafold-sites-incognito" };
    press();
    e.at = null;
    press();
    e.at = { partition: "persist:mafold-sites" };
    e.onPage = false;
    press();
    e.onPage = true;
    logins.keep(false);
    press();
    expect(said).toEqual([]);
  });
  it("never a frame inside the site, nor a tab that has gone to another", () => {
    press({ processId: 2, routingId: 9, url: "https://a.com/login" });
    expect(said).toEqual([]);
    press();
    tab.mainFrame.url = "https://evil.com/login";
    expect(logins.fill(said[0].id, "1")).toBe(false);
    expect(sent).toEqual([]);
  });
});
