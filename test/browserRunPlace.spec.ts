// Which `mafold://` addresses an agent's run may open, and on which page
// (src/main/browserRuns/place.ts). In a real shell: e2e/browserRuns.spec.ts.

import { describe, expect, it } from "vitest";

import { placeWay, saidUrl } from "../src/main/browserRuns/place";
import { readPlaceSession } from "../src/main/validate";

const WEB = "https://web.example";
const ID = "11111111-2222-4333-8444-555555555555";

describe("a run's mafold:// addresses", () => {
  it("opens a file, a Space file and an app on our page for each", () => {
    for (const rest of [`file/${ID}/${ID}/1`, `space/${ID}/docs/a%20b.md`, "space/@ada/me/notes.md", "app/mafold/flow", `app/mafold/flow?in=${ID}`]) {
      expect(placeWay(`mafold://${rest}`, WEB), rest).toEqual({ way: "place", address: `mafold://${rest}`, url: `${WEB}/open/${rest}` });
      expect(placeWay(`${WEB}/open/${rest}`, WEB), rest).toMatchObject({ way: "place", address: `mafold://${rest}` });
      expect(saidUrl(`${WEB}/open/${rest}`, WEB)).toBe(`mafold://${rest}`);
    }
    // At its start: a place in the file isn't another page.
    expect(placeWay(`mafold://file/${ID}/${ID}/1#page=3`, WEB)).toMatchObject({ address: `mafold://file/${ID}/${ID}/1` });
  });

  it("sends what has a public page to it, as any site", () => {
    expect(placeWay("mafold://p/abcd1234", WEB)).toEqual({ way: "web", url: `${WEB}/p/abcd1234` });
    expect(placeWay("mafold://profile/@ada", WEB)).toEqual({ way: "web", url: `${WEB}/@ada` });
  });

  it("opens no chat, no page of the person's own, and nothing it can't read", () => {
    for (const a of [`mafold://app#${ID}`, `mafold://channel/${ID}/${ID}`, "mafold://settings", "mafold://new", "mafold://join/abcdefgh", "mafold://teapot/1", "mafold://space/@ada/../x", `${WEB}/app`, `${WEB}/app#open/place/${ID}`]) {
      expect(placeWay(a, WEB)?.way, a).toBe("no");
    }
  });

  it("leaves a site's address alone", () => {
    for (const a of ["https://news.example/", "https://news.example/open/app/mafold/flow", "https://news.example/app", `${WEB}/apple`, "javascript:1"]) {
      expect(placeWay(a, WEB), a).toBeNull();
      expect(saidUrl(a, WEB)).toBe(a);
    }
  });

  it("takes who it is opened as whole, or nobody", () => {
    const who = { userId: "u1", username: "opsdu", token: "t".repeat(32) };
    expect(readPlaceSession({ ...who, more: 1 })).toEqual(who);
    for (const v of [null, {}, { ...who, token: "short" }, { ...who, username: "no spaces" }, { ...who, userId: "" }]) expect(readPlaceSession(v)).toBeNull();
  });
});
