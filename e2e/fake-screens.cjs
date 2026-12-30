// A stand-in for native/screens.m: screen n lies at x = 1512 n while it is
// there. What was asked is in `globalThis.__screens`, and `globalThis.__keyed`
// says how long ago the person pressed ⌘.
const did = (globalThis.__screens = []);
const up = new Set();
const at = (n, w = 1512, h = 900) => ({ id: 90 + n, x: 1512 * n, y: 0, w, h });
module.exports = {
  open: async (n, name, w, h) => (did.push(`open ${n}`), up.add(n), at(n)),
  shut: async (n) => (up.delete(n), void did.push(`shut ${n}`)),
  at: (n) => (up.has(n) ? at(n) : null),
  keyed: () => globalThis.__keyed ?? 1e9,
};
