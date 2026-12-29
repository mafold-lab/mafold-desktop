// A run's press never opens a list or a picker of the system's (ops 12-28
// 「即使desk在后台 依旧会冒出来」). A `<select>`'s list, a date's calendar and a
// colour's palette aren't drawn in the page: each is a window of its own — on
// a Mac a `<select>`'s is the system's menu — so it came up over whatever the
// person was doing, the tab out of sight or not, and nothing a program has
// reaches into it. So in every frame of a tab a run works in, the press and
// the keys that would open one are stopped before Chromium acts on them; the
// page's own scripts still hear them. The keyboard's way of picking stays
// (↑ ↓ Home End, as Windows does it), and `tab.select` / `tab.fill` set the
// thing (pageApi.ts). While the tab is the person's, everything opens.
//
// Not reached: a page that opens its own by script (`showPicker()`), which a
// script in a world of its own can't stop.

/** The world the listeners are in, in each frame. */
export const PICKERS_WORLD = "mafold-run-pickers";

/** A `<select>` whose list is a window: one line, one pick, and not one the
 *  page draws itself (`appearance: base-select`). A function, as source. */
export const MENU_JS = `((e) => e.tagName === "SELECT" && !e.multiple && e.size <= 1 && getComputedStyle(e).appearance !== "base-select")`;
/** An `<input>` whose picker is a window. */
export const PICKER_TYPES = ["date", "month", "week", "time", "datetime-local", "color"] as const;

/** Run in every frame: listens once, and stops or lets through as told. */
export const pickersScript = (stop: boolean): string => `(() => {
  const had = globalThis.__mfPickers;
  if (had) { had.stop = ${stop}; return; }
  if (!${stop}) return;
  const state = (globalThis.__mfPickers = { stop: true });
  const menu = ${MENU_JS}, types = ${JSON.stringify(PICKER_TYPES)};
  const under = (e, is) => state.stop && e.composedPath().find((n) => n.nodeType === 1 && is(n));
  const picker = (n) => n.tagName === "INPUT" && types.includes(n.type);
  const step = (list, key) => {
    const can = [...list.options].filter((o) => !o.disabled && !(o.parentElement.tagName === "OPTGROUP" && o.parentElement.disabled));
    const at = list.options[list.selectedIndex], i = at ? list.selectedIndex : -1;
    const to = key === "Home" ? can[0] : key === "End" ? can[can.length - 1] : key === "ArrowDown" ? can.find((o) => o.index > i) : can.filter((o) => o.index < i).pop();
    if (!to || to === at) return;
    to.selected = true;
    for (const t of ["input", "change"]) list.dispatchEvent(new Event(t, { bubbles: true, composed: true }));
  };
  addEventListener("mousedown", (e) => {
    const list = e.button === 0 && under(e, menu);
    if (!list) return;
    e.preventDefault();
    list.focus({ preventScroll: true });
  }, true);
  // A page's button that presses a hidden one (\`input.click()\`) is a click too.
  addEventListener("click", (e) => { if (under(e, picker)) e.preventDefault(); }, true);
  addEventListener("keydown", (e) => {
    const list = under(e, menu);
    if (list) {
      const moves = ["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key);
      if (!moves && ![" ", "Enter", "F4"].includes(e.key)) return;
      e.preventDefault();
      if (moves && !e.altKey) step(list, e.key);
    } else if (([" ", "F4"].includes(e.key) || (e.altKey && e.key.startsWith("Arrow"))) && under(e, picker)) e.preventDefault();
  }, true);
})()`;
