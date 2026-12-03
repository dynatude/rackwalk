// Unit tests of the one-time re-placement (hall-polish tasks.md, task 24.5; design choice 24; Req
// 24.5, 24.6). Property 34 (task 24.6) checks it over generated inputs; these cases pin the
// examples: a bottom-filled VM_Rack of the Compute_Extension becomes a run around the middle, the
// Rack keeps its identifier, Row, and position, and only a Previous_Layout without the marker is
// re-placed.
import {
  type AvailabilityZone,
  COMPUTE_KINDS,
  type ConnectionId,
  type DataHall,
  type Entity,
  type Inventory,
  type Layout,
} from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import { COMPUTE_REGISTRY } from "../../test/support/arb/inventory.js";
import { dataHallId, entityKey } from "../core/keys.js";
import { type MapLayoutInput, mapLayout } from "./map-layout.js";
import { resolveLayoutOptions } from "./options.js";

const CONNECTION = "conn-1" as ConnectionId;
const REGION = "region-1";
const HALL = dataHallId(CONNECTION, REGION);

function vm(providerId: string): Entity {
  return {
    key: entityKey(CONNECTION, providerId),
    providerId,
    kind: COMPUTE_KINDS.vm,
    name: providerId,
    region: REGION,
    availabilityZone: "az-a",
    healthSignals: [],
    fields: {},
  };
}

function inventoryOf(entities: readonly Entity[]): Inventory {
  const zone: AvailabilityZone = { name: "az-a", region: REGION };
  return {
    connectionId: CONNECTION,
    regions: [{ name: REGION }],
    availabilityZones: [zone],
    entities: [...entities],
    components: [],
    links: [],
  };
}

const OPTIONS = resolveLayoutOptions({
  registry: COMPUTE_REGISTRY,
  config: {},
  layoutDefinition: null,
});

function inputOf(
  entities: readonly Entity[],
  previousLayout: Layout,
  previousMiddleOut?: ReadonlySet<typeof HALL>,
): MapLayoutInput {
  return {
    inventory: inventoryOf(entities),
    layoutDefinitions: [],
    previousLayout,
    options: OPTIONS,
    declarations: COMPUTE_REGISTRY.declarations,
    hostsAbsent: true,
    ...(previousMiddleOut !== undefined ? { previousMiddleOut } : {}),
  };
}

/** The Data_Hall with the Rack_Slots of its one VM_Rack's placements set to `slots`, in key order. */
function withSlots(hall: DataHall, slots: readonly number[]): DataHall {
  return {
    ...hall,
    rows: hall.rows.map((row) => ({
      ...row,
      racks: row.racks.map((rack) => ({
        ...rack,
        placements: [...rack.placements]
          .sort((a, b) => (a.entityKey < b.entityKey ? -1 : 1))
          .map((placement, index) => ({ ...placement, firstSlot: slots[index] ?? 0 })),
      })),
    })),
  };
}

/** `providerId@firstSlot` of each placement of the Data_Hall, in key order. */
function slotsOf(layout: Layout): string[] {
  return (layout.dataHalls[0]?.rows ?? [])
    .flatMap((row) => row.racks.flatMap((rack) => rack.placements))
    .map(({ entityKey: key, firstSlot }) => `${key.slice(CONNECTION.length + 1)}@${firstSlot}`)
    .sort();
}

const VMS = [vm("a"), vm("b"), vm("c")];

/** A Previous_Layout of the three VMs as the lowest-free-run mapper left it: Rack_Slots 1 to 3. */
function bottomFilled(): Layout {
  const mapped = mapLayout(inputOf(VMS, { dataHalls: [] })).layout;
  const [hall] = mapped.dataHalls;
  if (hall === undefined) throw new Error("no Data_Hall");
  return { dataHalls: [withSlots(hall, [1, 2, 3])] };
}

describe("the one-time re-placement (hall-polish Req 24.5, 24.6)", () => {
  it("places the Equipment of an unmarked Previous_Layout again from the middle, in the order of the previous Rack_Slots", () => {
    const previous = bottomFilled();
    const result = mapLayout(inputOf(VMS, previous, new Set()));

    // N = 30: the Middle_Out_Order starts 16, 15, 17.
    expect(slotsOf(result.layout)).toEqual(["a@16", "b@15", "c@17"]);
    // Every Rack keeps its identifier, Row, and position, and every item its Rack.
    const shape = (layout: Layout) =>
      layout.dataHalls.flatMap((hall) =>
        hall.rows.map((row) => ({
          id: row.id,
          position: row.position,
          racks: row.racks.map((rack) => ({
            id: rack.id,
            position: rack.position,
            entities: rack.placements.map(({ entityKey: key }) => key).sort(),
          })),
        })),
      );
    expect(shape(result.layout)).toEqual(shape(previous));
    expect(result.rePlaced).toEqual([
      expect.objectContaining({
        kind: "layout-re-placed",
        connectionId: CONNECTION,
        dataHall: HALL,
        moved: 3,
      }),
    ]);
    expect(result.rePlaced[0]?.problem).toContain(HALL);

    // Mapping the result again, which carries the marker, changes nothing (Req 24.6).
    const again = mapLayout(inputOf(VMS, result.layout, new Set([HALL])));
    expect(again.layout).toEqual(result.layout);
    expect(again.rePlaced).toEqual([]);
  });

  it("keeps the Rack_Slots of a marked Previous_Layout and of one given without a marker set", () => {
    const previous = bottomFilled();
    for (const result of [
      mapLayout(inputOf(VMS, previous, new Set([HALL]))),
      mapLayout(inputOf(VMS, previous)),
    ]) {
      expect(slotsOf(result.layout)).toEqual(["a@1", "b@2", "c@3"]);
      expect(result.rePlaced).toEqual([]);
    }
  });

  it("places new Equipment around the re-placed Equipment, and records nothing for a new Data_Hall", () => {
    const previous = bottomFilled();
    const result = mapLayout(inputOf([...VMS, vm("d")], previous, new Set()));
    expect(slotsOf(result.layout)).toEqual(["a@16", "b@15", "c@17", "d@14"]);

    const fresh = mapLayout(inputOf(VMS, { dataHalls: [] }, new Set()));
    expect(fresh.rePlaced).toEqual([]);
  });
});
