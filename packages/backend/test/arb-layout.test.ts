// Sanity checks of the Layout arbitraries (task 6.4). They check structural facts of the generated
// cases: layout options in their ranges with room for the tallest Equipment of each Rack_Kind,
// hand-built Layouts that are valid for their Inventory and options, Previous_Layouts that a stub
// mapper builds through earlier mappings, recorded changes that match the Previous_Layout and the
// current Inventory, and Layout_Definition entries whose labels hold. Properties 8 to 16 and 37
// (tasks 6.5 to 6.15) are not here.
import {
  COMPUTE_KINDS,
  type DataHall,
  type EntityKey,
  type Inventory,
  type KindName,
  type Layout,
  type LayoutOptions,
  type Row,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dataHallId, rackId, rowId } from "../src/core/keys.js";
import type { ExtensionRegistry } from "../src/extensions/registry.js";
import { isAllowedSlotCount } from "../src/extensions/validate-declarations.js";
import {
  allowedRowsRuleOf,
  dataHallAvailabilityZones,
  equipmentKindOf,
  isAllowedRow,
  newRowAvailabilityZone,
} from "../src/layout/allowed-rows.js";
import { isAllowedRacksPerRow, slotCountIn } from "../src/layout/options.js";
import {
  arbInventory,
  arbInventoryRegistry,
  COMPUTE_REGISTRY,
  EMPTY_REGISTRY,
  FIXTURE_REGISTRY,
} from "./support/arb/inventory.js";
import {
  arbHandBuiltLayout,
  arbHandBuiltPreviousLayout,
  arbLayoutDefinition,
  arbLayoutInput,
  arbLayoutOptions,
  arbPreviousLayout,
  DEFAULT_LAYOUT_ARB_SIZE,
  emptyLayout,
  LAYOUT_ENTRY_FAULT_LABELS,
  type LayoutDefinitionCase,
  type LayoutEntryLabel,
  type LayoutMapper,
  layoutOf,
  optionsWithDefinition,
  type PreviousLayoutCase,
  placementsIn,
  soleLayoutDefinition,
} from "./support/arb/layout.js";

/** Fixed seeds, so that the checks of what occurs across samples do not depend on the run. */
const SAMPLES = { numRuns: 150, seed: 6_404 };

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function onlyInventory(inventories: readonly Inventory[]): Inventory {
  const [inventory] = inventories;
  if (inventory === undefined) {
    throw new Error("no Inventory");
  }
  return inventory;
}

/** One Inventory with layout options, for a registry of any of the kinds `arbInventoryRegistry` gives. */
function arbInventoryWithOptions(registryArb: fc.Arbitrary<ExtensionRegistry>) {
  return registryArb.chain((registry) =>
    fc
      .record({
        inventory: arbInventory({ registry, maxConnections: 1 }).map(({ inventories }) =>
          onlyInventory(inventories),
        ),
        options: arbLayoutOptions(registry),
      })
      .map(({ inventory, options }) => ({ registry, inventory, options })),
  );
}

function hasHost(inventory: Inventory): boolean {
  return inventory.entities.some(({ kind }) => kind === COMPUTE_KINDS.host);
}

function rackKindNames(registry: ExtensionRegistry): KindName[] {
  return registry.declarations.flatMap(({ rackKinds }) => rackKinds.map(({ name }) => name));
}

function expectIncreasing(values: readonly number[]): void {
  for (let index = 1; index < values.length; index += 1) {
    expect(values[index]).toBeGreaterThan(values[index - 1] ?? 0);
  }
}

function expectOptionsInRange(options: LayoutOptions, registry: ExtensionRegistry): void {
  expect(isAllowedSlotCount(options.hostSlotsPerRack)).toBe(true);
  expect(isAllowedSlotCount(options.vmSlotsPerRack)).toBe(true);
  expect(isAllowedRacksPerRow(options.racksPerRow)).toBe(true);
  const others = rackKindNames(registry).filter(
    (name) => name !== COMPUTE_KINDS.hostRack && name !== COMPUTE_KINDS.vmRack,
  );
  expect(Object.keys(options.rackKindSlots).sort()).toEqual([...others].sort());
  for (const count of Object.values(options.rackKindSlots)) {
    expect(isAllowedSlotCount(count)).toBe(true);
  }
  // Every Equipment_Kind fits each Rack_Kind that holds it.
  for (const name of rackKindNames(registry)) {
    const rackKind = registry.kind(name);
    for (const equipmentName of rackKind?.category === "rack" ? rackKind.decl.equipmentKinds : []) {
      const equipment = registry.kind(equipmentName);
      if (equipment?.category === "equipment") {
        expect(slotCountIn(options, name)).toBeGreaterThanOrEqual(equipment.decl.height);
      }
    }
  }
}

/** The Layout is valid for the Inventory and the options, as `arbHandBuiltLayout` promises. */
function expectValidLayout(
  layout: Layout,
  inventory: Inventory,
  options: LayoutOptions,
  registry: ExtensionRegistry,
): void {
  const entities = new Map(inventory.entities.map((entity) => [entity.key, entity] as const));
  const regions = new Set(inventory.regions.map(({ name }) => name));
  const hallIds = layout.dataHalls.map(({ id }) => id);
  expect(new Set(hallIds).size).toBe(hallIds.length);
  const placed: EntityKey[] = [];
  for (const hall of layout.dataHalls) {
    expect(hall.connectionId).toBe(inventory.connectionId);
    expect(hall.id).toBe(dataHallId(inventory.connectionId, hall.regionName));
    expect(regions.has(hall.regionName)).toBe(true);
    const zones = dataHallAvailabilityZones(inventory, hall.regionName);
    expectIncreasing(hall.rows.map(({ position }) => position));
    for (const row of hall.rows) {
      expect(row.id).toBe(rowId(hall.id, row.position));
      expect(row.availabilityZone === null || zones.includes(row.availabilityZone)).toBe(true);
      expect(row.racks.length).toBeGreaterThan(0);
      expectIncreasing(row.racks.map(({ position }) => position));
      for (const rack of row.racks) {
        expect(rack.id).toBe(rackId(row.id, rack.position));
        expect(rack.position).toBeGreaterThanOrEqual(1);
        expect(rack.position).toBeLessThanOrEqual(options.racksPerRow);
        expect(rack.slotCount).toBe(slotCountIn(options, rack.rackKind));
        const rackKind = registry.kind(rack.rackKind);
        const listed = rackKind?.category === "rack" ? rackKind.decl.equipmentKinds : [];
        const taken = new Set<number>();
        for (const placement of rack.placements) {
          const entity = entities.get(placement.entityKey);
          if (entity === undefined) {
            throw new Error(`${placement.entityKey} is not in the Inventory`);
          }
          const equipmentKind = equipmentKindOf(entity, registry);
          expect(placement.equipmentKind).toBe(equipmentKind?.name);
          expect(placement.slotSpan).toBe(equipmentKind?.decl.height);
          expect(listed).toContain(placement.equipmentKind);
          expect(placement.firstSlot).toBeGreaterThanOrEqual(1);
          expect(placement.firstSlot + placement.slotSpan - 1).toBeLessThanOrEqual(rack.slotCount);
          for (
            let slot = placement.firstSlot;
            slot < placement.firstSlot + placement.slotSpan;
            slot += 1
          ) {
            expect(taken.has(slot)).toBe(false);
            taken.add(slot);
          }
          const hallZones = { regionName: hall.regionName, availabilityZones: zones };
          expect(isAllowedRow(entity, registry, hallZones, row)).toBe(true);
          placed.push(placement.entityKey);
        }
      }
    }
  }
  expect(new Set(placed).size).toBe(placed.length);
}

/** Every reference of the Inventory resolves, and every entity's Region and zone are listed. */
function expectConsistentInventory(inventory: Inventory): void {
  const regions = new Set(inventory.regions.map(({ name }) => name));
  const zones = new Set(inventory.availabilityZones.map(({ region, name }) => `${region}/${name}`));
  const entityKeys = new Set<string>(inventory.entities.map(({ key }) => key));
  const keys = new Set<string>([
    ...entityKeys,
    ...inventory.components.map(({ key }) => key),
    ...inventory.links.map(({ key }) => key),
  ]);
  const holders = [...inventory.entities, ...inventory.components];
  for (const holder of holders) {
    for (const otherEnds of Object.values(holder.pairAssociations ?? {})) {
      for (const key of otherEnds) {
        expect(keys.has(key)).toBe(true);
      }
    }
  }
  for (const member of [...holders, ...inventory.links]) {
    for (const group of member.groupEntities ?? []) {
      expect(entityKeys.has(group)).toBe(true);
    }
  }
  for (const entity of inventory.entities) {
    expect(regions.has(entity.region)).toBe(true);
    if (entity.availabilityZone !== undefined && entity.availabilityZone !== "none") {
      expect(zones.has(`${entity.region}/${entity.availabilityZone}`)).toBe(true);
    }
  }
  for (const component of inventory.components) {
    expect(entityKeys.has(component.entityKey)).toBe(true);
  }
  for (const link of inventory.links) {
    expect(keys.has(link.endpoints[0]) && keys.has(link.endpoints[1])).toBe(true);
  }
}

/** The recorded changes match the Previous_Layout, the last state, and the current input. */
function expectConsistentChanges(c: PreviousLayoutCase): void {
  const { registry, input, changes } = c;
  const current = new Map(
    input.inventory.entities
      .filter((entity) => equipmentKindOf(entity, registry) !== undefined)
      .map((entity) => [entity.key, entity] as const),
  );
  const placed = placementsIn(input.previousLayout);
  const placedKeys = new Set(placed.map(({ placement }) => placement.entityKey));
  expect(changes.removed).toEqual([...placedKeys].filter((key) => !current.has(key)).sort());
  expect(changes.added).toEqual([...current.keys()].filter((key) => !placedKeys.has(key)).sort());
  const before = new Map(
    (c.history.at(-1)?.inventory.entities ?? []).map(
      (entity) => [entity.key, entity.availabilityZone] as const,
    ),
  );
  const moved = [...current.values()].filter(
    ({ key, availabilityZone }) => before.has(key) && before.get(key) !== availabilityZone,
  );
  expect(changes.zoneChanged).toEqual(moved.map(({ key }) => key).sort());
  for (const { dataHall, row, rack, placement } of placed) {
    const entity = current.get(placement.entityKey);
    if (entity === undefined) {
      continue;
    }
    const hall = {
      regionName: dataHall.regionName,
      availabilityZones: dataHallAvailabilityZones(input.inventory, dataHall.regionName),
    };
    expect(changes.outOfZone.includes(entity.key)).toBe(!isAllowedRow(entity, registry, hall, row));
    const slotCount = slotCountIn(input.options, rack.rackKind) ?? Number.POSITIVE_INFINITY;
    const past =
      rack.position > input.options.racksPerRow ||
      placement.firstSlot + placement.slotSpan - 1 > slotCount;
    expect(changes.pastRange.includes(entity.key)).toBe(past);
  }
}

/** The input and history facts that hold for every Previous_Layout case. */
function expectConsistentCase(c: PreviousLayoutCase): void {
  expect(c.input.layoutDefinitions).toEqual([]);
  expect(c.input.declarations).toHaveLength(c.registry.declarations.length);
  for (const [index, declaration] of c.registry.declarations.entries()) {
    expect(c.input.declarations[index]).toBe(declaration);
  }
  expectOptionsInRange(c.input.options, c.registry);
  expectConsistentInventory(c.input.inventory);
  for (const state of [...c.history, c.input]) {
    if (state.hostsAbsent) {
      expect(hasHost(state.inventory)).toBe(false);
    }
  }
  const last = c.history.at(-1);
  if (last === undefined) {
    expect(c.input.previousLayout).toEqual(emptyLayout());
  } else {
    expect(c.input.previousLayout).toBe(last.layout);
  }
  expectConsistentChanges(c);
}

/**
 * A trivial mapper: each Equipment item gets a Row of its own with one Rack of the first Rack_Kind
 * of its Equipment_Kind at the last position that Racks_Per_Row allows, and the Equipment in the
 * last Rack_Slots. It ignores the Previous_Layout, so a shrunk Racks_Per_Row or number of
 * Rack_Slots puts every earlier placement of the Rack_Kind past the in-effect ranges.
 */
function lastSlotStub(registry: ExtensionRegistry): LayoutMapper {
  return ({ inventory, options }) => ({
    dataHalls: [...new Set(inventory.regions.map(({ name }) => name))]
      .sort()
      .map((regionName): DataHall => {
        const id = dataHallId(inventory.connectionId, regionName);
        const zones = dataHallAvailabilityZones(inventory, regionName);
        const rows: Row[] = [];
        const entities = inventory.entities
          .filter((entity) => entity.region === regionName)
          .sort((a, b) => (a.key < b.key ? -1 : 1));
        for (const entity of entities) {
          const equipmentKind = equipmentKindOf(entity, registry);
          const rule = allowedRowsRuleOf(entity, registry, zones);
          const rackKind = equipmentKind?.decl.rackKinds[0];
          if (equipmentKind === undefined || rule === undefined || rackKind === undefined) {
            continue;
          }
          const slotCount = slotCountIn(options, rackKind);
          if (slotCount === undefined) {
            continue;
          }
          const position = rows.length + 1;
          const row = rowId(id, position);
          rows.push({
            id: row,
            position,
            availabilityZone: newRowAvailabilityZone(rule),
            racks: [
              {
                id: rackId(row, options.racksPerRow),
                position: options.racksPerRow,
                rackKind,
                slotCount,
                placements: [
                  {
                    entityKey: entity.key,
                    equipmentKind: equipmentKind.name,
                    firstSlot: slotCount - equipmentKind.decl.height + 1,
                    slotSpan: equipmentKind.decl.height,
                  },
                ],
              },
            ],
          });
        }
        return { id, connectionId: inventory.connectionId, regionName, rows };
      }),
  });
}

// ---------------------------------------------------------------------------------------------
// Samples
// ---------------------------------------------------------------------------------------------

const handBuiltLayouts = fc.sample(
  arbInventoryWithOptions(arbInventoryRegistry).chain(({ registry, inventory, options }) =>
    arbHandBuiltLayout({ inventory, registry, options }).map((layout) => ({
      registry,
      inventory,
      options,
      layout,
    })),
  ),
  SAMPLES,
);

const handBuiltCases = fc.sample(
  arbInventoryRegistry.chain((registry) => arbHandBuiltPreviousLayout({ registry })),
  { ...SAMPLES, seed: 6_405 },
);

const fixtureHandBuiltCases = fc.sample(arbHandBuiltPreviousLayout(), { ...SAMPLES, seed: 6_406 });

const stub = lastSlotStub(FIXTURE_REGISTRY);
const stubCases = fc.sample(arbPreviousLayout(stub), { ...SAMPLES, seed: 6_407 });

const definitionCases = fc.sample(
  arbInventoryWithOptions(
    fc.oneof(
      { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 3 },
      { arbitrary: arbInventoryRegistry, weight: 1 },
    ),
  ).chain(({ registry, inventory, options }) =>
    arbLayoutDefinition({ inventory, registry, options }).map((definition) => ({
      registry,
      inventory,
      options,
      definition,
    })),
  ),
  { ...SAMPLES, numRuns: 200, seed: 6_408 },
);

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("arbLayoutOptions", () => {
  it("gives each value in its allowed range, with room for the tallest Equipment of each Rack_Kind", () => {
    const registries = [
      FIXTURE_REGISTRY,
      COMPUTE_REGISTRY,
      EMPTY_REGISTRY,
      ...fc.sample(arbInventoryRegistry, { numRuns: 20, seed: 6_409 }),
    ];
    for (const [index, registry] of registries.entries()) {
      for (const options of fc.sample(arbLayoutOptions(registry), { numRuns: 30, seed: index })) {
        expectOptionsInRange(options, registry);
      }
    }
  });

  it("weights small values, so that Racks and Rows overflow", () => {
    const samples = fc.sample(arbLayoutOptions(FIXTURE_REGISTRY), SAMPLES);
    const smallRows = samples.filter(({ racksPerRow }) => racksPerRow <= 4).length;
    expect(smallRows).toBeGreaterThan(samples.length / 3);
    expect(samples.some(({ racksPerRow }) => racksPerRow === 1)).toBe(true);
    expect(samples.some(({ vmSlotsPerRack }) => vmSlotsPerRack <= 2)).toBe(true);
    expect(samples.some(({ racksPerRow }) => racksPerRow > 10)).toBe(true);
  });
});

describe("arbHandBuiltLayout", () => {
  it("builds Layouts that are valid for their Inventory and options", () => {
    for (const { registry, inventory, options, layout } of handBuiltLayouts) {
      expectOptionsInRange(options, registry);
      expectValidLayout(layout, inventory, options, registry);
    }
  });

  it("places Equipment, and leaves some Data_Halls, entities, and positions out", () => {
    const placedCounts = handBuiltLayouts.map(({ layout }) => placementsIn(layout).length);
    expect(placedCounts.some((count) => count > 0)).toBe(true);
    expect(
      handBuiltLayouts.some(
        ({ inventory, layout }) =>
          layout.dataHalls.length < new Set(inventory.regions.map(({ name }) => name)).size,
      ),
    ).toBe(true);
    expect(
      handBuiltLayouts.some(
        ({ inventory, registry, layout }) =>
          placementsIn(layout).length > 0 &&
          inventory.entities.filter((entity) => equipmentKindOf(entity, registry) !== undefined)
            .length > placementsIn(layout).length,
      ),
    ).toBe(true);
    // Gaps where Rows or Racks were removed (decisions.md item 24).
    const halls = handBuiltLayouts.flatMap(({ layout }) => layout.dataHalls);
    expect(halls.some(({ rows }) => rows.some(({ position }, index) => position > index + 1))).toBe(
      true,
    );
    const rows = halls.flatMap(({ rows }) => rows);
    expect(
      rows.some(({ racks }) => racks.some(({ position }, index) => position > index + 1)),
    ).toBe(true);
  });
});

describe("arbHandBuiltPreviousLayout", () => {
  it("holds a Previous_Layout that is valid for the state it was built for", () => {
    for (const c of [...handBuiltCases, ...fixtureHandBuiltCases]) {
      expect(c.source).toBe("hand-built");
      expect(c.history.length).toBeLessThanOrEqual(1);
      for (const step of c.history) {
        expectValidLayout(step.layout, step.inventory, step.options, c.registry);
        expectConsistentInventory(step.inventory);
      }
      expectConsistentCase(c);
    }
  });

  it("covers removed, added, moved, out-of-zone, and past-range Equipment and disappearing Hosts", () => {
    const cases = fixtureHandBuiltCases;
    expect(cases.some(({ changes }) => changes.removed.length > 0)).toBe(true);
    expect(cases.some(({ changes }) => changes.added.length > 0)).toBe(true);
    expect(cases.some(({ changes }) => changes.zoneChanged.length > 0)).toBe(true);
    expect(cases.some(({ changes }) => changes.outOfZone.length > 0)).toBe(true);
    expect(cases.some(({ changes }) => changes.pastRange.length > 0)).toBe(true);
    expect(cases.some(({ history }) => history.length === 0)).toBe(true);
    // A Cloud_Connection that had Hosts and reports none (Req 3.35), and one with Hosts again.
    const before = (c: PreviousLayoutCase): Inventory | undefined => c.history[0]?.inventory;
    expect(
      cases.some((c) => {
        const previous = before(c);
        return c.input.hostsAbsent && previous !== undefined && hasHost(previous);
      }),
    ).toBe(true);
    expect(
      cases.some((c) => c.history[0]?.hostsAbsent === true && hasHost(c.input.inventory)),
    ).toBe(true);
    expect(cases.some((c) => !c.input.hostsAbsent && !hasHost(c.input.inventory))).toBe(true);
    // Shrunk ranges (Req 3.23).
    expect(
      cases.some((c) => {
        const previous = c.history[0];
        return previous !== undefined && c.input.options.racksPerRow < previous.options.racksPerRow;
      }),
    ).toBe(true);
  });
});

describe("arbPreviousLayout with a stub mapper", () => {
  it("maps each earlier state with the Layout of the mapping before as its Previous_Layout", () => {
    for (const c of stubCases) {
      expect(c.source).toBe("mapper");
      expect(c.history.length).toBeLessThanOrEqual(DEFAULT_LAYOUT_ARB_SIZE.maxEarlierMappings);
      let previousLayout = emptyLayout();
      for (const step of c.history) {
        const expected = stub({
          inventory: step.inventory,
          layoutDefinitions: [],
          previousLayout,
          options: step.options,
          declarations: [...c.registry.declarations],
          hostsAbsent: step.hostsAbsent,
        });
        expect(step.layout).toEqual(layoutOf(expected));
        expectValidLayout(step.layout, step.inventory, step.options, c.registry);
        previousLayout = step.layout;
      }
      expectConsistentCase(c);
    }
    for (const length of [0, 1, 2]) {
      expect(stubCases.some(({ history }) => history.length === length)).toBe(true);
    }
  });

  it("puts earlier placements past the in-effect ranges exactly where the options shrink", () => {
    for (const c of stubCases) {
      const last = c.history.at(-1);
      if (last === undefined) {
        continue;
      }
      const current = new Set(c.input.inventory.entities.map(({ key }) => key));
      for (const { rack, placement } of placementsIn(c.input.previousLayout)) {
        if (!current.has(placement.entityKey)) {
          continue;
        }
        const shrunk =
          c.input.options.racksPerRow < last.options.racksPerRow ||
          (slotCountIn(c.input.options, rack.rackKind) ?? 0) <
            (slotCountIn(last.options, rack.rackKind) ?? 0);
        expect(c.changes.pastRange.includes(placement.entityKey)).toBe(shrunk);
      }
    }
    expect(stubCases.some(({ changes }) => changes.pastRange.length > 0)).toBe(true);
    expect(stubCases.some(({ changes }) => changes.outOfZone.length > 0)).toBe(true);
    expect(stubCases.some(({ changes }) => changes.removed.length > 0)).toBe(true);
    expect(stubCases.some(({ changes }) => changes.added.length > 0)).toBe(true);
  });
});

describe("arbLayoutDefinition", () => {
  /** [Row allowed, Rack_Kind lists the Equipment_Kind, Rack_Slots within the Rack] for each label. */
  const CONDITIONS: Record<Exclude<LayoutEntryLabel, "missing-entity">, readonly boolean[]> = {
    valid: [true, true, true],
    "out-of-zone": [false, true, true],
    "wrong-rack-kind": [true, false, true],
    "past-last-slot": [true, true, false],
    overlapping: [true, true, true],
  };

  function expectLabelsHold(
    registry: ExtensionRegistry,
    inventory: Inventory,
    options: LayoutOptions,
    { layoutDefinition: definition, entries, inEffectOptions }: LayoutDefinitionCase,
  ): void {
    expect(definition.connectionId).toBe(inventory.connectionId);
    expect(entries.length).toBe(definition.entries.length);
    for (const [index, { entry }] of entries.entries()) {
      expect(entry).toBe(definition.entries[index]);
    }
    expect(inEffectOptions).toEqual(optionsWithDefinition(options, definition));
    expect(new Set(definition.rows.map(({ position }) => position)).size).toBe(
      definition.rows.length,
    );
    const rackIds = definition.racks.map(
      ({ rowPosition, position }) => `${rowPosition}/${position}`,
    );
    expect(new Set(rackIds).size).toBe(rackIds.length);
    for (const rack of definition.racks) {
      expect(definition.rows.some(({ position }) => position === rack.rowPosition)).toBe(true);
      expect(rack.position).toBeLessThanOrEqual(inEffectOptions.racksPerRow);
    }

    const zones = dataHallAvailabilityZones(inventory, definition.regionName);
    const byProviderId = new Map(
      inventory.entities.map((entity) => [entity.providerId, entity] as const),
    );
    const providerIds = new Set<string>([
      ...byProviderId.keys(),
      ...inventory.components.map(({ providerId }) => providerId),
      ...inventory.links.map(({ providerId }) => providerId),
    ]);
    const named = entries.filter(({ label }) => label !== "missing-entity");
    expect(new Set(named.map(({ providerId }) => providerId)).size).toBe(named.length);

    const slotsByEntry = new Map<number, Set<string>>();
    for (const [index, { label, providerId, entityKey, entry }] of entries.entries()) {
      expect(["valid", ...LAYOUT_ENTRY_FAULT_LABELS]).toContain(label);
      expect(providerId).toBe(entry.providerId);
      const row = definition.rows.find(({ position }) => position === entry.rowPosition);
      const rack = definition.racks.find(
        ({ rowPosition, position }) =>
          rowPosition === entry.rowPosition && position === entry.rackPosition,
      );
      const rackKind = rack === undefined ? undefined : registry.kind(rack.rackKind);
      const equipment = registry.kind(entry.equipmentKind);
      if (
        row === undefined ||
        rack === undefined ||
        rackKind?.category !== "rack" ||
        equipment?.category !== "equipment"
      ) {
        throw new Error(`entry ${index} names no listed Rack or no declared kind`);
      }
      const slotCount = slotCountIn(inEffectOptions, rack.rackKind) ?? 0;
      const lastSlot = entry.firstSlot + equipment.decl.height - 1;
      const lists = rackKind.decl.equipmentKinds.includes(entry.equipmentKind);
      const inRange = entry.firstSlot >= 1 && lastSlot <= slotCount;
      const slots = new Set<string>();
      for (let slot = entry.firstSlot; slot <= Math.min(lastSlot, slotCount); slot += 1) {
        slots.add(`${rack.rowPosition}/${rack.position}/${slot}`);
      }
      slotsByEntry.set(index, slots);

      if (label === "missing-entity") {
        expect(providerIds.has(providerId)).toBe(false);
        expect(entityKey).toBeUndefined();
        expect([lists, inRange]).toEqual([true, true]);
        continue;
      }
      const entity = byProviderId.get(providerId);
      if (entity === undefined) {
        throw new Error(`entry ${index} names an entity that the Inventory does not hold`);
      }
      expect(entityKey).toBe(entity.key);
      expect(equipmentKindOf(entity, registry)?.name).toBe(entry.equipmentKind);
      const hall = { regionName: definition.regionName, availabilityZones: zones };
      expect([isAllowedRow(entity, registry, hall, row), lists, inRange]).toEqual(
        CONDITIONS[label],
      );
    }

    // Only the two entries of an overlapping pair share a Rack_Slot, and only with each other.
    for (const [index, { label }] of entries.entries()) {
      const mine = slotsByEntry.get(index) ?? new Set<string>();
      const sharing = entries.filter(
        (_, other) =>
          other !== index && [...(slotsByEntry.get(other) ?? [])].some((slot) => mine.has(slot)),
      );
      expect(sharing.length).toBe(label === "overlapping" ? 1 : 0);
      expect(sharing.every((other) => other.label === "overlapping")).toBe(true);
    }
  }

  it("gives each entry its label and entity identifier, and the label's condition holds", () => {
    for (const { registry, inventory, options, definition } of definitionCases) {
      expectLabelsHold(registry, inventory, options, definition);
    }
  });

  it("holds every kind of entry, and option values in and out of their ranges", () => {
    const labels = new Set(
      definitionCases.flatMap(({ definition }) => definition.entries.map((e) => e.label)),
    );
    expect([...labels].sort()).toEqual(["valid", ...LAYOUT_ENTRY_FAULT_LABELS].sort());
    expect(definitionCases.some(({ definition }) => definition.outOfRangeOptions.length > 0)).toBe(
      true,
    );
    let inRange = 0;
    for (const { options, definition } of definitionCases) {
      const set = definition.layoutDefinition.options;
      for (const name of ["hostSlotsPerRack", "vmSlotsPerRack", "racksPerRow"] as const) {
        const value = set?.[name];
        if (value === undefined) {
          continue;
        }
        // A value out of range counts as not set (options.ts).
        const outside = definition.outOfRangeOptions.includes(name);
        expect(definition.inEffectOptions[name]).toBe(outside ? options[name] : value);
        inRange += outside ? 0 : 1;
      }
      for (const [name, value] of Object.entries(set?.rackKindSlots ?? {})) {
        const outside = definition.outOfRangeOptions.includes(`rackKindSlots.${name}`);
        expect(definition.inEffectOptions.rackKindSlots[name as KindName]).toBe(
          outside ? options.rackKindSlots[name as KindName] : value,
        );
      }
    }
    expect(inRange).toBeGreaterThan(0);
  });

  it("holds Racks_Per_Row values outside 1 to 50, other Cloud_Connections, and shadowed definitions", () => {
    const racksPerRowValues = definitionCases.flatMap(({ definition }) =>
      definition.layoutDefinitions.flatMap(({ options }) =>
        options?.racksPerRow === undefined ? [] : [options.racksPerRow],
      ),
    );
    expect(racksPerRowValues).toContain(0);
    expect(racksPerRowValues.some((value) => value < 0)).toBe(true);
    expect(racksPerRowValues).toContain(51);
    expect(racksPerRowValues.some((value) => value > 51)).toBe(true);

    const labels = new Set<string>();
    for (const { inventory, definition } of definitionCases) {
      const primary = definition.layoutDefinition;
      expect(definition.layoutDefinitions[0]).toBe(primary);
      expect(definition.layoutDefinitions.slice(1)).toEqual(
        definition.ignored.map(({ layoutDefinition }) => layoutDefinition),
      );
      for (const { label, layoutDefinition } of definition.ignored) {
        labels.add(label);
        expect(layoutDefinition.regionName).toBe(primary.regionName);
        const ownConnection = layoutDefinition.connectionId === inventory.connectionId;
        expect(ownConnection).toBe(label === "shadowed");
        // A shadowed definition names the Data_Hall with another Racks_Per_Row.
        if (label === "shadowed") {
          expect(layoutDefinition.options?.racksPerRow).not.toBe(
            definition.inEffectOptions.racksPerRow,
          );
        }
      }
    }
    expect([...labels].sort()).toEqual(["other-connection", "shadowed"]);
    // Two definitions of one Data_Hall that both set an allowed, different Racks_Per_Row.
    expect(
      definitionCases.some(({ definition }) => {
        const first = definition.layoutDefinition.options?.racksPerRow;
        return definition.ignored.some(
          ({ label, layoutDefinition }) =>
            label === "shadowed" &&
            first !== undefined &&
            isAllowedRacksPerRow(first) &&
            isAllowedRacksPerRow(layoutDefinition.options?.racksPerRow ?? 0),
        );
      }),
    ).toBe(true);
  });
});

describe("arbLayoutInput", () => {
  it("carries the Layout_Definition of the case, or null, with the Previous_Layout case's input", () => {
    const cases = fc.sample(arbLayoutInput(), { numRuns: 60, seed: 6_410 });
    for (const c of cases) {
      expect(c.input.layoutDefinitions).toEqual(c.definition?.layoutDefinitions ?? []);
      expect(soleLayoutDefinition(c.input)).toBe(c.definition?.layoutDefinition ?? null);
      expect(c.input.inventory).toBe(c.previous.input.inventory);
      expect(c.input.previousLayout).toBe(c.previous.input.previousLayout);
      expect(c.input.hostsAbsent).toBe(c.previous.input.hostsAbsent);
      expect(c.previous.source).toBe("hand-built");
    }
    expect(cases.some(({ definition }) => definition !== undefined)).toBe(true);
    expect(cases.some(({ definition }) => definition === undefined)).toBe(true);
  });

  it("builds the Previous_Layout with a mapper that returns the design's `{ layout, skipped }`", () => {
    const mapper: LayoutMapper = (input) => {
      const result = { layout: layoutOf(stub(input)), skipped: [] as string[] };
      return result;
    };
    const cases = fc.sample(arbLayoutInput({ mapper, layoutDefinition: false }), {
      numRuns: 20,
      seed: 6_411,
    });
    for (const c of cases) {
      expect(c.previous.source).toBe("mapper");
      expect(c.input.layoutDefinitions).toEqual([]);
      expectConsistentCase(c.previous);
    }
  });
});
