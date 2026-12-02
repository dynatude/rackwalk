// @vitest-environment happy-dom
// The tooltip of an item with Activity_Values while they are stale (hall-polish tasks.md, task
// 32.9; Requirement 26, criterion 18): the store turns `activityStale` on once the last activity
// read is more than 3 Activity_Intervals old at the banner timer, and the HallTooltip then gives
// the time of that read; an item whose kind has no Activity_Values in the Capability_Set never
// shows it.
import { signal } from "@preact/signals";
import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  ExtensionDeclarationPublic,
  FeatureId,
  ItemKey,
  KindName,
} from "@rackwalk/contract";
import { h } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import {
  cleanUpOverlays,
  mount,
  storeHarness,
  textOf,
  update,
} from "../../test/support/overlay-dom.js";
import { receiveHall, receiveList } from "../../test/support/store-feed.js";
import { timeText } from "../panels/format.js";
import { HallTooltip, type TooltipTarget } from "./Tooltip.js";

afterEach(cleanUpOverlays);

const HALL = "c1:region-1" as DataHallId;
const UNIT = "c1:unit-1" as EntityKey;
const ACTIVITY = "vm-activity" as FeatureId;
const LAST_READ = 1_000_000;
const INTERVAL_S = 60;

const DECL: ExtensionDeclarationPublic = {
  name: "Units",
  entityKinds: [
    {
      name: "Server_Entity" as KindName,
      fields: [{ name: "cpuUtilization", label: "CPU", feature: ACTIVITY }],
      features: [ACTIVITY],
    },
  ],
  equipmentKinds: [],
  rackKinds: [],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [],
  operations: [],
};

function openTooltip(capabilitySet: FeatureId[]) {
  const harness = storeHarness();
  const { store } = harness;
  receiveList(store, {
    dataHalls: [
      {
        id: HALL,
        regionName: "region-1",
        connectionId: "c1" as ConnectionId,
        connectionName: "Lab",
        health: "Healthy",
      },
    ],
    extensions: [DECL],
  });
  store.openDataHall(HALL);
  const response = fixedHallResponse([
    {
      id: "row-1",
      racks: [{ id: "rack-1", position: 1, slotCount: 4, placements: [[UNIT, 1, 1]] }],
    },
  ]);
  response.capabilitySet = capabilitySet;
  response.connectionStatus = {
    ...response.connectionStatus,
    lastActivityRead: LAST_READ,
    activityIntervalSeconds: INTERVAL_S,
  };
  response.entities = response.entities.map((entity) => ({
    ...entity,
    fields: { cpuUtilization: 40 },
  }));
  harness.setNow(LAST_READ + 1_000);
  receiveHall(store, response);
  const target = signal<TooltipTarget | null>({ key: UNIT as ItemKey, at: { x: 10, y: 10 } });
  const root = mount(
    h(HallTooltip, { store, target, viewport: signal({ width: 1280, height: 720 }) }),
  );
  return { ...harness, root };
}

const LINE = `Activity last read: ${timeText(LAST_READ)}`;

describe("the tooltip of stale Activity_Values (hall-polish Req 26.18)", () => {
  it("gives the time of the last read once the store finds the values stale", () => {
    const t = openTooltip([ACTIVITY]);
    expect(t.store.activityStale.value).toBe(false);
    expect(textOf(t.root)).not.toContain("Activity last read");

    // Exactly 3 Activity_Intervals old is not yet stale.
    t.setNow(LAST_READ + 3 * INTERVAL_S * 1000);
    update(() => t.tick());
    expect(t.store.activityStale.value).toBe(false);
    expect(textOf(t.root)).not.toContain("Activity last read");

    t.setNow(LAST_READ + 3 * INTERVAL_S * 1000 + 1);
    update(() => t.tick());
    expect(t.store.activityStale.value).toBe(true);
    expect(textOf(t.root)).toContain(LINE);
  });

  it("shows no last read for a kind without Activity_Values in the Capability_Set", () => {
    const t = openTooltip([]);
    t.setNow(LAST_READ + 10 * INTERVAL_S * 1000);
    update(() => t.tick());
    expect(t.store.activityStale.value).toBe(true);
    expect(textOf(t.root)).toContain("Server_Entity");
    expect(textOf(t.root)).not.toContain("Activity last read");
  });
});
