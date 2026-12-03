import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  HealthEntry,
  HealthState,
  ItemKey,
  KindName,
  LayoutAndState,
  RackId,
  RowId,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { type Pose, placeHall } from "../geometry/place-hall.js";
import { headingDirection, scale3, sub3, vec3 } from "../geometry/vec.js";
import type { Camera } from "../render-model/draw-set.js";
import type { AssociationResult } from "../selection/associations.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import { facePanel } from "./face-panel.js";
import { MAX_OFF_SCREEN_CUES, offScreenCues, placer, sectorOf } from "./off-screen.js";

const key = (name: string) => `c1:${name}` as EntityKey;
const e1 = key("e1");
const e2 = key("e2");
const e3 = key("e3");

function entry(state: HealthState): HealthEntry {
  return state === "Healthy" ? { state } : { state, reason: { inputs: [] } };
}

/** One Row with one Rack: e1 (Healthy) in slot 1, e2 and e3 (Critical) in slots 5 and 9. */
function stateOf(): DisplayedState {
  const health: Record<EntityKey, HealthState> = {
    [e1]: "Healthy",
    [e2]: "Critical",
    [e3]: "Critical",
  };
  const keys = [e1, e2, e3];
  const response: LayoutAndState = {
    racksPerRow: 20,
    dataHall: {
      id: "c1:region-1" as DataHallId,
      connectionId: "c1" as ConnectionId,
      regionName: "region-1",
      rows: [
        {
          id: "row-1" as RowId,
          position: 1,
          availabilityZone: "az-1",
          racks: [
            {
              id: "A" as RackId,
              position: 1,
              rackKind: "Rack" as KindName,
              slotCount: 20,
              placements: keys.map((entityKey, i) => ({
                entityKey,
                equipmentKind: "Server" as KindName,
                firstSlot: 1 + 4 * i,
                slotSpan: 1,
              })),
            },
          ],
        },
      ],
    },
    entities: keys.map((k) => ({
      key: k,
      providerId: k,
      kind: "Server_Entity" as KindName,
      name: `name-${k}`,
      region: "region-1",
      healthSignals: [],
      fields: {},
    })),
    components: [],
    links: [],
    associations: [],
    health: {
      dataHall: entry("Critical"),
      rows: {},
      racks: {},
      equipment: Object.fromEntries(keys.map((k) => [k, entry(health[k] ?? "Healthy")])),
      items: Object.fromEntries(keys.map((k) => [k, entry(health[k] ?? "Healthy")])),
    },
    capabilitySet: [],
    operations: [],
    connectionStatus: {
      lastSuccessfulRefresh: 1_000,
      refreshInterval: 30_000,
      readRequestsFailing: false,
      unavailable: false,
    },
  };
  return fromLayoutAndState(response);
}

const camera = (pose: Pose): Camera => ({
  pose,
  fovY: Math.PI / 3,
  aspect: 16 / 9,
  near: 0.05,
  far: 200,
});

const assoc = (keys: ItemKey[]): AssociationResult => ({ groups: [], highlighted: new Set(keys) });

/** 10 metres back from the pose that faces e1's Front_Panel, facing it or turned away. */
function poses(state: DisplayedState) {
  const geometry = placeHall(state.layout);
  const face = facePanel(geometry, e1, "front");
  if (face === undefined) throw new Error("no pose");
  const position = sub3(face.position, scale3(headingDirection(face.heading), 10));
  const facing: Pose = { position, heading: face.heading, pitch: 0 };
  const away: Pose = { position, heading: face.heading + Math.PI, pitch: 0 };
  return { geometry, facing, away };
}

describe("offScreenCues", () => {
  it("gives no cue while every item of interest lies in view", () => {
    const state = stateOf();
    const { geometry, facing } = poses(state);
    const cues = offScreenCues(
      state,
      geometry,
      camera(facing),
      { kind: "item", key: e1 },
      assoc([e2, e3]),
    );
    expect(cues).toEqual([]);
  });

  it("gives the Selected_Item cue, then one sector cue with both counts, behind the camera", () => {
    const state = stateOf();
    const { geometry, away } = poses(state);
    const cues = offScreenCues(
      state,
      geometry,
      camera(away),
      { kind: "item", key: e1 },
      assoc([e2, e3]),
    );
    expect(cues.map((c) => [c.kind, c.sectorDeg])).toEqual([
      ["selected", 180],
      ["sector", 180],
    ]);
    const [selected, sector] = cues;
    if (selected?.kind !== "selected" || sector?.kind !== "sector") throw new Error("cue kinds");
    expect(selected.nearestKey).toBe(e1);
    expect(selected.label).toBe(`name-${e1}`);
    expect(selected.distanceM).toBeGreaterThan(10);
    expect(selected.distanceM).toBeLessThan(12);
    expect(sector.associatedCount).toBe(2);
    expect(sector.criticalCount).toBe(2);
    // e2 and e3 are both associated and Critical, so both parts name the same nearest item.
    expect([e2, e3]).toContain(sector.nearestCriticalKey);
    expect(sector.nearestAssociatedKey).toBe(sector.nearestCriticalKey);
    expect(sector.nearestKey).toBe(sector.nearestCriticalKey);
  });

  it("gives a sector cue with an empty associated part without a selection", () => {
    const state = stateOf();
    const { geometry, away } = poses(state);
    const cues = offScreenCues(state, geometry, camera(away), { kind: "none" }, assoc([e1]));
    expect(cues).toHaveLength(1);
    const [sector] = cues;
    if (sector?.kind !== "sector") throw new Error("cue kind");
    expect(sector.associatedCount).toBe(0);
    expect(sector.nearestAssociatedKey).toBeUndefined();
    expect(sector.criticalCount).toBe(2);
    expect(sector.nearestKey).toBe(sector.nearestCriticalKey);
    expect(cues.length).toBeLessThanOrEqual(MAX_OFF_SCREEN_CUES);
  });

  it("gives no selected cue for a Selected_Group_Entity, but counts its members", () => {
    const state = stateOf();
    const { geometry, away } = poses(state);
    const cues = offScreenCues(
      state,
      geometry,
      camera(away),
      { kind: "group", key: key("net") },
      assoc([e1, e2]),
    );
    expect(cues).toHaveLength(1);
    const [sector] = cues;
    if (sector?.kind !== "sector") throw new Error("cue kind");
    expect([sector.associatedCount, sector.criticalCount]).toEqual([2, 2]);
  });

  it("gives at most one cue per sector plus the selected cue, and leaves no item out", () => {
    const state = stateOf();
    const { geometry, facing } = poses(state);
    // Turn the camera in steps of 45 degrees: every pose gives at most 9 cues, and the sector
    // cues together count every out-of-view item of interest.
    for (let step = 0; step < 8; step++) {
      const pose: Pose = { ...facing, heading: facing.heading + (step * Math.PI) / 4 };
      const cues = offScreenCues(
        state,
        geometry,
        camera(pose),
        { kind: "item", key: e1 },
        assoc([e1, e2, e3]),
      );
      expect(cues.length).toBeLessThanOrEqual(MAX_OFF_SCREEN_CUES);
      const sectors = cues.filter((c) => c.kind === "sector");
      expect(new Set(sectors.map((c) => c.sectorDeg)).size).toBe(sectors.length);
      const place = placer(state, geometry, camera(pose));
      const out = (k: ItemKey) => place(k)?.inView === false;
      const associated = sectors.reduce((n, c) => n + c.associatedCount, 0);
      const critical = sectors.reduce((n, c) => n + c.criticalCount, 0);
      expect(associated).toBe([e1, e2, e3].filter(out).length);
      expect(critical).toBe([e2, e3].filter(out).length);
      expect(cues.some((c) => c.kind === "selected")).toBe(out(e1));
    }
  });
});

describe("sectorOf", () => {
  it("measures 45-degree sectors clockwise from ahead", () => {
    const pose: Pose = { position: vec3(0, 1.6, 0), heading: 0, pitch: 0 };
    const cam = camera(pose);
    // Heading 0 looks along +z; its right is (-1, 0, 0).
    expect(sectorOf(cam, vec3(0, 0, 5))).toBe(0);
    expect(sectorOf(cam, vec3(-5, 0, 5))).toBe(45);
    expect(sectorOf(cam, vec3(-5, 0, 0))).toBe(90);
    expect(sectorOf(cam, vec3(0, 0, -5))).toBe(180);
    expect(sectorOf(cam, vec3(5, 0, 0))).toBe(270);
    expect(sectorOf(cam, vec3(5, 0, 5.1))).toBe(315);
    expect(sectorOf(cam, vec3(-1, 0, 5))).toBe(0);
  });
});
