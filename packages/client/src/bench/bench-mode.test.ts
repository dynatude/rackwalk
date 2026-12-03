// A smoke test of the bench helpers and the bench mode (hall-view tasks.md, task 19.1). The full
// unit tests of the path and the window statistics are task 19.2.
import type {
  ComponentKey,
  DataHallSummary,
  EntityKey,
  ExtensionDeclarationPublic,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type FixedRow, fixedComponent, fixedHall } from "../../test/support/fixed-hall.js";
import { isWalkable } from "../geometry/place-hall.js";
import { vec2 } from "../geometry/vec.js";
import type { ArriveOptions } from "../navigation/navigation-controller.js";
import { type BenchClient, BenchMode, benchRackCounts, parseBenchOptions } from "./bench-mode.js";
import { benchmarkWalk, walkPoseAt } from "./benchmark-walk.js";
import { windowStats } from "./window-stats.js";

const rack = (id: string, position: number, entity: string) => ({
  id,
  position,
  slotCount: 20,
  placements: [[entity as EntityKey, 1, 1] as const],
});

const ROWS: FixedRow[] = [1, 2, 3, 4].map((r) => ({
  id: `row-${r}`,
  racks: [1, 2, 3].map((k) => rack(`rack-${r}-${k}`, k, `e-${r}-${k}`)),
}));

function hall() {
  return fixedHall(ROWS, {
    components: [1, 2, 3].map((i) =>
      fixedComponent(`p-${i}` as ComponentKey, "e-3-2" as EntityKey, "rear"),
    ),
  });
}

describe("bench smoke", () => {
  it("walks at least 60 s through the Walkable_Area and stops at the Rack with the most Components", () => {
    const { state, geometry } = hall();
    const walk = benchmarkWalk(geometry, state);
    expect(walk.duration).toBeGreaterThanOrEqual(60_000);
    expect(walk.target).toEqual({ rack: "rack-3-2", face: "rear", components: 3 });
    const legs = new Set(walk.segments.map((s) => (s.kind === "walk" ? s.leg : "stop")));
    for (const leg of ["cross-aisle", "front-aisle", "rear-aisle", "outer-aisle", "stop"]) {
      expect(legs).toContain(leg);
    }
    for (let t = 0; t <= walk.duration; t += 100) {
      const { position } = walkPoseAt(walk, t);
      expect(isWalkable(geometry, vec2(position.x, position.z))).toBe(true);
    }
  });

  it("gives the window averages of synthetic frames without the warm-up and the hidden time", () => {
    const frames: number[] = [];
    for (let i = 0; i < 30; i++) frames.push(i * 100);
    // 25 ms frames for 120 s of visible time, with 10 s hidden in the middle.
    for (let t = 2_900 + 25; t <= 2_900 + 60_000; t += 25) frames.push(t);
    for (let t = 72_900 + 25; t <= 72_900 + 60_000; t += 25) frames.push(t);
    const stats = windowStats(frames, [{ start: 62_910, end: 72_910 }]);
    expect(stats.windows.map((w) => w.fps)).toEqual([40, 40]);
    expect(stats.slowestWindow?.fps).toBe(40);
    expect(stats.frameTimes?.percentiles[99]).toBe(25);
    expect(stats.longestBelowLowFps).toBe(0);
  });

  it("opens the Data_Hall, warms up, walks, and reports", () => {
    const { state, geometry } = hall();
    const queue: ((t: number) => void)[] = [];
    let now = 0;
    const mode = new BenchMode(
      {
        now: () => now,
        requestFrame: (callback) => queue.push(callback),
        hidden: () => false,
        onVisibilityChange: () => undefined,
      },
      parseBenchOptions("?bench=nocull") ?? { variants: [], dataHall: null },
    );
    let opened = false;
    let arrival: ArriveOptions | undefined;
    const client: BenchClient = {
      store: {
        dataHallList: {
          peek: () => ({
            dataHalls: new Map([[state.dataHallId, {} as DataHallSummary]]),
            declarations: [],
          }),
        },
        displayed: { peek: () => (opened ? state : null) },
        declarations: {
          peek: () =>
            [
              { name: "Compute", viewLayer: {} },
              { name: "Network", viewLayer: {} },
              { name: "Plain" },
            ] as unknown as ExtensionDeclarationPublic[],
        },
        layersOn: { peek: () => new Set(["Compute", "Network"]) },
      },
      navigation: {
        get geometry() {
          return opened ? geometry : null;
        },
        get arriving() {
          return opened;
        },
        openDataHall: (_id, options) => {
          opened = true;
          arrival = options;
          return true;
        },
      },
    };
    expect(mode.hooks.cullDisabled).toBe(true);
    expect(mode.hooks.reducedDetail).toBe(false);
    expect(mode.hooks.reducedRows.size).toBe(0);
    let frame = 0;
    mode.hooks.attachRenderer({ drawCalls: () => 100 + (frame++ % 3), pulsing: () => false });
    mode.attach(client);
    while (queue.length > 0 && now < 200_000) {
      now += 16;
      queue.shift()?.(now);
    }
    expect(mode.results.status).toBe("done");
    // Opened with the Arrival_Transition, navigable from its first frame.
    expect(arrival).toEqual({});
    expect(mode.results.arrival).toBe(true);
    expect(mode.results.navigable).toBe(48);
    expect(mode.results.viewLayers).toEqual({
      declared: ["Compute", "Network"],
      on: ["Compute", "Network"],
    });
    expect(mode.results.drawCalls).toMatchObject({ min: 100, max: 102 });
    expect(mode.results.drawCalls?.frames).toBeGreaterThan(1000);
    expect(mode.results.stats?.slowestWindow?.fps).toBeCloseTo(62.5, 0);
    // The Racks of each Rack_Kind with their Rack_Slot counts (hall-polish task 66.2).
    expect(mode.results.racks).toEqual(benchRackCounts(state));
    expect(mode.results.racks?.reduce((sum, { racks }) => sum + racks, 0)).toBe(12);
    expect(mode.results.racks?.every(({ slotCounts }) => slotCounts.join() === "20")).toBe(true);
    expect(mode.hooks.pose()).toEqual(walkPoseAt(benchmarkWalk(geometry, state), Infinity));
  });

  it("reads the reduced variant and the Reduced_Detail rows of the URL", () => {
    const options = parseBenchOptions("?bench=reduced,update&rows=lighting,nope,linkStyle");
    expect(options).toEqual({
      variants: ["update", "reduced"],
      dataHall: null,
      reducedRows: ["lighting", "linkStyle"],
    });
    const mode = new BenchMode(
      {
        now: () => 0,
        requestFrame: () => undefined,
        hidden: () => false,
        onVisibilityChange: () => undefined,
      },
      options ?? { variants: [], dataHall: null },
    );
    expect(mode.hooks.reducedDetail).toBe(true);
    expect([...mode.hooks.reducedRows]).toEqual(["lighting", "linkStyle"]);
    expect(mode.results.reducedRows).toEqual(["lighting", "linkStyle"]);
    expect(parseBenchOptions("?bench")?.reducedRows).toEqual([]);
    // The rows of the Requirement 46 table (hall-polish task 66.2).
    expect(
      parseBenchOptions("?bench=update&rows=patternZoneTone,reliefHighlight")?.reducedRows,
    ).toEqual(["patternZoneTone", "reliefHighlight"]);
  });

  it("counts the Racks of each Rack_Kind with their distinct Rack_Slot counts", () => {
    const layout = {
      rows: [
        {
          racks: [
            { rackKind: "VM_Rack", slotCount: 30 },
            { rackKind: "Host_Rack", slotCount: 20 },
          ],
        },
        {
          racks: [
            { rackKind: "VM_Rack", slotCount: 40 },
            { rackKind: "VM_Rack", slotCount: 30 },
          ],
        },
      ],
    };
    expect(benchRackCounts({ layout } as unknown as Parameters<typeof benchRackCounts>[0])).toEqual(
      [
        { rackKind: "Host_Rack", racks: 1, slotCounts: [20] },
        { rackKind: "VM_Rack", racks: 3, slotCounts: [30, 40] },
      ],
    );
  });
});
