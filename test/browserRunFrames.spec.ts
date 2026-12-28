// frames.ts: a press in a run's tab goes to the deepest frame from another
// site under it, at that frame's own coordinates.

import { describe, expect, it } from "vitest";

import { frameAt, framePath, scrollIn, type Send } from "../src/main/browserRuns/frames";

interface Frame {
  scroll: [number, number];
  /** What the hit test finds at a point of the document. */
  at: (x: number, y: number) => { name: string; frameId?: string; box?: [number, number] } | null;
}

/** A tab of frames: `undefined` is the top frame, the rest by session. */
function tab(frames: Record<string, Frame>): { send: Send; calls: string[] } {
  const calls: string[] = [];
  const nodes = new Map<number, { name: string; frameId?: string; box?: [number, number] }>();
  const send: Send = async (method, params, session) => {
    calls.push(`${session ?? "top"} ${method}`);
    const f = frames[session ?? "top"];
    if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { pageX: f.scroll[0], pageY: f.scroll[1] } };
    if (method === "DOM.getNodeForLocation") {
      const hit = f.at(params.x as number, params.y as number);
      if (!hit) throw new Error("No node found at given location");
      const id = nodes.size + 1;
      nodes.set(id, hit);
      return { backendNodeId: id };
    }
    const n = nodes.get(params.backendNodeId as number)!;
    if (method === "DOM.describeNode") return { node: { nodeName: n.name, frameId: n.frameId } };
    if (method === "DOM.getBoxModel") return { model: { content: [n.box![0], n.box![1], 0, 0, 0, 0, 0, 0] } };
    throw new Error(method);
  };
  return { send, calls };
}

describe("where a press lands", () => {
  // Stripe's shape: the page ▸ an iframe from another site (scrolled 500) ▸
  // one more, whose field the press is for.
  const stripe = tab({
    top: { scroll: [0, 0], at: (x, y) => (x >= 100 && y >= 100 ? { name: "IFRAME", frameId: "B", box: [100, 100] } : { name: "DIV" }) },
    b: { scroll: [0, 500], at: (_x, y) => (y >= 600 ? { name: "IFRAME", frameId: "C", box: [0, 100] } : { name: "DIV" }) },
    c: { scroll: [0, 0], at: () => ({ name: "INPUT" }) },
  });
  const sessions = new Map([
    ["B", "b"],
    ["C", "c"],
  ]);

  it("goes to the deepest frame from another site, in its own coordinates", async () => {
    expect(await frameAt(stripe.send, sessions, 150, 225)).toEqual({ session: "c", x: 50, y: 25 });
  });

  it("stays in the top frame off the iframes", async () => {
    expect(await frameAt(stripe.send, sessions, 50, 50)).toEqual({ x: 50, y: 50 });
  });

  it("stays in a frame whose iframe is of the same site (no session: the renderer sends it on)", async () => {
    expect(await frameAt(stripe.send, new Map([["B", "b"]]), 150, 225)).toEqual({ session: "b", x: 50, y: 125 });
  });

  it("stays where it got to when a step can't say", async () => {
    const empty = tab({ top: { scroll: [0, 0], at: () => null } });
    expect(await frameAt(empty.send, sessions, 10, 10)).toEqual({ x: 10, y: 10 });
  });

  it("hit-tests the document: the frame's scroll is added", async () => {
    const seen: number[] = [];
    const scrolled = tab({
      top: {
        scroll: [0, 300],
        at: (_x, y) => {
          seen.push(y);
          return { name: "DIV" };
        },
      },
    });
    await frameAt(scrolled.send, sessions, 10, 10);
    expect(seen).toEqual([310]);
  });
});

describe("a wheel over frames from other sites", () => {
  /** Each frame's session ⇒ how far its script says it moved. */
  function frames(moved: Record<string, number>) {
    const ran: string[] = [];
    const send: Send = async (method, _params, session) => {
      if (method === "Page.getFrameTree") return { frameTree: { frame: { id: `F-${session}` } } };
      if (method === "Page.createIsolatedWorld") return { executionContextId: 7 };
      if (method === "Runtime.evaluate") {
        ran.push(session!);
        return { result: { value: { x: 0, y: moved[session!] ?? 0 } } };
      }
      throw new Error(method);
    };
    return { send, ran };
  }
  const path = [{ x: 150, y: 225 }, { session: "b", x: 50, y: 125 }, { session: "c", x: 50, y: 25 }];

  it("scrolls the deepest frame that can move", async () => {
    const f = frames({ c: 100 });
    expect(await scrollIn(f.send, path, 0, 100)).toBe(true);
    expect(f.ran).toEqual(["c"]);
  });

  it("chains out to the frame around it when that one is at its end", async () => {
    const f = frames({ c: 0, b: 100 });
    expect(await scrollIn(f.send, path, 0, 100)).toBe(true);
    expect(f.ran).toEqual(["c", "b"]);
  });

  it("leaves the top frame to a real wheel", async () => {
    const f = frames({});
    expect(await scrollIn(f.send, path, 0, 100)).toBe(false);
    expect(f.ran).toEqual(["c", "b"]);
  });

  it("finds the frames on the way: the top frame first", async () => {
    const stripe = tab({
      top: { scroll: [0, 0], at: (x, y) => (x >= 100 && y >= 100 ? { name: "IFRAME", frameId: "B", box: [100, 100] } : { name: "DIV" }) },
      b: { scroll: [0, 500], at: () => ({ name: "DIV" }) },
    });
    expect(await framePath(stripe.send, new Map([["B", "b"]]), 150, 225)).toEqual([{ x: 150, y: 225 }, { session: "b", x: 50, y: 125 }]);
  });
});
