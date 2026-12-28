// Sign in with Mafold never reaches an agent's own profile: a mafold.com page
// there would be the person (siteSignIn.ts, ops 12-21). Every other profile
// keeps what the page said.

import type { Session } from "electron";
import { expect, it, vi } from "vitest";

vi.mock("electron", () => ({ ipcMain: { on: () => {} } }));
vi.mock("../src/main/log", () => ({ log: () => {} }));
vi.mock("../src/main/siteSessions", () => ({ siteSessionOf: (s: unknown) => ({ partition: `persist:${String(s)}`, profile: String(s) }) }));

import type { Shell } from "../src/main/shell";
import { lentTo, registerSiteSignIn, setSiteSignIn } from "../src/main/siteSignIn";

it("lends to the person's profiles, never to an agent's own", () => {
  registerSiteSignIn({ browserProfiles: { agentsOwn: (id: string) => id === "p-0000000c" } } as unknown as Shell);
  const lend = { session: null, accounts: [] };
  setSiteSignIn({ lend, skipProfiles: ["p-0000000b"] });
  const of = (id: string) => lentTo(id as unknown as Session);
  expect(of("p-0000000a")).toBe(lend);
  expect(of("p-0000000b")).toBeNull();
  expect(of("p-0000000c")).toBeNull();
});
