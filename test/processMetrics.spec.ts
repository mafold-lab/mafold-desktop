import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: {}, webContents: {} }));

import { processRows } from "../src/main/processMetrics";

const m = (pid: number, type: string, cpu: number, kb: number) => ({
  pid,
  type: type as "Browser",
  cpu: { percentCPUUsage: cpu, idleWakeupsPerSecond: 0 },
  memory: { workingSetSize: kb, peakWorkingSetSize: kb },
});

describe("processRows", () => {
  it("names each process by what it draws, biggest first", () => {
    const rows = processRows(
      [m(1, "Browser", 2.34, 100), m(2, "GPU", 4, 90), m(3, "Tab", 11, 400), m(4, "Tab", 1, 300), m(5, "Utility", 0, 10)],
      [
        { pid: 3, kind: "page" },
        { pid: 3, kind: "site", site: "x.com" },
        { pid: 4, kind: "site", site: "github.com" },
        { pid: 4, kind: "site", site: "github.com" },
        { pid: 4, kind: "site", site: "gist.github.com" },
      ],
      1,
    );
    expect(rows).toEqual([
      { pid: 3, kind: "page", cpu: 11, memoryKb: 400 },
      { pid: 4, kind: "site", site: "github.com, gist.github.com", cpu: 1, memoryKb: 300 },
      { pid: 1, kind: "main", cpu: 2.3, memoryKb: 100 },
      { pid: 2, kind: "gpu", cpu: 4, memoryKb: 90 },
      { pid: 5, kind: "other", cpu: 0, memoryKb: 10 },
    ]);
  });

  it("says which conversation a chat window shows", () => {
    expect(processRows([m(7, "Tab", 3, 200)], [{ pid: 7, kind: "chat", conv: "c1", channel: "ch9" }], 1)).toEqual([
      { pid: 7, kind: "chat", conv: "c1", channel: "ch9", cpu: 3, memoryKb: 200 },
    ]);
  });

  it("counts CPU in percent of one core, as Activity Monitor does", () => {
    // Electron's number is of the whole machine: 3.21 on 10 cores is 32.1 of one.
    expect(processRows([m(9, "GPU", 3.21, 50)], [], 10)).toEqual([{ pid: 9, kind: "gpu", cpu: 32.1, memoryKb: 50 }]);
  });
});
