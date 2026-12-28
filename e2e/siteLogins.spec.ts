// The passwords Mafold's browser keeps, in the real shell (cap `site-logins`;
// ops 12-22 «password的记忆和填充»): a site's own form, pressed and typed in by
// the input a person's own takes. The fixture page plays the page. Not on
// Windows, which isn't offered it. On Linux safeStorage has no keyring in CI,
// so its plain-text store stands in for the Keychain.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

import { launch, profile, startOrigins, startShots, type Launched, type Origins } from "./fixtures";
import type { MafoldHost, SiteLoginEvent } from "../src/shared/desktopHost.generated";

test.skip(process.platform === "win32", "site-logins isn't on Windows");

type W = { mafoldHost: MafoldHost; __logins: SiteLoginEvent[] };
const RIGHT = "right-password";
const FORM = `<style>input,button{display:block;width:300px;height:40px;margin:8px}</style>`;

let origins: Origins;
let site: Server;
let at: string;
let l: Launched;
let dir: string;

test.beforeAll(async () => {
  origins = await startOrigins();
  site = createServer((req, res) => {
    const say = (body: string) => (res.writeHead(200, { "content-type": "text/html" }), res.end(`<!doctype html><meta charset="utf-8"><title>site</title>${FORM}${body}`));
    // Never the password in an address.
    if (req.method === "POST") {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        res.writeHead(303, { location: new URLSearchParams(body).get("pw") === RIGHT ? "/home" : "/login" });
        res.end();
      });
      return;
    }
    if (req.url === "/home") return say("<h1>Welcome</h1><p id=home>in</p>");
    // No form, and a framework that listens to `input`.
    if (req.url === "/app") return say(`<div><input id="user" autocomplete="username"><input id="pw" type="password"><button id="go" onclick="this.parentElement.innerHTML='<p id=home>in</p>'">Sign in</button></div>
<script>window.heard=[];document.addEventListener("input",(e)=>heard.push([e.target.id,e.target.value]))</script>`);
    if (req.url === "/name") return say(`<form action="/login"><input id="user" type="email" autocomplete="username"><button id="go">Next</button></form>`);
    if (req.url === "/join") return say(`<form><input id="user" name="email"><input id="pw" type="password" autocomplete="new-password"></form>`);
    return say(`<form method="post" action="/session"><input id="user" name="user" type="email"><input id="pw" name="pw" type="password"><button id="go">Sign in</button></form>`);
  });
  await new Promise<void>((r) => site.listen(0, "127.0.0.1", r));
  at = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});
test.afterAll(async () => {
  await origins.close();
  site.close();
});

const start = async (on = true) => {
  l = await launch(origins.web, origins.api, { MAFOLD_DESKTOP_USER_DATA: dir });
  await l.page.waitForSelector("#h");
  if (process.platform === "linux") await l.app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true));
  await l.page.evaluate((keep) => {
    const w = window as unknown as W;
    w.__logins = [];
    w.mafoldHost.on("site-login", (e) => void w.__logins.push(e));
    if (keep) w.mafoldHost.logins!.keep(true);
  }, on);
};
test.beforeEach(async () => {
  dir = profile({});
  await start();
});
test.afterEach(async () => {
  await l.app.close();
});

async function open(path: string, partition = "persist:mafold-sites"): Promise<number> {
  await l.page.evaluate(
    (a) => {
      document.querySelector("webview")?.remove();
      const w = document.createElement("webview");
      w.setAttribute("src", a.src);
      w.setAttribute("partition", a.partition);
      w.style.cssText = "position:fixed;left:0;top:0;width:640px;height:480px;display:flex";
      document.body.append(w);
    },
    { src: at + path, partition },
  );
  const id = () => l.app.evaluate(({ webContents }, url) => webContents.getAllWebContents().find((w) => w.getType() === "webview" && w.getURL() === url && !w.isLoading())?.id, at + path);
  await expect.poll(id).toBeTruthy();
  return (await id())!;
}
const run = <T>(id: number, js: string): Promise<T> => l.app.evaluate(({ webContents }, a) => webContents.fromId(a.id)!.mainFrame.executeJavaScript(a.js), { id, js }) as Promise<T>;
const value = (id: number, el: string) => run<string>(id, `document.querySelector("${el}").value`);

/** A press, by the input path a person's own takes. */
async function press(id: number, el: string): Promise<void> {
  const p = await run<{ x: number; y: number }>(id, `(() => { const r = document.querySelector("${el}").getBoundingClientRect(); return { x: r.left + 20, y: r.top + 20 }; })()`);
  await l.app.evaluate(({ webContents }, a) => {
    const w = webContents.fromId(a.id)!;
    w.focus();
    const send = Object.getPrototypeOf(w).sendInputEvent.bind(w) as Electron.WebContents["sendInputEvent"];
    send({ type: "mouseMove", ...a.p });
    send({ type: "mouseDown", button: "left", clickCount: 1, ...a.p });
    send({ type: "mouseUp", button: "left", clickCount: 1, ...a.p });
  }, { id, p });
}
async function type(id: number, el: string, text: string): Promise<void> {
  await press(id, el);
  await expect.poll(() => run(id, `document.activeElement?.matches("${el}")`)).toBe(true);
  await l.app.evaluate(({ webContents }, a) => {
    const w = webContents.fromId(a.id)!;
    const send = Object.getPrototypeOf(w).sendInputEvent.bind(w) as Electron.WebContents["sendInputEvent"];
    for (const c of a.text) for (const t of ["keyDown", "char", "keyUp"] as const) send({ type: t, keyCode: c });
  }, { id, text });
  await expect.poll(() => value(id, el)).toBe(text);
}
const signIn = async (path: string, user: string, pw: string) => {
  const id = await open(path);
  await type(id, "#user", user);
  await type(id, "#pw", pw);
  await press(id, "#go");
  return id;
};
const said = <K extends SiteLoginEvent["kind"]>(kind: K) =>
  l.page.evaluate((k) => (window as unknown as W).__logins.filter((e) => e.kind === k), kind) as Promise<Extract<SiteLoginEvent, { kind: K }>[]>;
const last = async <K extends SiteLoginEvent["kind"]>(kind: K) => {
  await expect.poll(async () => (await said(kind)).length, { timeout: 10_000 }).toBeGreaterThan(0);
  return (await said(kind)).at(-1)!;
};
const forget = () => l.page.evaluate(() => void ((window as unknown as W).__logins.length = 0));
const answer = (id: string, a: "save" | "no" | "never") => l.page.evaluate(([i, x]) => (window as unknown as W).mafoldHost.logins!.save(i, x as "save"), [id, a] as const);
const list = () => l.page.evaluate(() => (window as unknown as W).mafoldHost.logins!.list("default"));
const fill = (offer: string, login: string) => l.page.evaluate(([o, i]) => (window as unknown as W).mafoldHost.logins!.fill(o, i), [offer, login] as const);
/** Longer than a sign-in takes to be believed. */
const wait = () => new Promise((r) => setTimeout(r, 3000));
const keepOne = async () => {
  await signIn("/login", "me@a.com", RIGHT);
  expect(await answer((await last("save")).id, "save")).toBe(true);
  await forget();
};

test("signed in, asked, kept sealed; after a restart one press puts it in", async () => {
  await signIn("/login", "me@a.com", RIGHT);
  const ask = await last("save");
  expect(ask).toMatchObject({ site: new URL(at).host, user: "me@a.com", update: false });
  expect((await list()).logins).toEqual([]);
  expect(await answer(ask.id, "save")).toBe(true);
  // The page never hears it.
  expect(JSON.stringify([await said("save"), await list()])).not.toContain(RIGHT);
  const file = join(dir, "site-logins", "default");
  expect(existsSync(file)).toBe(true);
  if (process.platform === "darwin") expect(readFileSync(file).includes(RIGHT)).toBe(false);

  await l.app.close();
  await start();
  const id = await open("/login");
  await press(id, "#pw");
  const offer = await last("offer");
  expect(offer.logins.map((x) => x.user)).toEqual(["me@a.com"]);
  expect(offer.box.width).toBeGreaterThan(290);
  expect(JSON.stringify(offer)).not.toContain(RIGHT);
  expect(await value(id, "#pw")).toBe("");
  expect(await fill(offer.id, offer.logins[0].id)).toBe(true);
  await expect.poll(() => value(id, "#pw")).toBe(RIGHT);
  expect(await value(id, "#user")).toBe("me@a.com");
  // An offer is good once, and signing in with it asks nothing.
  expect(await fill(offer.id, offer.logins[0].id)).toBe(false);
  await press(id, "#go");
  await expect.poll(() => run(id, "!!document.querySelector('#home')")).toBe(true);
  await wait();
  expect(await said("save")).toEqual([]);
});

test("a wrong password is never offered to be kept; a changed one is an update", async () => {
  await signIn("/login", "me@a.com", "wrong");
  await wait();
  expect(await said("save")).toEqual([]);
  await signIn("/app", "me@a.com", "old");
  expect(await answer((await last("save")).id, "save")).toBe(true);
  await forget();
  await signIn("/login", "me@a.com", RIGHT);
  const ask = await last("save");
  expect(ask.update).toBe(true);
  expect(await answer(ask.id, "save")).toBe(true);
  expect((await list()).logins.map((x) => x.user)).toEqual(["me@a.com"]);
});

test("fields with no form hear it typed, and the name of a page of its own goes with the password", async () => {
  await keepOne();
  let id = await open("/app");
  await press(id, "#user");
  const offer = await last("offer");
  await fill(offer.id, offer.logins[0].id);
  await expect.poll(() => run(id, "JSON.stringify(heard)")).toBe(JSON.stringify([["user", "me@a.com"], ["pw", RIGHT]]));

  id = await open("/name");
  await type(id, "#user", "two@a.com");
  await press(id, "#go");
  await expect.poll(() => run(id, "location.pathname")).toBe("/login");
  await type(id, "#pw", RIGHT);
  await press(id, "#go");
  expect((await last("save")).user).toBe("two@a.com");
});

test("a site's own script gets nothing, nor a form to sign up in, nor another site", async () => {
  await keepOne();
  const id = await open("/login");
  await run(id, `for (const el of document.querySelectorAll("input")) { el.focus(); el.click(); el.dispatchEvent(new MouseEvent("click", { bubbles: true })); }`);
  const join = await open("/join");
  await press(join, "#pw");
  await wait();
  expect(await said("offer")).toEqual([]);
  // The offer goes with the page it was for.
  const back = await open("/login");
  await press(back, "#pw");
  const offer = await last("offer");
  await run(back, `location.href = ${JSON.stringify(`${origins.api}/agent-site`)}`);
  await last("away");
  expect(await fill(offer.id, offer.logins[0].id)).toBe(false);
});

test("nothing from an incognito tab, on a site never to be asked about, or while it is off", async () => {
  await signIn("/login", "me@a.com", RIGHT);
  expect(await answer((await last("save")).id, "never")).toBe(true);
  expect(await list()).toEqual({ logins: [], never: [new URL(at).host] });
  await forget();
  await signIn("/login", "me@a.com", RIGHT);
  await wait();
  expect(await said("save")).toEqual([]);
  expect(await l.page.evaluate((s) => (window as unknown as W).mafoldHost.logins!.allow("default", s), new URL(at).host)).toBe(true);

  const id = await open("/login", "mafold-sites-incognito");
  await type(id, "#user", "me@a.com");
  await type(id, "#pw", RIGHT);
  await press(id, "#go");
  await wait();
  expect(await said("save")).toEqual([]);

  await l.app.close();
  await start(false);
  await signIn("/login", "me@a.com", RIGHT);
  await wait();
  expect(await said("save")).toEqual([]);
});

// The real screens in the real shell (the shots page, as sitePage.spec.ts has it).
const WEB_DIR = process.env.MAFOLD_DESKTOP_SHOTS_PAGE ?? join(__dirname, "web");

test("on the real page: asked by the key, kept, and put in from the list under the field", async () => {
  test.skip(!existsSync(join(WEB_DIR, "harness.js")), `no shots page at ${WEB_DIR}`);
  await l.app.close();
  const shots = (await startShots(WEB_DIR))!;
  try {
    const layout = { signedIn: true, chat: true, flags: { appBeside: true, inAppBrowser: true, tabMode: true } };
    l = await launch(shots.web, "http://127.0.0.1:9", { MAFOLD_DESKTOP_USER_DATA: dir, MAFOLD_DESKTOP_START_PATH: `/app?layout=${encodeURIComponent(JSON.stringify(layout))}` });
    const page = l.page;
    if (process.platform === "linux") await l.app.evaluate(({ safeStorage }) => safeStorage.setUsePlainTextEncryption(true));
    await page.getByText("Peer", { exact: true }).first().waitFor({ state: "visible", timeout: 30_000 });
    await l.app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0].setSize(1440, 900));
    await page.evaluate((href) => {
      const a = document.createElement("a");
      Object.assign(a, { id: "the-link", href, target: "_blank", rel: "noopener noreferrer", textContent: "a link in a message" });
      a.style.cssText = "position:fixed;left:380px;bottom:120px;z-index:9;padding:8px";
      document.body.append(a);
    }, `${at}/login`);
    await page.click("#the-link");
    const tab = () => l.app.evaluate(({ webContents }) => webContents.getAllWebContents().find((w) => w.getType() === "webview" && !w.isLoading())?.id);
    await expect.poll(tab).toBeTruthy();
    const id = (await tab())!;
    const path = () => run<string>(id, "location.pathname");
    await expect.poll(() => run(id, "!!document.querySelector('#pw')")).toBe(true);
    await type(id, "#user", "me@a.com");
    await type(id, "#pw", RIGHT);
    await press(id, "#go");
    await expect.poll(path).toBe("/home");
    // Electron's own picture: Playwright's gives the site another size while it
    // shoots, which puts the list away.
    const shot = async (name: string) => {
      const png = await l.app.evaluate(async ({ webContents }) => (await webContents.getAllWebContents().find((w) => w.getType() !== "webview" && w.getURL().includes("layout="))!.capturePage()).toPNG().toString("base64"));
      writeFileSync(join(out, name), Buffer.from(png, "base64"));
    };
    const out = join(test.info().project.outputDir, "site-logins");
    mkdirSync(out, { recursive: true });
    await expect(page.getByTestId("login-ask")).toBeVisible();
    await shot("ask.png");
    await page.getByTestId("login-ask").getByRole("button", { name: "Save", exact: true }).click();
    await expect(page.getByTestId("login-ask-button")).toHaveCount(0);

    await run(id, "void (location.href = '/login')");
    await expect.poll(() => run(id, "!!document.querySelector('#pw')")).toBe(true);
    await press(id, "#pw");
    const offer = page.getByTestId("login-offer");
    await expect(offer).toBeVisible();
    // Right under the field, where the site drew it.
    const field = await run<{ x: number; bottom: number }>(id, "(() => { const r = document.querySelector('#pw').getBoundingClientRect(); return { x: r.x, bottom: r.bottom }; })()");
    const tag = (await page.locator("webview").boundingBox())!;
    const box = (await offer.boundingBox())!;
    expect(Math.abs(box.x - (tag.x + field.x))).toBeLessThan(2);
    expect(Math.abs(box.y - (tag.y + field.bottom + 4))).toBeLessThan(2);
    await shot("offer.png");
    await offer.getByRole("option").click();
    await expect.poll(() => value(id, "#pw")).toBe(RIGHT);
    expect(await value(id, "#user")).toBe("me@a.com");
    await expect(offer).toHaveCount(0);
  } finally {
    await shots.close();
  }
});
