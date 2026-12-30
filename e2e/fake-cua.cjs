#!/usr/bin/env node
// A stand-in for the computer runs' driver (Cua Driver 0.85.0), answering on
// its socket in its own shapes (taken from the real one's answers): one app,
// "Notepad", with one window, a field, a button and a password field. What it
// was asked for goes to FAKE_CUA_LOG's stand-in, `<CUA_DRIVER_RS_HOME>/calls.jsonl`.
const { appendFileSync, existsSync } = require("node:fs");
const { createServer } = require("node:net");
const { join } = require("node:path");

const args = process.argv.slice(2);
const socket = args[args.indexOf("--socket") + 1];
const home = process.env.CUA_DRIVER_RS_HOME;
const calls = join(home, "calls.jsonl");
const JPEG = "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAA//EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AN//Z";
// Which program answers: one line for each that started.
appendFileSync(join(home, "programs.txt"), `${process.pid}\n`);
let typed = "";
let opened = false;
let snap = 0;

const ok = (data, content = [{ type: "text", text: "ok" }]) => ({ ok: true, result: { content, structuredContent: data } });
const no = (text, data) => ({ ok: true, result: { content: [{ type: "text", text }], isError: true, structuredContent: data } });
// The hidden screen (`agent_display`), but where a test put the file
// "no-screens": as on a macOS that has none to give.
const screens = () => !existsSync(join(home, "no-screens"));
// Who is in front: Notepad with the file "in-notepad", until another is put there.
let front = 0;
// "up-notepad": brought to the front by the person since.
const inFront = (pid) => (existsSync(join(home, "up-notepad")) ? pid === 4242 : front ? front === pid : pid === 4242 && existsSync(join(home, "in-notepad")));
const frames = new Map();
const framed = (w) => ({ ...w, bounds: frames.get(w.window_id) ?? w.bounds });
const WINDOW = { app_name: "Notepad", bounds: { x: 10, y: 40, width: 400, height: 300 }, is_on_screen: true, pid: 4242, title: "Untitled", window_id: 77, z_index: 3 };

function answer(name, a) {
  switch (name) {
    case "check_permissions":
      // Off until a test puts the file there.
      return ok({ accessibility: !existsSync(join(home, "need-access")), screen_recording: !existsSync(join(home, "need-screen")) });
    case "list_apps":
      return ok({
        apps: [
          { name: "Notepad", bundle_id: "org.example.Notepad", running: true, pid: 4242, active: inFront(4242) },
          { name: "Terminal", bundle_id: "com.apple.Terminal", running: true, pid: 4343, active: front === 4343 && !existsSync(join(home, "up-notepad")) },
          { name: "1Password", bundle_id: "com.1password.1password", running: true, pid: 4444 },
          { name: "Sketcher", bundle_id: "org.example.Sketcher", running: opened, pid: opened ? 4545 : 0 },
          { name: "launchd", bundle_id: null, running: true, pid: 1 },
        ],
      });
    case "launch_app":
      if (a.bundle_id === "org.example.Sketcher") {
        opened = true;
        return ok({ pid: 4545, bundle_id: a.bundle_id, windows: [{ ...WINDOW, pid: 4545 }] });
      }
      return ok({ pid: a.bundle_id === "com.apple.Terminal" ? 4343 : 4242, bundle_id: a.bundle_id, windows: [WINDOW] });
    case "list_windows":
      // The person's screen, all apps: Notepad over Terminal.
      if (a.pid === undefined) return ok({ windows: [framed(WINDOW), ...(existsSync(join(home, "alone")) ? [] : [{ ...WINDOW, app_name: "Terminal", pid: 4343, window_id: 80, z_index: 2 }])] });
      return ok({ windows: [framed({ ...WINDOW, pid: a.pid, window_id: a.pid === 4545 ? 79 : 77 }), { ...WINDOW, window_id: 78, bounds: { x: 0, y: 0, width: 1, height: 1 } }] });
    case "get_window_state": {
      const data = { window_id: 77, pid: a.pid };
      const content = [{ type: "text", text: "ok" }];
      // On another desktop, a part of it past the screen's edge: no picture.
      const cut = existsSync(join(home, "cut-window"));
      if (cut && a.include_accessibility_tree === false) return no("No content produced (neither AX tree nor screenshot succeeded)", {});
      if (a.include_screenshot !== false && !cut) {
        content.push({ type: "image", data: JPEG, mimeType: "image/jpeg" });
        Object.assign(data, { screenshot_width: 800, screenshot_height: 600 });
      }
      if (a.include_accessibility_tree !== false) {
        snap += 1;
        // Where things are on the screen, wherever the window is now.
        const { x, y } = framed(WINDOW).bounds;
        const token = (i) => `s${String(snap).padStart(8, "0")}:${i}`;
        const secret = existsSync(join(home, "password-window"));
        const elements = [
          { element_index: 0, element_token: token(0), role: "AXTextArea", label: typed || "Body", title: "Body", value: typed },
          { element_index: 1, element_token: token(1), role: "AXButton", label: "Save", frame: { x: x + 10, y: y + 10, w: 60, h: 20 } },
          { element_index: 3, element_token: token(3), role: "AXButton", label: "Send", frame: { x: x + 320, y: y + 260, w: 60, h: 30 } },
          ...(secret ? [{ element_index: 2, element_token: token(2), role: "AXTextField", subrole: "AXSecureTextField", label: "hunter2", title: "Password", value: "hunter2" }] : []),
        ];
        // As the real one: the text alone, unless the call asks for the list.
        const format = a.tree_format ?? "markdown";
        if (format !== "markdown") data.elements = existsSync(join(home, "nameless")) ? [] : elements;
        if (format !== "elements") data.tree_markdown = `- [0] AXTextArea "Body" = "${typed}"\n- [1] AXButton "Save"\n- [3] AXButton "Send"${secret ? '\n- [2] AXTextField "Password" = "hunter2"' : ""}`;
      }
      return ok(data, content);
    }
    case "agent_display":
      if (!screens()) return { ok: false, error: `Unknown tool: ${name}`, exit_code: 64 };
      return ok(a.action === "create" ? { display_id: 9, x: 1512, y: 0, width: a.width, height: a.height } : { display_id: 9 });
    case "set_window_frame":
      if (existsSync(join(home, "full-screen"))) return no("set_window_frame: the window can't be moved", {});
      frames.set(a.window_id, { x: a.x, y: a.y, width: a.width, height: a.height });
      return ok({ effect: "confirmed" });
    case "bring_to_front":
      front = a.pid;
      return ok({ activated: true });
    case "type_text":
      typed += a.text;
      return ok({ effect: "confirmed" });
    case "click":
      if (a.x !== undefined && existsSync(join(home, "cut-window"))) return no("window_id 77's capture does not match its frame", { code: "px_frame_mismatch", window_id: 77 });
      if (a.delivery_mode !== "foreground" && a.x > 700) return no("Background delivery is not available.", { code: "background_unavailable", escalation: { recommended: "foreground" } });
      return ok({ effect: "unverifiable" });
    case "end_session":
      return ok({});
    case "press_key":
    case "hotkey":
    case "scroll":
    case "set_value":
      return ok({ effect: "confirmed" });
    default:
      return { ok: false, error: `Unknown tool: ${name}`, exit_code: 64 };
  }
}

createServer((s) => {
  let buf = "";
  s.on("error", () => {});
  s.on("data", (d) => {
    buf += d;
    const nl = buf.indexOf("\n");
    if (nl < 0) return;
    const req = JSON.parse(buf.slice(0, nl));
    appendFileSync(calls, `${JSON.stringify({ ...req.args, name: req.name })}\n`);
    // "slow-<tool>": under way for as long as the test looks.
    if (existsSync(join(home, `slow-${req.name}-${req.args.window_id ?? req.args.pid}`))) return;
    s.write(`${JSON.stringify(answer(req.name, req.args))}\n`);
  });
}).listen(socket);
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
