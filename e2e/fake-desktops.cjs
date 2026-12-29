// A stand-in for native/desktops.m: desktop [n] is number 100 + n, on a screen
// at x = 1512 n while it has one, and a window is where the driver last put it
// (fake-cua.cjs). What was asked is in `globalThis.__desktops`.
const { existsSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const did = (globalThis.__desktops = []);
const calls = join(process.env.MAFOLD_DESKTOP_USER_DATA, "computer-driver", "calls.jsonl");
const at = (id) => {
  const put = !existsSync(calls) ? [] : readFileSync(calls, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((c) => c.name === "set_window_frame" && c.window_id === id);
  const n = put.length ? Math.floor(put.at(-1).x / 1512) : 0;
  return n ? 100 + n : 1;
};
module.exports = {
  open: async (n, name, w, h) => (did.push(`open ${name}`), { desktop: 100 + n, x: 1512 * n, y: 0, w, h, how: "" }),
  shut: async (n) => void did.push(`shut ${n}`),
  remove: (ids) => (did.push(`remove ${ids}`), { gone: ids.length, how: "" }),
  spaces: (ids) => ids.map((id) => [at(id)]),
  showing: () => [1],
  idle: () => 60_000,
};
