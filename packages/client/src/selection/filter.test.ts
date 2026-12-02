import { COMPUTE_KINDS, type EntityKey, type KindName } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { fixedHallResponse } from "../../test/support/fixed-hall.js";
import {
  BUCKET,
  GENERIC_PUBLIC_DECLARATION,
  SNAPSHOT,
  STORAGE_HALL_KINDS,
  storageHallResponse,
  VOLUME,
} from "../../test/support/storage-hall.js";
import { filterGroups } from "../overlays/FilterPanel.js";
import { NO_DIMMING } from "../render-model/dim.js";
import { type DisplayedState, fromLayoutAndState } from "../state/displayed-state.js";
import {
  dimmedItems,
  emptyFilter,
  type Filter,
  filterActive,
  filterDimming,
  filterMatches,
  sameDimming,
} from "./filter.js";

const vmA = "c1:vm-a" as EntityKey;
const vmB = "c1:vm-b" as EntityKey;
const host = "c1:host-1" as EntityKey;
const disk = "c1:disk-1" as EntityKey;

function hall(): DisplayedState {
  const response = fixedHallResponse([
    {
      id: "row-1",
      racks: [
        {
          id: "rack-vm",
          position: 1,
          slotCount: 40,
          rackKind: COMPUTE_KINDS.vmRack,
          equipmentKind: COMPUTE_KINDS.vmServer,
          entityKind: COMPUTE_KINDS.vm,
          placements: [
            [vmA, 1, 1],
            [vmB, 2, 1],
          ],
          fields: {
            [vmA]: { powerState: "Running", tags: ["web", "prod"] },
            [vmB]: { powerState: "Stopped" },
          },
        },
        {
          id: "rack-host",
          position: 2,
          slotCount: 20,
          rackKind: COMPUTE_KINDS.hostRack,
          equipmentKind: COMPUTE_KINDS.hostServer,
          entityKind: COMPUTE_KINDS.host,
          placements: [[host, 1, 1]],
          fields: { [host]: { tags: ["prod"] } },
        },
        {
          id: "rack-generic",
          position: 3,
          slotCount: 40,
          rackKind: "Generic_Rack" as KindName,
          equipmentKind: "Generic_Equipment" as KindName,
          entityKind: "Generic_Resource" as KindName,
          placements: [[disk, 1, 1]],
          fields: { [disk]: { providerType: "AWS::EC2::Volume", tags: "prod" } },
        },
      ],
    },
  ]);
  for (const entity of response.entities) {
    if (entity.key === vmB) entity.availabilityZone = "az-2";
    if (entity.key === disk) entity.availabilityZone = "none";
  }
  response.health.equipment[vmA] = { state: "Healthy" };
  response.health.equipment[host] = { state: "Critical", reason: { inputs: [] } };
  return fromLayoutAndState(response);
}

function filter(partial: Partial<Filter>): Filter {
  return { ...emptyFilter(), ...partial };
}

const matching = (state: DisplayedState, f: Filter) =>
  [vmA, vmB, host, disk].filter((k) => filterMatches(state, k, f));

describe("the Filter", () => {
  it("is inactive with no chosen value, matches everything, and dims nothing", () => {
    const state = hall();
    expect(filterActive(emptyFilter())).toBe(false);
    expect(matching(state, emptyFilter())).toEqual([vmA, vmB, host, disk]);
    expect(dimmedItems(state, emptyFilter()).size).toBe(0);
  });

  it("matches any chosen value within a group", () => {
    const state = hall();
    const f = filter({
      equipmentKinds: new Set([COMPUTE_KINDS.hostServer, COMPUTE_KINDS.vmServer]),
    });
    expect(filterActive(f)).toBe(true);
    expect(matching(state, f)).toEqual([vmA, vmB, host]);
  });

  it("requires a match in every group with a chosen value", () => {
    const state = hall();
    const f = filter({ power: new Set(["Running", "Stopped"]), zones: new Set(["az-1"]) });
    expect(matching(state, f)).toEqual([vmA]);
  });

  it("reads Health_State, Unknown where none is held", () => {
    const state = hall();
    expect(matching(state, filter({ health: new Set(["Critical"]) }))).toEqual([host]);
    expect(matching(state, filter({ health: new Set(["Unknown"]) }))).toEqual([vmB, disk]);
  });

  it("gives Power_State to VMs only", () => {
    const state = hall();
    expect(matching(state, filter({ power: new Set(["Unknown"]) }))).toEqual([]);
  });

  it("reads provider type and the tags field kind-free", () => {
    const state = hall();
    expect(matching(state, filter({ providerTypes: new Set(["AWS::EC2::Volume"]) }))).toEqual([
      disk,
    ]);
    expect(matching(state, filter({ tags: new Set(["prod"]) }))).toEqual([vmA, host, disk]);
    expect(matching(state, filter({ tags: new Set(["web"]) }))).toEqual([vmA]);
    expect(matching(state, filter({ zones: new Set(["none"]) }))).toEqual([disk]);
  });

  it("dims exactly the Equipment items that do not match", () => {
    const state = hall();
    const f = filter({ tags: new Set(["prod"]) });
    expect([...dimmedItems(state, f)]).toEqual([vmB]);
  });

  it("gives the Dimmed_Items, the Racks with a match, and the matching count (task 20.6)", () => {
    const state = hall();
    expect(filterDimming(state, emptyFilter())).toBe(NO_DIMMING);
    const dimming = filterDimming(state, filter({ health: new Set(["Critical"]) }));
    expect(dimming.active).toBe(true);
    expect([...dimming.dimmed].sort()).toEqual([disk, vmA, vmB].sort());
    expect([...dimming.matchingRacks]).toEqual(["rack-host"]);
    expect(dimming.matching).toBe(1);
    expect(
      sameDimming(dimming, filterDimming(state, filter({ health: new Set(["Critical"]) }))),
    ).toBe(true);
    expect(sameDimming(dimming, NO_DIMMING)).toBe(false);
  });
});

describe("the Filter with Storage_Resources (generic-resources Req 12.6)", () => {
  const state = fromLayoutAndState(storageHallResponse());
  const decls = [GENERIC_PUBLIC_DECLARATION];
  const keys = [SNAPSHOT, VOLUME, BUCKET];
  const match = (f: Filter) => keys.filter((k) => filterMatches(state, k, f));

  it("offers Storage Equipment as an Equipment_Kind value apart from Generic Equipment", () => {
    const group = filterGroups(state, decls).find((g) => g.key === "equipmentKinds");
    expect(group?.choices).toEqual([
      { value: STORAGE_HALL_KINDS.equipment, label: "Generic Equipment" },
      { value: STORAGE_HALL_KINDS.storageEquipment, label: "Storage Equipment" },
    ]);
    const storage = filter({ equipmentKinds: new Set([STORAGE_HALL_KINDS.storageEquipment]) });
    expect(match(storage)).toEqual([VOLUME, BUCKET]);
  });

  it("offers and matches the provider types and tags of Storage_Resources as of Generic_Resources", () => {
    const groups = filterGroups(state, decls);
    const values = (key: string) => groups.find((g) => g.key === key)?.choices.map((c) => c.value);
    expect(values("providerTypes")).toEqual(["ec2:snapshot", "ec2:volume", "s3:bucket"]);
    expect(values("tags")).toEqual(["backup", "db", "prod"]);
    expect(match(filter({ providerTypes: new Set(["ec2:volume"]) }))).toEqual([VOLUME]);
    expect(match(filter({ providerTypes: new Set(["ec2:snapshot"]) }))).toEqual([SNAPSHOT]);
    expect(match(filter({ tags: new Set(["backup"]) }))).toEqual([SNAPSHOT, BUCKET]);
    expect(match(filter({ tags: new Set(["db"]) }))).toEqual([VOLUME]);
  });
});
