import { describe, expect, it } from "vitest";

import { cpuBetween, dayOf, dayOfFile, dayStart, gpuBetween, parseAgx, prunePlan, readPerfPageState, summarizeTrace, readPerfSend } from "../src/main/perfLogPlan";

describe("days", () => {
  it("names a file by the local day and reads it back", () => {
    const at = new Date(2026, 11, 9, 0, 30).getTime();
    expect(dayOf(at)).toBe("2026-12-09");
    expect(dayStart("2026-12-09")).toBe(new Date(2026, 11, 9).getTime());
    expect(dayOfFile("2026-12-09.jsonl")).toBe("2026-12-09");
    expect(dayOfFile("2026-12-08.jsonl.gz")).toBe("2026-12-08");
    expect(dayOfFile("on.json")).toBeNull();
    expect(dayOfFile("2026-12-08.jsonl.tmp")).toBeNull();
  });
});

describe("prunePlan", () => {
  const f = (name: string, mb = 1) => ({ name, bytes: mb * 1024 * 1024 });

  it("keeps the last seven days, today counting", () => {
    const files = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09"].map((d) =>
      f(d === "2026-12-09" ? `${d}.jsonl` : `${d}.jsonl.gz`),
    );
    expect(prunePlan([...files, f("on.json")], "2026-12-09").sort()).toEqual(["2026-12-01.jsonl.gz", "2026-12-02.jsonl.gz"]);
  });

  it("past the cap, the oldest go first and today never", () => {
    const files = [f("2026-12-07.jsonl.gz", 400), f("2026-12-08.jsonl.gz", 400), f("2026-12-09.jsonl", 300)];
    expect(prunePlan(files, "2026-12-09", 7, 1000 * 1024 * 1024)).toEqual(["2026-12-07.jsonl.gz"]);
    expect(prunePlan(files, "2026-12-09", 7, 200 * 1024 * 1024).sort()).toEqual(["2026-12-07.jsonl.gz", "2026-12-08.jsonl.gz"]);
  });
});

describe("cpuBetween", () => {
  it("is percent of one core from the process's own CPU time", () => {
    expect(cpuBetween({ cum: 10, at: 1000 }, 10.75, 2000)).toBe(75);
    expect(cpuBetween({ cum: 10, at: 1000 }, 12.5, 2000)).toBe(250);
    expect(cpuBetween(undefined, 10, 2000)).toBeNull();
    expect(cpuBetween({ cum: 10, at: 2000 }, 11, 2000)).toBeNull();
    expect(cpuBetween({ cum: 10, at: 1000 }, undefined, 2000)).toBeNull();
  });
});

describe("summarizeTrace", () => {
  const X = (pid: number, tid: number, name: string, ts: number, dur: number, data?: Record<string, unknown>) => ({ pid, tid, ph: "X", name, ts, dur, args: data ? { data } : {} });
  const M = (pid: number, tid: number, name: string) => ({ pid, tid, ph: "M", name: "thread_name", args: { name } });

  it("sums each process: frames, paints, layouts, its threads' time, its scripts", () => {
    const events = [
      M(10, 1, "CrRendererMain"),
      M(10, 2, "Compositor"),
      // Two outer tasks on the main thread, one nested inside the first.
      X(10, 1, "ThreadControllerImpl::RunTask", 0, 10_000),
      X(10, 1, "ThreadControllerImpl::RunTask", 2_000, 3_000),
      X(10, 1, "ThreadControllerImpl::RunTask", 20_000, 5_000),
      X(10, 2, "ThreadControllerImpl::RunTask", 0, 1_000),
      X(10, 1, "FunctionCall", 1_000, 4_000, { functionName: "tick", url: "https://cards.mafold.com/c/clock.js?v=2", lineNumber: 41 }),
      X(10, 1, "FunctionCall", 21_000, 2_000, { functionName: "tick", url: "https://cards.mafold.com/c/clock.js?v=2", lineNumber: 41 }),
      X(10, 1, "FunctionCall", 22_000, 500, { functionName: "", url: "" }),
      X(10, 1, "FireAnimationFrame", 1_000, 100, { id: 3 }),
      X(10, 1, "TimerFire", 21_000, 100, { timerId: 9 }),
      X(10, 1, "UpdateLayoutTree", 6_000, 1_500),
      X(10, 1, "Layout", 8_000, 2_500),
      X(10, 1, "Paint", 9_000, 300, { clip: [0, 0, 1056, 0, 1056, 4900, 0, 4900] }),
      X(10, 1, "Paint", 9_400, 100, { clip: [10, 10, 30, 10, 30, 40, 10, 40] }),
      { pid: 10, tid: 2, ph: "I", name: "DrawFrame", ts: 9_800 },
      { pid: 10, tid: 2, ph: "I", name: "BeginFrame", ts: 9_000 },
      { pid: 10, tid: 1, ph: "b", name: "Animation", ts: 100, args: { data: { name: "mf-rim-turn" } } },
      // A process that did nothing is left out.
      M(11, 1, "CrRendererMain"),
    ];
    const { secs, procs } = summarizeTrace({ traceEvents: events }, (pid) => (pid === 10 ? "page" : `pid:${pid}`));
    expect(secs).toBe(0);
    expect(procs).toHaveLength(1);
    const p = procs[0];
    expect(p).toMatchObject({
      pid: 10,
      l: "page",
      frames: 1,
      beginFrames: 1,
      paints: 2,
      paintPx: 1056 * 4900 + 20 * 30,
      bigPaints: ["1056x4900", "20x30"],
      styles: 1,
      styleMs: 1.5,
      layouts: 1,
      layoutMs: 2.5,
      raf: 1,
      timers: 1,
      anims: ["mf-rim-turn"],
    });
    expect(p.busyMs).toEqual({ CrRendererMain: 15, Compositor: 1 });
    expect(p.scripts[0]).toEqual({ f: "tick @ cards.mafold.com/clock.js:42", ms: 6, n: 2 });
    expect(p.scripts[1]).toEqual({ f: "(anonymous)", ms: 0.5, n: 1 });
  });

  it("reads a bare array and says how long it covered", () => {
    const { secs } = summarizeTrace([X(1, 1, "RunTask", 1_000_000, 0), X(1, 1, "RunTask", 3_000_000, 500_000)], () => "main");
    expect(secs).toBe(2.5);
    expect(summarizeTrace(null, () => "x")).toEqual({ secs: 0, procs: [] });
  });
});

describe("GPU time", () => {
  it("reads ioreg's AGX clients per process and turns two readings into percent", () => {
    const text = [
      '+-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x1>',
      '    "IOUserClientCreator" = "pid 354, Mafold Helper (GPU)"',
      '    "AppUsage" = ({"API"="Metal","accumulatedGPUTime"=1000000000},{"API"="Metal","accumulatedGPUTime"=500000000})',
      '+-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x2>',
      '    "IOUserClientCreator" = "pid 354, Mafold Helper (GPU)"',
      '    "AppUsage" = ({"API"="Metal","accumulatedGPUTime"=250000000})',
      '+-o AGXDeviceUserClient  <class AGXDeviceUserClient, id 0x3>',
      '    "IOUserClientCreator" = "pid 160, WindowServer"',
      '    "AppUsage" = ({"API"="Metal","accumulatedGPUTime"=9000})',
    ].join("\n");
    const by = parseAgx(text);
    expect(by.get(354)).toEqual({ name: "Mafold Helper (GPU)", ns: 1_750_000_000 });
    expect(by.get(160)).toEqual({ name: "WindowServer", ns: 9000 });
    expect(gpuBetween(1_000_000_000, 6_000_000_000, 15_000)).toBe(33.3);
    expect(gpuBetween(undefined, 1, 15_000)).toBeNull();
    expect(gpuBetween(5, 1, 15_000)).toBeNull();
  });
});

describe("readPerfPageState", () => {
  it("takes a page's state, cut to size", () => {
    const st = readPerfPageState({
      key: "main",
      conv: "4b62044f-3993-4376-8402-4d8b26df5924",
      channel: null,
      open: ["page:pane:site:x.com", 7],
      visible: true,
      focused: false,
      liveHere: 1,
      liveAll: 2,
      anims: [{ name: "mf-typing-breathe", el: "span.mf-typing-faces", n: 3, inf: true, ms: 1400 }, { el: "no name" }],
      frames: [{ origin: "srcdoc", n: 2 }],
      webviews: 1,
      nodes: 4210,
      heapMb: 101.4,
      loaf: { n: 2, ms: 230, worst: 160, what: "tick @ x.js" },
      extra: "dropped",
    });
    expect(st).toEqual({
      key: "main",
      conv: "4b62044f-3993-4376-8402-4d8b26df5924",
      channel: null,
      open: ["page:pane:site:x.com"],
      visible: true,
      focused: false,
      liveHere: 1,
      liveAll: 2,
      anims: [{ name: "mf-typing-breathe", el: "span.mf-typing-faces", n: 3, inf: true, ms: 1400 }],
      frames: [{ origin: "srcdoc", n: 2 }],
      webviews: 1,
      nodes: 4210,
      heapMb: 101,
      loaf: { n: 2, ms: 230, worst: 160, what: "tick @ x.js" },
    });
    expect(readPerfPageState({ conv: "x" })).toBeNull();
    expect(readPerfPageState("main")).toBeNull();
    expect(readPerfPageState({ key: "x".repeat(500), anims: Array.from({ length: 100 }, () => ({ name: "a" })) })?.anims).toHaveLength(40);
  });
});

describe("readPerfSend", () => {
  it("keeps what a send says it is, cut to size, and drops the rest", () => {
    expect(readPerfSend({ what: "photo 3.2 MB", at: 1797619083000.4, steps: [{ name: "upload starts", ms: 12.34 }, { nope: 1 }], end: "sent", extra: "x" })).toEqual({
      what: "photo 3.2 MB",
      at: 1797619083000,
      steps: [{ name: "upload starts", ms: 12.3 }],
      end: "sent",
    });
    expect(readPerfSend({ what: "x", at: 1, steps: [], end: "maybe" })).toEqual({ what: "x", at: 1, steps: [] });
    expect(readPerfSend({ at: 1, steps: [] })).toBeNull();
    expect(readPerfSend(null)).toBeNull();
  });
});
