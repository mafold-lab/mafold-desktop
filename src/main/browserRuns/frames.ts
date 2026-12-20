// Where a press in a run's tab lands, frame by frame. A tab the person isn't
// looking at is held under `pointer-events: none` / `inert` by the page
// (AppPage.tsx `heldLook`), and a press dispatched to the tab's top frame
// then stops at an `<iframe>` from another site: the iframe element gets it,
// never the page inside (Stripe's card field, 12-20). A press sent to that
// frame's own DevTools target, at its own coordinates, gets in — so a press
// goes to the deepest frame of another site under the point (tabs.ts keeps
// a session for each: auto-attach, flattened). Typing needs nothing: the
// press moved the keyboard there. A wheel doesn't get in either way: an
// iframe of a held tab scrolls by no wheel at all (the rig, every route —
// opacity 0 alone does it). So a wheel over a frame from another site
// scrolls by script (`scrollIn`): the scroller under the point in the
// deepest frame, and on out through the frames around it while one is at
// its end, as a wheel chains. The site sees the scroll, not a wheel.

/** One DevTools command, in the tab's top frame or in a frame's session. */
export type Send = (method: string, params: Record<string, unknown>, session?: string) => Promise<unknown>;

/** A point in one frame: `session` undefined is the tab's top frame. */
export interface FramePoint {
  session?: string;
  x: number;
  y: number;
}

/** Frames inside frames, at most: past it the press stays where it got to. */
const MAX_DEPTH = 8;

interface Metrics {
  cssVisualViewport?: { pageX?: number; pageY?: number };
}
interface Described {
  node?: { nodeName?: string; frameId?: string };
}
interface BoxModel {
  model?: { content?: number[] };
}

/** The frame under (`x`, `y`) of the top frame, and the point in it.
 *  `frames`: a frame's id ⇒ its session (an iframe's target id is its frame
 *  id). Any step that can't say leaves the press in the frame it got to. */
export async function frameAt(send: Send, frames: ReadonlyMap<string, string>, x: number, y: number): Promise<FramePoint> {
  const path = await framePath(send, frames, x, y);
  return path[path.length - 1];
}

/** Each frame from another site the point passes through, the top frame
 *  first, with the point in each. */
export async function framePath(send: Send, frames: ReadonlyMap<string, string>, x: number, y: number): Promise<FramePoint[]> {
  let at: FramePoint = { x, y };
  const path = [at];
  const done = () => path;
  for (let depth = 0; depth < MAX_DEPTH; depth++) {
    try {
      // The hit test takes the document's coordinates; the press, the viewport's.
      const m = (await send("Page.getLayoutMetrics", {}, at.session)) as Metrics;
      const sx = m.cssVisualViewport?.pageX ?? 0;
      const sy = m.cssVisualViewport?.pageY ?? 0;
      const hit = (await send("DOM.getNodeForLocation", { x: Math.round(at.x + sx), y: Math.round(at.y + sy), includeUserAgentShadowDOM: true }, at.session)) as { backendNodeId?: number };
      if (typeof hit.backendNodeId !== "number") return done();
      const { node } = (await send("DOM.describeNode", { backendNodeId: hit.backendNodeId }, at.session)) as Described;
      if (node?.nodeName !== "IFRAME" && node?.nodeName !== "FRAME") return done();
      // A frame of the same site has no session: the renderer sends it on itself.
      const session = node.frameId ? frames.get(node.frameId) : undefined;
      if (!session) return done();
      const { model } = (await send("DOM.getBoxModel", { backendNodeId: hit.backendNodeId }, at.session)) as BoxModel;
      const content = model?.content;
      if (!content || content.length < 2) return done();
      at = { session, x: at.x - content[0], y: at.y - content[1] };
      path.push(at);
    } catch {
      return done();
    }
  }
  return done();
}

/** The scripts' world in a frame (pageApi.ts's top-frame world is 1997). */
const WORLD_NAME = "mafold-browser-run";

/** Scroll by (`dx`, `dy`) at a point of this frame, as a wheel would: the
 *  nearest thing under it that can still move that way, out through shadow
 *  roots and frames of the same site to the document. How far it moved. */
export const scrollScript = (x: number, y: number, dx: number, dy: number): string => `(() => {
  const dx = ${dx}, dy = ${dy};
  let doc = document, x = ${x}, y = ${y}, el = doc.elementFromPoint(x, y);
  // A frame of the same site is this frame's to reach into.
  while (el && (el.tagName === "IFRAME" || el.tagName === "FRAME")) {
    let inner = null;
    try { inner = el.contentDocument; } catch {}
    if (!inner) break;
    const r = el.getBoundingClientRect();
    x -= r.left + el.clientLeft; y -= r.top + el.clientTop;
    doc = inner; el = inner.elementFromPoint(x, y);
  }
  const can = (e, root) => {
    if (e === root) return true;
    const s = getComputedStyle(e);
    const ok = (o) => o === "auto" || o === "scroll" || o === "overlay";
    return (dy && ok(s.overflowY) && e.scrollHeight > e.clientHeight) || (dx && ok(s.overflowX) && e.scrollWidth > e.clientWidth);
  };
  for (;;) {
    const root = doc.scrollingElement || doc.documentElement;
    for (let e = el || root; e; ) {
      if (e.nodeType === 1 && can(e, root)) {
        const l = e.scrollLeft, t = e.scrollTop;
        e.scrollBy({ left: dx, top: dy, behavior: "instant" });
        if (e.scrollLeft !== l || e.scrollTop !== t) return { x: e.scrollLeft - l, y: e.scrollTop - t };
      }
      if (e === root) break;
      e = e.parentElement || (e.getRootNode && e.getRootNode().host) || root;
    }
    let owner = null;
    try { owner = doc.defaultView && doc.defaultView.frameElement; } catch {}
    if (!owner) return { x: 0, y: 0 };
    doc = owner.ownerDocument; el = owner;
  }
})()`;

/** A wheel over frames from other sites (`path`, framePath's), scrolled by
 *  script from the deepest frame out; the top frame is left to a real wheel.
 *  Whether anything moved. */
export async function scrollIn(send: Send, path: readonly FramePoint[], dx: number, dy: number): Promise<boolean> {
  for (let i = path.length - 1; i >= 1; i--) {
    const at = path[i];
    try {
      const { frameTree } = (await send("Page.getFrameTree", {}, at.session)) as { frameTree?: { frame?: { id?: string } } };
      const frameId = frameTree?.frame?.id;
      if (!frameId) continue;
      const { executionContextId } = (await send("Page.createIsolatedWorld", { frameId, worldName: WORLD_NAME }, at.session)) as { executionContextId?: number };
      if (typeof executionContextId !== "number") continue;
      const answer = (await send("Runtime.evaluate", { expression: scrollScript(Math.round(at.x), Math.round(at.y), dx, dy), contextId: executionContextId, returnByValue: true }, at.session)) as {
        result?: { value?: { x?: number; y?: number } };
      };
      const moved = answer.result?.value;
      if (moved && (moved.x || moved.y)) return true;
    } catch {
      // A frame that can't say: the next one out tries.
    }
  }
  return false;
}
