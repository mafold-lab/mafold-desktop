// A stand-in for native/hands.m: `globalThis.__hand(kind, pid, esc)` is the
// person's hand on an app, and `globalThis.__words` what the picture says.
module.exports = {
  watch(cb) {
    globalThis.__hand = cb ?? undefined;
    return !!cb;
  },
  read: async () => globalThis.__words ?? "",
};
