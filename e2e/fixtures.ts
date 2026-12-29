// Two local origins standing in for production:
//   web  — the page the window shows (`/app`), with a sandboxed srcdoc card and
//          a cross-origin frame inside it, the way the real chat embeds them;
//   api  — a different origin: file downloads, the cross-origin frame, and a
//          "third-party" page for popups.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { _electron, type ElectronApplication, type Frame, type Page } from "@playwright/test";

export interface Origins {
  web: string;
  api: string;
  close(): Promise<void>;
}

const listen = (s: Server) =>
  new Promise<string>((resolve) => s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

const html = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>fixture</title></head><body>${body}</body></html>`;

export async function startOrigins(): Promise<Origins> {
  let apiOrigin = "";
  let webOrigin = "";
  const web = createServer((req, res) => {
    // The innermost frame of api's /agent-frames.
    if (req.url === "/agent-near") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<input placeholder="Near field" style="margin:0">`));
      return;
    }
    // A do-nothing service worker, for the Web Push probe (shell.spec.ts).
    if (req.url === "/sw.js") {
      res.writeHead(200, { "content-type": "text/javascript" });
      res.end("self.addEventListener('push', () => {});");
      return;
    }
    // Our page for a `mafold://` place, in an agent's tab (browserRuns.spec.ts):
    // it says who it was handed, and what else it finds of a sign-in.
    if (req.url?.startsWith("/open/")) {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<h1 id="who"></h1><p id="kept"></p>
<button onclick="this.textContent = 'Place pressed'">Press here</button>
<a target="_blank" href="/open/app/mafold/flow">The app</a>
<a target="_blank" href="/app">The chats</a>
<iframe src="${apiOrigin.replace("127.0.0.1", "localhost")}/place-frame.html" width="300" height="80"></iframe>
<script>
  const who = JSON.parse(sessionStorage.getItem("mafold.place.v1") || "null");
  sessionStorage.removeItem("mafold.place.v1");
  document.getElementById("who").textContent = who ? "Opened as " + who.username : "Opened as nobody";
  document.getElementById("kept").textContent = "kept " + JSON.stringify(Object.keys(localStorage).filter((k) => /session|place/.test(k)));
  document.title = decodeURIComponent(location.pathname.split("/").pop());
  setTimeout(() => { document.documentElement.dataset.place = who && !location.pathname.endsWith("/9") ? "ready" : "missing"; }, 300);
</script>`));
      return;
    }
    if (req.url?.startsWith("/app")) {
      const page = html(`
<h1 id="h">fixture app</h1>
<!-- The shape of every file's ↓ in the web app (the media viewer's included):
     a plain link to an api download, no target. -->
<a id="dl" href="${apiOrigin}/download/report.txt">download</a>
<a id="ext" href="${apiOrigin}/elsewhere">elsewhere</a>
<iframe id="card" sandbox="allow-scripts" srcdoc="<script>let r={};try{r.parent=typeof parent.mafoldHost}catch(e){r.parent='blocked'};r.self=typeof window.mafoldHost;parent.postMessage({card:r},'*')</script>"></iframe>
<iframe id="xo" src="${apiOrigin}/frame.html"></iframe>
<script>
  window.__events = [];
  window.__frames = {};
  addEventListener("message", (e) => {
    if (e.data && e.data.card) window.__frames.card = e.data.card;
    if (e.data && e.data.xo) window.__frames.xo = e.data.xo;
  });
  window.__daemon = [];
  window.__update = [];
  // \`?quiet\`: a page that listens to nothing until told to.
  window.__listen = () => {
    mafoldHost.on("navigate", (h) => window.__events.push(["navigate", h]));
    mafoldHost.on("command", (c) => window.__events.push(["command", c]));
    mafoldHost.on("daemon", (s) => window.__daemon.push(s));
    if (mafoldHost.caps.includes("notify-settings")) mafoldHost.on("notify-permission", (p) => window.__events.push(["notify-permission", p]));
    if (mafoldHost.caps.includes("update")) mafoldHost.on("update", (u) => window.__update.push(u));
  };
  if (window.mafoldHost && !location.search.includes("quiet")) window.__listen();
</script>`);
      // `?slow`: a page that takes a while to arrive — 1.5 s (document.spec.ts),
      // or `?slow=<ms>` (cover.spec.ts: long enough to look at the cover).
      const slow = /[?&]slow(?:=(\d+))?/.exec(req.url);
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(page);
      }, slow ? Number(slow[1] ?? 1500) : 0);
      return;
    }
    res.writeHead(404).end();
  });
  const api = createServer((req, res) => {
    // A run's look past the top frame (browserRuns.spec.ts), Stripe's shape:
    // an open shadow root, a frame of the same origin, a frame from another
    // site (localhost isn't 127.0.0.1) and, inside it, a frame of another
    // origin of that site (the web server's port) — below the fold, as
    // Stripe's email is.
    if (req.url === "/agent-frames") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<style>iframe { display: block; width: 420px; height: 160px; border: 2px solid #888; padding: 3px; margin: 6px }</style>
<h1>Frames page</h1>
<div id="host"></div>
<iframe srcdoc="<button onclick='this.textContent=&quot;Inner pressed&quot;'>Inner button</button>"></iframe>
<div style="height: 400px"></div>
<iframe src="${apiOrigin.replace("127.0.0.1", "localhost")}/agent-far"></iframe>
<script>document.getElementById("host").attachShadow({ mode: "open" }).innerHTML = '<input aria-label="Shadow field">';</script>`));
      return;
    }
    if (req.url === "/agent-far") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<style>body { margin: 0 } iframe { display: block; width: 300px; height: 60px; border: 0; margin-top: 4px }</style>
<label>Card email <input></label> <button onclick="this.textContent='Far pressed'">Far button</button>
<iframe src="${webOrigin.replace("127.0.0.1", "localhost")}/agent-near"></iframe>`));
      return;
    }
    if (req.url === "/download/report.txt") {
      res.writeHead(200, { "content-type": "text/plain", "content-disposition": 'attachment; filename="report.txt"' });
      res.end("hello from the api");
      return;
    }
    // What an app of ours is on its page: a frame from another site.
    if (req.url === "/place-frame.html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<style>@keyframes in { from { opacity: 0 } }</style><script>
  setTimeout(() => { document.body.innerHTML = '<h1 style="animation: in 400ms">Said in the frame</h1>'; }, 500);
</script>`));
      return;
    }
    if (req.url === "/frame.html") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<script>parent.postMessage({ xo: typeof window.mafoldHost }, "*")</script>`));
      return;
    }
    // t.me/<name>: sends itself to Telegram as it lands (openApp.spec.ts).
    if (req.url === "/tme") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<script>setTimeout(() => { location = "tg://resolve?domain=durov"; }, 100);</script>`));
      return;
    }
    // A site on a tab of the page (sites.spec.ts): every way out of one.
    if (req.url === "/site") {
      res.writeHead(200, { "content-type": "text/html", "set-cookie": "site=1; Path=/" });
      res.end(html(`
<style>a, button { display: block; width: 300px; height: 40px }</style>
<a id="tab" target="_blank" href="${apiOrigin}/opened">a link</a>
<a id="mail" href="mailto:someone@example.com">mail</a>
<a id="app" href="vscode://file/etc/passwd">another program</a>
<a id="tg" href="tg://resolve?domain=mafold">telegram</a>
<a id="zoom" href="zoommtg://zoom.us/join?confno=1">a program nobody has</a>
<button id="tgPopup" onclick="window.open('tg://resolve?domain=popup')">telegram, in a popup</button>
<a id="file" href="${apiOrigin}/download/report.txt">a file</a>
<button id="popup" onclick="window.__popup = window.open('${apiOrigin}/signin', 'signin', 'width=420,height=420')">sign in</button>
<button id="reserve" onclick="window.__popup = window.open(''); setTimeout(() => { window.__popup.location.href = '${apiOrigin}/signin'; }, 50)">sign in, address later</button>
<script>addEventListener("message", (e) => { window.__said = e.data; });</script>`));
      return;
    }
    // A site an agent uses (browserRuns.spec.ts): something to press, a field,
    // a password field, and more page than fits.
    if (req.url === "/agent-site") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<style>button, input { display: block; width: 300px; height: 40px; margin: 8px }</style>
<h1>Play with me</h1>
<button id="press" onclick="window.__pressed = (window.__pressed || 0) + 1; this.dataset.trusted = String(event.isTrusted)">Press me</button>
<input id="name" aria-label="Your name">
<input id="secret" type="password" aria-label="Password" value="">
<div style="height: 700px"></div>
<button id="far">Far down</button>`));
      return;
    }
    // A page that is slow to answer (`?<ms>` busy at a time, a moment between):
    // what a press does lands late.
    if (req.url?.startsWith("/agent-slow")) {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<style>button, input { display: block; width: 300px; height: 40px; margin: 8px }</style>
<button>Elsewhere</button>
<input id="secret" type="password" aria-label="Password">
<input id="name" aria-label="Your name">
<script>
  const ms = Number(location.search.slice(1));
  const busy = () => { const until = performance.now() + ms; while (performance.now() < until); setTimeout(busy, 5); };
  if (ms) busy();
</script>`));
      return;
    }
    // A site that takes files (browserRuns.spec.ts): an input made on the press
    // and in no page (the Chrome Web Store's way), one behind its label, one
    // that takes many, one in a frame from another site; a button that asks
    // for none.
    if (req.url === "/agent-upload") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<style>button, label, input { display: block; width: 300px; height: 40px; margin: 8px } iframe { width: 340px; height: 80px }</style>
<button onclick="const i = document.createElement('input'); i.type = 'file'; i.onchange = () => took('made', i); i.click()">Browse files</button>
<label>Your photo <input type="file" style="display: none" onchange="took('label', this)"></label>
<input type="file" id="cv" style="position: absolute; width: 1px; height: 1px; clip-path: inset(50%); margin: -1px" onchange="took('clipped', this)"><label for="cv">Your CV</label>
<input type="file" multiple aria-label="Attachments" onchange="took('many', this)">
<button>Nothing here</button>
<iframe src="${apiOrigin.replace("127.0.0.1", "localhost")}/agent-upload-far"></iframe>
<script>
  window.__took = {};
  const took = async (what, i) => { window.__took[what] = await Promise.all([...i.files].map(async (f) => f.name + "=" + (await f.text()))); };
</script>`));
      return;
    }
    if (req.url === "/agent-upload-far") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<input type="file" aria-label="Far file" onchange="this.files[0].text().then((t) => { document.getElementById('said').textContent = 'far got ' + this.files[0].name + '=' + t; })">
<button id="said">nothing yet</button>`));
      return;
    }
    // A form whose fields are named only by their labels (httpbin's, 12-20):
    // wrapped in one, pointed at by one, a select inside one, radios.
    if (req.url === "/agent-form") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<form onsubmit="event.preventDefault(); window.__sent = Object.fromEntries(new FormData(this))">
<p><label>Customer name: <input name="custname"></label></p>
<p><label for="tel">Telephone</label> <input id="tel" name="custtel" type="tel"></p>
<p><span id="mail-said">E-mail address</span> <input name="custemail" aria-labelledby="mail-said"></p>
<p><label>Size <select name="size"><option>Small</option><option>Large</option></select></label></p>
<p><label><input type="radio" name="crust" value="thin"> Thin crust</label> <label><input type="radio" name="crust" value="thick"> Thick crust</label></p>
<p><input name="coupon"></p>
<p><input type="submit" value="Submit order"></p>
</form>`));
      return;
    }
    // Lists and fields with a picker (browserRuns.spec.ts), each of which opens
    // a window of its own; a list in a frame from another site.
    if (req.url === "/agent-lists" || req.url === "/agent-lists-far") {
      const far = req.url.endsWith("-far");
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<style>select, input, button { display: block; width: 300px; height: 36px; margin: 4px } iframe { width: 340px; height: 120px; border: 0 }</style>
${far ? '<select aria-label="Far list"><option>Near</option><option>Far away</option></select>' : `
<a href="#">Size guide</a>
<label>Size <select id="size"><option value="s">Small</option><option value="m" disabled>Medium</option><option value="l">Large</option></select></label>
<input id="day" type="date" aria-label="Day">
<input id="hue" type="color" aria-label="Colour">
<input id="hidden" type="color" style="position: absolute; opacity: 0; width: 1px; height: 1px; padding: 0; margin: 0" tabindex="-1">
<button onclick="document.getElementById('hidden').click()">Pick a colour</button>
<iframe src="${apiOrigin.replace("127.0.0.1", "localhost")}/agent-lists-far"></iframe>`}
<script>
  window.__heard = []; window.__opened = [];
  for (const t of ["mousedown", "input", "change"]) addEventListener(t, (e) => window.__heard.push(t + " " + (e.target.value ?? "")));
  setInterval(() => { for (const e of document.querySelectorAll(":is(select, input):open")) { const n = e.id || "far"; if (!window.__opened.includes(n)) window.__opened.push(n); } }, 10);
</script>`));
      return;
    }
    // A site that opens tabs (browserRuns.spec.ts): a link to a new tab, and
    // a button that opens one by script (the-internet's «Click Here», 12-20).
    if (req.url === "/agent-popup") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<style>a, button { display: block; width: 300px; height: 40px; margin: 8px }</style>
<a href="/agent-site" target="_blank">New tab link</a>
<button onclick="window.open('/agent-form-done')">Open by script</button>
<button onclick="for (let i = 0; i < 12; i++) window.open('/agent-form-done?' + i)">Open twelve</button>`));
      return;
    }
    if (req.url === "/agent-form-done") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<h1>Opened by script</h1>`));
      return;
    }
    // A site that keeps going (siteFreeze.spec.ts): a timer that notes the
    // longest it went without a tick, and a video playing what the timer draws.
    if (req.url === "/busy-site") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`
<h1>Busy</h1>
<canvas id="c" width="32" height="32"></canvas>
<video id="v" muted playsinline></video>
<script>
  window.__ticks = 0; window.__last = Date.now(); window.__maxGap = 0; window.__pauses = 0; window.__events = [];
  const t0 = Date.now();
  for (const [on, name] of [[document, "freeze"], [document, "resume"], [document, "visibilitychange"], [window, "pagehide"], [window, "pageshow"]]) {
    on.addEventListener(name, () => window.__events.push(name + "@" + (Date.now() - t0) + ":" + document.visibilityState));
  }
  const pen = document.getElementById("c").getContext("2d");
  setInterval(() => {
    const now = Date.now();
    window.__maxGap = Math.max(window.__maxGap, now - window.__last);
    window.__last = now;
    window.__ticks += 1;
    pen.fillStyle = window.__ticks % 2 ? "#000" : "#fff";
    pen.fillRect(0, 0, 32, 32);
  }, 50);
  const v = document.getElementById("v");
  v.muted = true;
  v.addEventListener("pause", () => { window.__pauses += 1; });
  v.srcObject = document.getElementById("c").captureStream(20);
  v.play().catch((e) => { window.__playError = String(e); });
</script>`));
      return;
    }
    // A site that says who it is (sitePage.spec.ts), with somewhere to go.
    if (req.url === "/titled" || req.url === "/next") {
      const pixel = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
      const title = req.url === "/titled" ? "The site's own title" : "The next page";
      res.writeHead(200, { "content-type": "text/html" });
      res.end(`<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="icon" href="${pixel}"></head>
<body style="margin:0;font:18px sans-serif;background:#f6f1e7;color:#2a2622"><h1 style="padding:24px">${title}</h1><a id="next" href="${apiOrigin}/next" style="display:block;padding:24px">next page</a></body></html>`);
      return;
    }
    if (req.url === "/signin") {
      res.writeHead(200, { "content-type": "text/html" });
      res.end(html(`<p id="signin">sign in</p><script>window.opener.postMessage("signed in", "*")</script>`));
      return;
    }
    // A checkout's way back, the server's kind (sitePage.spec.ts).
    if (req.url?.startsWith("/redirect?to=")) {
      res.writeHead(302, { location: decodeURIComponent(req.url.slice("/redirect?to=".length)) }).end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(html(`<p id="third">third party</p>`));
  });
  webOrigin = await listen(web);
  apiOrigin = await listen(api);
  return {
    web: webOrigin,
    api: apiOrigin,
    close: async () => {
      await new Promise((r) => web.close(r));
      await new Promise((r) => api.close(r));
    },
  };
}

export interface Launched {
  app: ElectronApplication;
  page: Page;
  dirs: { root: string; userData: string; downloads: string; externalLog: string; mafoldHome: string; fakeState: string };
  external(): string[];
}

/** A data directory that already holds `files` (name → contents) — what a
 *  shell left behind before the one about to start. Pass it on as
 *  `MAFOLD_DESKTOP_USER_DATA`; launch's own directory does not exist until the
 *  shell creates it. */
export function profile(files: Record<string, string>): string {
  const dir = join(mkdtempSync(join(tmpdir(), "mafold-desktop-e2e-profile-")), "user");
  mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body);
  return dir;
}

/** The real web screens (mafold-web test/windowLights/shots.tsx, in `dir`: the
 *  monorepo's dispatch job builds them, this tree alone has none), as the web
 *  origin: `/app?layout=<json>` is one screen. Null without them. */
export async function startShots(dir: string): Promise<{ web: string; close(): Promise<void> } | null> {
  if (!existsSync(join(dir, "index.html")) || !existsSync(join(dir, "harness.js"))) return null;
  const js = readFileSync(join(dir, "harness.js"));
  const page = readFileSync(join(dir, "index.html"));
  const server = createServer((req, res) => {
    if (req.url?.startsWith("/harness.js")) res.writeHead(200, { "content-type": "text/javascript", "cache-control": "max-age=3600" }).end(js);
    else if (req.url?.startsWith("/app")) res.writeHead(200, { "content-type": "text/html" }).end(page);
    else res.writeHead(404).end();
  });
  return { web: await listen(server), close: () => new Promise((r) => server.close(() => r())) };
}

/** 主窗口的那张页面 —— 不是开窗时盖在它上面的加载画面(src/main/cover.ts):
 *  那层也是一个 web contents,Playwright 把它也当一个 page 列出来,还可能排在
 *  前面(`firstWindow()` 会拿到它)。那层的文档是 data: URL,撤掉时就关了;主窗口
 *  的是网页源上的,或者离线页(之前可能先是一张出错页)。还没提交第一份文档时两边
 *  都是空白页,所以等到有一张提交了不是 data: 的文档。 */
export async function mainPage(app: ElectronApplication, timeoutMs = 30_000): Promise<Page> {
  const isMain = (p: Page) => {
    const u = p.url();
    return u !== "" && u !== "about:blank" && !u.startsWith("data:");
  };
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = app.windows().find(isMain);
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`no main window page after ${timeoutMs} ms: ${app.windows().map((p) => p.url().slice(0, 40)).join(", ")}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** 页面里那个跨源 iframe(api 源的 frame.html)。它在自己的渲染进程里,进程起来、
 *  文档提交了才在 frames() 里认得出是 api 源的 —— `#h` 出来时不一定好了:等它。
 *  Windows 的 CI 上这是老毛病(10-24 第一趟就红过 shell.spec 第三方弹窗那条,
 *  scripts/ci/public-desktop/desktop-pr-tests.yml 记着),开窗时多起了盖层那一个
 *  渲染进程以后更常见。 */
export async function apiFrame(page: Page, api: string, timeoutMs = 10_000): Promise<Frame> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const found = page.frames().find((f) => f.url().startsWith(api));
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`no ${api} frame after ${timeoutMs} ms: ${page.frames().map((f) => f.url().slice(0, 40)).join(", ")}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** 只把壳起起来,不等页面(cover.spec.ts 要在页面到之前看窗口);下面的
 *  `launch` 再等主窗口那张页面。 */
export async function start(web: string, api: string, extraEnv: Record<string, string> = {}, extraArgs: string[] = []): Promise<Omit<Launched, "page">> {
  const root = mkdtempSync(join(tmpdir(), "mafold-desktop-e2e-"));
  const dirs = {
    root,
    // The one the shell is pointed at below: its own, or one handed over.
    userData: extraEnv.MAFOLD_DESKTOP_USER_DATA ?? join(root, "user"),
    downloads: mkdtempSync(join(root, "dl-")),
    externalLog: join(root, "external.log"),
    // The daemon manager's world: a temp mafold home, the fake cli, its state.
    mafoldHome: join(root, "mafold-home"),
    fakeState: join(root, "fake-mafold.json"),
  };
  const app = await _electron.launch({
    args: [join(__dirname, ".."), ...(process.platform === "linux" ? ["--no-sandbox"] : []), ...extraArgs],
    // The page's light / dark is the shell's to decide (nativeTheme, the
    // appearance it keeps: ground.spec.ts). Left to its default, Playwright
    // pins every page it drives to light.
    colorScheme: null,
    env: {
      ...process.env,
      MAFOLD_DESKTOP_TEST: "1",
      MAFOLD_DESKTOP_WEB: web,
      MAFOLD_DESKTOP_API: api,
      MAFOLD_DESKTOP_USER_DATA: dirs.userData,
      MAFOLD_DESKTOP_DOWNLOADS: dirs.downloads,
      MAFOLD_DESKTOP_EXTERNAL_LOG: dirs.externalLog,
      MAFOLD_DESKTOP_MAFOLD_HOME: dirs.mafoldHome,
      MAFOLD_DESKTOP_CLI: join(__dirname, "fake-mafold.cjs"),
      MAFOLD_FAKE_STATE: dirs.fakeState,
      MAFOLD_DESKTOP_TEST_CONFIRM: "yes",
      ...extraEnv,
    },
  });
  return {
    app,
    dirs,
    external: () => {
      try {
        return readFileSync(dirs.externalLog, "utf8").trim().split("\n").filter(Boolean);
      } catch {
        return [];
      }
    },
  };
}

/** Windows: the lights the shell draws itself (src/main/shellLights.ts) are a page
 *  of their own, up for as long as the app's page draws none — these fixtures
 *  never do. Not a window, nor the loading picture: tests that count or wait look
 *  past it. Its links' address tells it (shellLightsPlan.ts). */
export const windowPages = (app: ElectronApplication): Page[] => app.windows().filter((p) => !p.url().includes("window-lights.invalid"));

/** 等主窗口的加载画面撤掉(cover.ts:网页 DOM 好了再等一帧;兜底 20 秒)。它在的时候
 *  `app.windows()` 里多一张 data: 页,数「别的窗口」的用例会把它当成别的窗口,
 *  撤的时候它一关,用例就是「Target page… has been closed」(macOS CI 12-02,
 *  deskWindow.spec)。撤不掉不算失败:有的用例本来就不等页面好。 */
async function coverGone(app: ElectronApplication, main: Page, timeoutMs = 25_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const covering = () => windowPages(app).some((p) => p !== main && (p.url() === "" || p.url() === "about:blank" || p.url().startsWith("data:")));
  while (covering() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
}

export async function launch(web: string, api: string, extraEnv: Record<string, string> = {}, extraArgs: string[] = []): Promise<Launched> {
  const s = await start(web, api, extraEnv, extraArgs);
  try {
    const page = await mainPage(s.app);
    await coverGone(s.app, page);
    return { ...s, page };
  } catch (e) {
    await s.app.close();
    throw e;
  }
}
