// node --test
import { test } from "node:test";
import assert from "node:assert/strict";

import { cleanSite, cleanSites, cookiesOf, patternsFor, toWireCookie, under } from "./pack.js";

test("a site is a host, never a pattern or an address with more in it", () => {
  assert.equal(cleanSite(" .GitHub.com. "), "github.com");
  assert.equal(cleanSite("localhost"), "localhost");
  for (const bad of ["*", "*.com", "a/b", "https://x.com", "", null, 3, "a..b"]) assert.equal(cleanSite(bad), null);
});

test("sites: null is all; anything malformed is none, never all", () => {
  assert.equal(cleanSites(null), null);
  assert.deepEqual(cleanSites(undefined), []);
  assert.deepEqual(cleanSites("x.com"), []);
  assert.deepEqual(cleanSites(["x.com", "X.com", "*", 1]), ["x.com"]);
});

test("Chrome is asked for the sites and what is under them, no more", () => {
  assert.deepEqual(patternsFor(null), ["*://*/*"]);
  assert.deepEqual(patternsFor(["github.com", "localhost", "10.0.0.2"]), ["*://*.github.com/*", "*://localhost/*", "*://10.0.0.2/*"]);
  assert.deepEqual(patternsFor([]), []);
});

test("only the picked sites' cookies go", () => {
  const c = (domain) => ({ domain });
  assert.equal(under(".github.com", "github.com"), true);
  assert.equal(under("gist.github.com", "github.com"), true);
  assert.equal(under("notgithub.com", "github.com"), false);
  const all = [c(".github.com"), c("api.github.com"), c("evilgithub.com"), c("x.com")];
  assert.deepEqual(cookiesOf(all, ["github.com"]), all.slice(0, 2));
  assert.deepEqual(cookiesOf(all, []), []);
  assert.equal(cookiesOf(all, null), all);
});

test("a cookie goes over with what it takes to send it again, and nothing else", () => {
  const w = toWireCookie({ name: "sid", value: "v", domain: ".x.com", path: "/", secure: true, httpOnly: true, sameSite: "lax", hostOnly: false, session: false, expirationDate: 5, storeId: "0" });
  assert.deepEqual(w, { name: "sid", value: "v", domain: ".x.com", path: "/", secure: true, httpOnly: true, sameSite: "lax", hostOnly: false, expirationDate: 5 });
  assert.equal("expirationDate" in toWireCookie({ name: "a", value: "b", domain: "x", path: "/", session: true }), false);
});
