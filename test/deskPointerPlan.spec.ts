import { describe, expect, it } from "vitest";

import { layerDisplay, pointerAnswer, pointerPoints, windowAt, type DropWindow } from "../src/main/deskPointerPlan";

const main: DropWindow = { id: "main", rect: { x: 100, y: 100, width: 1240, height: 820 }, zoom: 1.25, focusedAt: 10 };
const desk: DropWindow = { id: "mafold-desk", rect: { x: 900, y: 300, width: 1100, height: 760 }, zoom: 1.25, focusedAt: 20 };
const desk1: DropWindow = { id: "mafold-desk:1", rect: { x: 2000, y: 100, width: 800, height: 600 }, zoom: 1, focusedAt: 0 };

describe("deskPointer", () => {
  it("a pointer event's screenX / screenY are the screen's points, whatever the page's zoom", () => {
    expect(pointerPoints(400, 200)).toEqual({ x: 400, y: 200 });
  });
  it("finds the window under the point; where they overlap, the one used last", () => {
    expect(windowAt({ x: 200, y: 200 }, [main, desk, desk1])?.id).toBe("main");
    // In both the main window and the kept Desk: the Desk had the keyboard last.
    expect(windowAt({ x: 1000, y: 400 }, [main, desk, desk1])?.id).toBe("mafold-desk");
    expect(windowAt({ x: 1000, y: 400 }, [{ ...main, focusedAt: 30 }, desk])?.id).toBe("main");
    expect(windowAt({ x: 2100, y: 150 }, [main, desk, desk1])?.id).toBe("mafold-desk:1");
    // Edges: the left / top one is in, the right / bottom one out.
    expect(windowAt({ x: 100, y: 100 }, [main])?.id).toBe("main");
    expect(windowAt({ x: 1340, y: 500 }, [main])).toBeNull();
    expect(windowAt({ x: 50, y: 50 }, [main, desk, desk1])).toBeNull();
    expect(windowAt({ x: 50, y: 50 }, [])).toBeNull();
  });
  it("says where, in that window's page and in the drag layer's, in their CSS px", () => {
    const layer = { rect: { x: 0, y: 0, width: 2880, height: 1800 }, zoom: 1.25 };
    expect(pointerAnswer({ x: 350, y: 225 }, [main, desk], layer)).toEqual({ over: "main", x: 200, y: 100, lx: 280, ly: 180, sx: 350, sy: 225 });
    expect(pointerAnswer({ x: 2400, y: 400 }, [main, desk, desk1], { rect: { x: 1920, y: 0, width: 1920, height: 1080 }, zoom: 1 })).toEqual({
      over: "mafold-desk:1",
      x: 400,
      y: 300,
      lx: 480,
      ly: 400,
      sx: 2400,
      sy: 400,
    });
    expect(pointerAnswer({ x: 10, y: 10 }, [main], layer)).toEqual({ over: null, x: 0, y: 0, lx: 8, ly: 8, sx: 10, sy: 10 });
  });
  it("lays the drag layer over the display the pointer is on, or the nearest", () => {
    const displays = [
      { x: 0, y: 0, width: 1440, height: 900 },
      { x: 1440, y: -200, width: 1920, height: 1080 },
    ];
    expect(layerDisplay({ x: 300, y: 300 }, displays)).toBe(displays[0]);
    expect(layerDisplay({ x: 1500, y: -100 }, displays)).toBe(displays[1]);
    // Past the right edge of the second: still the second.
    expect(layerDisplay({ x: 4000, y: 100 }, displays)).toBe(displays[1]);
    // Below the first, left of the second: the first is nearer.
    expect(layerDisplay({ x: 1000, y: 1000 }, displays)).toBe(displays[0]);
  });
});
