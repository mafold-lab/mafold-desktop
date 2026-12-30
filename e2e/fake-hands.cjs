// A stand-in for native/hands.m: `globalThis.__hand(kind, pid, esc)` is the
// person's hand on an app ("front": one came to the front), `globalThis.__words` what the picture says, and
// `globalThis.__picture` the window's, where the driver has none.
module.exports = {
  watch(cb) {
    globalThis.__hand = cb ?? undefined;
    return !!cb;
  },
  read: async () => globalThis.__words ?? "",
  picture: async (window, side) => (globalThis.__picture ? { ...globalThis.__picture, w: side, asked: window } : null),
};
