// Feature: hall-model, Property 15: Slot-count and Racks_Per_Row precedence.
// For all Layout_Definitions, Backend_Configurations, and Extension_Declarations, the in-effect
// slot count of each Rack_Kind and the in-effect Racks_Per_Row equal the Layout_Definition's value
// if set, else the Backend_Configuration's value if set, else the Extension_Declaration's default.
//
// **Validates: Requirements 3.22, 3.29**
//
// Each case draws the three layers independently:
// - Extension_Declarations: the Compute_Extension with the fixture Extension, the Compute_Extension
//   alone, or a set of `arbValidDeclarationSet`, with or without the Compute_Extension. The declared
//   defaults of Host_Rack and VM_Rack are the Compute_Extension's 20 and 40 (design choice 16). In
//   the generated sets, each Equipment_Kind is lowered to at most the declared number of Rack_Slots
//   of its Rack_Kind, so that every Backend_Configuration value can stay unset and startup still
//   passes (Req 9.8).
// - The Backend_Configuration: Host_Slots_Per_Rack, VM_Slots_Per_Rack, Racks_Per_Row, and the
//   `rackKindSlots` value of each other Rack_Kind, each set or unset. A set number of Rack_Slots lies
//   from the height of the tallest Equipment_Kind of the Rack_Kind to 48, and a set Racks_Per_Row
//   from 1 to 50, because startup aborts on any other value (Req 1.22, 9.7, 9.8). The registry is
//   built from this configuration with `buildExtensionRegistry`, as startup builds it.
// - The Layout_Definition: none, one that sets no option, or one whose Host_Slots_Per_Rack,
//   VM_Slots_Per_Rack, Racks_Per_Row, and `rackKindSlots` value of each other Rack_Kind are each
//   set, unset, or out of range. The set values are mostly small, so that values below the height of
//   an Equipment_Kind occur often. At times it also sets `rackKindSlots` values for Host_Rack,
//   VM_Rack, and an undeclared Rack_Kind.
//
// The oracle (`expectedSlotCount`, `expectedRacksPerRow`) is written from the property. The
// exceptions that options.ts documents are explicit in `definitionSlotCount` and
// `definitionRacksPerRow`:
// - A Layout_Definition value outside its allowed range counts as not set. The ranges are whole
//   numbers from 1 to 48 for every number of Rack_Slots and from 1 to 50 for Racks_Per_Row (shared
//   glossary), and the Layout_Parser rejects a file with any other value (administration
//   Requirement 3, criteria 1 and 3).
// - A Layout_Definition number of Rack_Slots below the height of an Equipment_Kind that the Rack_Kind
//   holds counts as not set. The Layout_Parser rejects such a file (administration Requirement 3,
//   criterion 23), and the Equipment would have no Rack (Req 3.10). Every declaration here gives
//   each Equipment_Kind exactly one Rack_Kind, which the case generator checks, so the rule of
//   options.ts reduces to this one comparison. That rule applies where no Rack_Kind of the
//   Equipment_Kind keeps enough Rack_Slots and repeats until stable; Equipment_Kinds of several
//   Rack_Kinds, where the repetition matters, are not generated here.
// - The Layout_Definition's values for Host_Rack and VM_Rack are its Host_Slots_Per_Rack and
//   VM_Slots_Per_Rack. A `rackKindSlots` entry for Host_Rack, VM_Rack, or an undeclared Rack_Kind
//   has no effect (administration, Introduction; administration Requirement 3, criterion 26).
// - No Extension_Declaration declares Racks_Per_Row, so its last layer is the glossary default, 20.
//
// Each case checks:
// 1. `resolveLayoutOptions` with and without the Layout_Definition: `slotCountIn` gives the expected
//    number of Rack_Slots for every Rack_Kind of the enabled declarations, and `racksPerRow` is the
//    expected Racks_Per_Row.
// 2. The Layout that `mapLayout` produces for an Inventory of those kinds, given the options without
//    the Layout_Definition, as the Inventory_Service gives them: every Rack reports the expected
//    number of Rack_Slots of its Rack_Kind as its `slotCount`, and no Row holds more Racks than the
//    expected Racks_Per_Row or a Rack at a higher position. The Layout_Definition applies to the
//    Data_Hall that it names (administration Requirement 3, criterion 17), so that Data_Hall expects
//    the values with the Layout_Definition and every other Data_Hall the values without it. Half of
//    the cases map onto a Previous_Layout that an earlier mapping produced under another
//    Backend_Configuration, so the Racks kept from it must report the numbers now in effect.
//
// The test collects every violation of a case, so that a counterexample reports all of them at once.
import {
  COMPUTE_KINDS,
  type DataHall,
  type EquipmentKindDecl,
  type ExtensionDeclaration,
  type ExtensionModule,
  type Inventory,
  type KindName,
  type Layout,
  type LayoutDefinition,
  type LayoutOptions,
  type RackKindDecl,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbValidDeclarationSet,
  type DeclarationSetCase,
} from "../../test/support/arb/declarations.js";
import { arbInventory, registryForDeclarationSet } from "../../test/support/arb/inventory.js";
import { fixtureExtension } from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type RegistryConfig,
} from "../extensions/registry.js";
import { mapLayout } from "./map-layout.js";
import { type LayoutOptionsConfig, resolveLayoutOptions, slotCountIn } from "./options.js";

// ---------------------------------------------------------------------------------------------
// Ranges and defaults of the shared glossary
// ---------------------------------------------------------------------------------------------

interface WholeRange {
  readonly min: number;
  readonly max: number;
}

/** The allowed numbers of Rack_Slots of every Rack_Kind (shared glossary; Req 9.6, 9.7). */
const SLOT_RANGE: WholeRange = { min: 1, max: 48 };

/** The allowed values of Racks_Per_Row and its default (shared glossary). */
const RACKS_PER_ROW = { min: 1, max: 50, default: 20 } as const;

/** A Rack_Kind that no declaration declares, for Layout_Definition entries without effect. */
const UNDECLARED_RACK_KIND = "Undeclared_Rack_Kind" as KindName;

/**
 * Each case builds up to two registries and maps twice; several times slower while `npm test` runs
 * every test file in parallel, past Vitest's default of 5 seconds.
 */
const TEST_TIMEOUT_MS = 60_000;

// ---------------------------------------------------------------------------------------------
// The layers
// ---------------------------------------------------------------------------------------------

/** The parts of the Backend_Configuration that the registry and the layout options read. */
type BackendConfiguration = RegistryConfig & LayoutOptionsConfig;

/** A layer's numbers of Rack_Slots, as the Backend_Configuration and the Layout_Definition hold them. */
interface SlotSettings {
  readonly hostSlotsPerRack?: number;
  readonly vmSlotsPerRack?: number;
  readonly rackKindSlots?: Readonly<Record<string, number>>;
}

/** The three layers of one mapping. */
interface Layers {
  /** The enabled Extension modules, whose declarations give the declared defaults. */
  readonly modules: readonly ExtensionModule[];
  readonly config: BackendConfiguration;
  /** The Layout_Definition's options; undefined where there is none or it sets no option. */
  readonly definition: Partial<LayoutOptions> | undefined;
}

interface PrecedenceCase {
  readonly modules: readonly ExtensionModule[];
  readonly config: BackendConfiguration;
  /** The registry that `buildExtensionRegistry` builds from `config` and `modules`. */
  readonly registry: ExtensionRegistry;
  /** A Layout_Definition of one Data_Hall of the Inventory, which lists no Row and no entry. */
  readonly layoutDefinition: LayoutDefinition | null;
  readonly inventory: Inventory;
  /**
   * The Backend_Configuration of an earlier mapping whose Layout is the Previous_Layout, or
   * undefined for an empty Previous_Layout.
   */
  readonly earlierConfig: BackendConfiguration | undefined;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

function isWholeIn(value: number, range: WholeRange): boolean {
  return Number.isInteger(value) && value >= range.min && value <= range.max;
}

function isComputeRack(name: KindName): boolean {
  return name === COMPUTE_KINDS.hostRack || name === COMPUTE_KINDS.vmRack;
}

function rackKindsOf(modules: readonly ExtensionModule[]): RackKindDecl[] {
  return modules.flatMap(({ declaration }) => declaration.rackKinds);
}

function equipmentKindsOf(modules: readonly ExtensionModule[]): EquipmentKindDecl[] {
  return modules.flatMap(({ declaration }) => declaration.equipmentKinds);
}

/** The height of the tallest Equipment_Kind that the Rack_Kind lists, or 0 where it lists none. */
function tallestEquipment(
  rackKind: Pick<RackKindDecl, "equipmentKinds">,
  modules: readonly ExtensionModule[],
): number {
  return Math.max(
    0,
    ...equipmentKindsOf(modules)
      .filter(({ name }) => rackKind.equipmentKinds.includes(name))
      .map(({ height }) => height),
  );
}

/** The smallest number of Rack_Slots of the Rack_Kind that startup accepts (Req 9.7, 9.8). */
function smallestAccepted(name: KindName, modules: readonly ExtensionModule[]): number {
  const rackKind = rackKindsOf(modules).find((kind) => kind.name === name);
  return Math.max(SLOT_RANGE.min, rackKind === undefined ? 0 : tallestEquipment(rackKind, modules));
}

/** The entries of the names whose values are set. */
function setEntries(
  names: readonly KindName[],
  values: readonly (number | undefined)[],
): [KindName, number][] {
  return names.flatMap((name, index): [KindName, number][] => {
    const value = values[index];
    return value === undefined ? [] : [[name, value]];
  });
}

function registryOf(
  config: BackendConfiguration,
  modules: readonly ExtensionModule[],
): ExtensionRegistry {
  const result = buildExtensionRegistry(config, modules);
  if (!result.ok) {
    throw new Error(
      `The generated Backend_Configuration fails startup: ${result.faults
        .map((fault) => fault.message)
        .join("; ")}`,
    );
  }
  return result.registry;
}

function isNamedBy(
  definition: LayoutDefinition | null,
  hall: Pick<DataHall, "connectionId" | "regionName">,
): boolean {
  return (
    definition !== null &&
    definition.connectionId === hall.connectionId &&
    definition.regionName === hall.regionName
  );
}

// ---------------------------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------------------------

/**
 * The value that a layer sets for the Rack_Slots of a Rack_Kind: Host_Slots_Per_Rack for Host_Rack,
 * VM_Slots_Per_Rack for VM_Rack, and the `rackKindSlots` value of every other Rack_Kind.
 */
function slotSetting(layer: SlotSettings | undefined, rackKind: KindName): number | undefined {
  if (rackKind === COMPUTE_KINDS.hostRack) {
    return layer?.hostSlotsPerRack;
  }
  if (rackKind === COMPUTE_KINDS.vmRack) {
    return layer?.vmSlotsPerRack;
  }
  return ownValue(layer?.rackKindSlots, rackKind);
}

/** The Layout_Definition's number of Rack_Slots of the Rack_Kind where it counts as set. */
function definitionSlotCount(rackKind: RackKindDecl, layers: Layers): number | undefined {
  const value = slotSetting(layers.definition, rackKind.name);
  // Exception: a value outside its allowed range counts as not set.
  if (value === undefined || !isWholeIn(value, SLOT_RANGE)) {
    return undefined;
  }
  // Exception: a value below the height of an Equipment_Kind that the Rack_Kind holds counts as not
  // set (administration Requirement 3, criterion 23).
  return value >= tallestEquipment(rackKind, layers.modules) ? value : undefined;
}

/** The Layout_Definition's Racks_Per_Row where it counts as set. */
function definitionRacksPerRow(layers: Layers): number | undefined {
  const value = layers.definition?.racksPerRow;
  // Exception: a value outside its allowed range counts as not set.
  return value !== undefined && isWholeIn(value, RACKS_PER_ROW) ? value : undefined;
}

/**
 * Property 15 for one Rack_Kind: the Layout_Definition's value if set, else the
 * Backend_Configuration's value if set, else the Extension_Declaration's default.
 */
function expectedSlotCount(rackKind: RackKindDecl, layers: Layers): number {
  return (
    definitionSlotCount(rackKind, layers) ??
    slotSetting(layers.config, rackKind.name) ??
    rackKind.declaredSlotCount
  );
}

/** Property 15 for Racks_Per_Row, whose last layer is the glossary default. */
function expectedRacksPerRow(layers: Layers): number {
  return definitionRacksPerRow(layers) ?? layers.config.racksPerRow ?? RACKS_PER_ROW.default;
}

/** The values in effect that the oracle expects. */
interface Expected {
  /** The number of Rack_Slots of each Rack_Kind of the enabled declarations. */
  readonly slots: ReadonlyMap<KindName, number>;
  readonly racksPerRow: number;
}

function expectedInEffect(layers: Layers): Expected {
  return {
    slots: new Map(
      rackKindsOf(layers.modules).map((rackKind) => [
        rackKind.name,
        expectedSlotCount(rackKind, layers),
      ]),
    ),
    racksPerRow: expectedRacksPerRow(layers),
  };
}

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

/** The declaration with each Equipment_Kind at most as tall as the declared Rack_Slots of its Rack_Kinds. */
function withinDeclaredSlots(declaration: ExtensionDeclaration): ExtensionDeclaration {
  const declared = new Map(
    declaration.rackKinds.map(({ name, declaredSlotCount }) => [name, declaredSlotCount]),
  );
  return {
    ...declaration,
    equipmentKinds: declaration.equipmentKinds.map((equipment) => ({
      ...equipment,
      height: Math.min(
        equipment.height,
        ...equipment.rackKinds.map((name) => declared.get(name) ?? equipment.height),
      ),
    })),
  };
}

/** The modules of a generated declaration set, as `registryForDeclarationSet` compiles them. */
function modulesOfDeclarationSet(c: DeclarationSetCase): ExtensionModule[] {
  return registryForDeclarationSet(c).declarations.map(({ module: extensionModule }) => ({
    ...extensionModule,
    declaration: withinDeclaredSlots(extensionModule.declaration),
  }));
}

/** The modules, after checking that each Equipment_Kind has one Rack_Kind, as the oracle assumes. */
function withOneRackKindEach(modules: readonly ExtensionModule[]): readonly ExtensionModule[] {
  for (const equipment of equipmentKindsOf(modules)) {
    if (equipment.rackKinds.length !== 1) {
      throw new Error(`${equipment.name} has ${equipment.rackKinds.length} Rack_Kinds, not 1`);
    }
  }
  return modules;
}

const arbModules: fc.Arbitrary<readonly ExtensionModule[]> = fc
  .oneof(
    { arbitrary: fc.constant([computeExtension, fixtureExtension]), weight: 2 },
    { arbitrary: fc.constant([computeExtension]), weight: 1 },
    { arbitrary: arbValidDeclarationSet.map(modulesOfDeclarationSet), weight: 3 },
  )
  .map(withOneRackKindEach);

/** A whole number from `min` to `max`, mostly near `min`. */
function arbSmallCount(min: number, max: number): fc.Arbitrary<number> {
  return fc.oneof(
    { arbitrary: fc.integer({ min, max: Math.min(max, min + 3) }), weight: 3 },
    { arbitrary: fc.integer({ min, max }), weight: 1 },
  );
}

/** The value, or unset one time in three. */
function arbSetOrUnset(arbitrary: fc.Arbitrary<number>): fc.Arbitrary<number | undefined> {
  return fc.option(arbitrary, { nil: undefined, freq: 3 });
}

/** A Backend_Configuration that enables every module, with each value set or unset. */
function arbBackendConfiguration(
  modules: readonly ExtensionModule[],
): fc.Arbitrary<BackendConfiguration> {
  const others = rackKindsOf(modules)
    .map(({ name }) => name)
    .filter((name) => !isComputeRack(name));
  const slots = (name: KindName) =>
    arbSetOrUnset(arbSmallCount(smallestAccepted(name, modules), SLOT_RANGE.max));
  return fc
    .record({
      hostSlotsPerRack: slots(COMPUTE_KINDS.hostRack),
      vmSlotsPerRack: slots(COMPUTE_KINDS.vmRack),
      racksPerRow: arbSetOrUnset(arbSmallCount(RACKS_PER_ROW.min, RACKS_PER_ROW.max)),
      rackKindSlots: fc.tuple(...others.map(slots)),
    })
    .map(({ hostSlotsPerRack, vmSlotsPerRack, racksPerRow, rackKindSlots }) => {
      const configured = setEntries(others, rackKindSlots);
      return {
        extensions: Object.fromEntries(
          modules.map(({ declaration }) => [declaration.name, { enabled: true }]),
        ),
        ...(hostSlotsPerRack !== undefined ? { hostSlotsPerRack } : {}),
        ...(vmSlotsPerRack !== undefined ? { vmSlotsPerRack } : {}),
        ...(racksPerRow !== undefined ? { racksPerRow } : {}),
        ...(configured.length > 0 ? { rackKindSlots: Object.fromEntries(configured) } : {}),
      };
    });
}

/** A Layout_Definition number of Rack_Slots: unset, in range (at times too short), or out of range. */
const arbDefinitionSlots: fc.Arbitrary<number | undefined> = fc.oneof(
  { arbitrary: fc.constant(undefined), weight: 2 },
  { arbitrary: arbSmallCount(SLOT_RANGE.min, SLOT_RANGE.max), weight: 4 },
  { arbitrary: fc.constantFrom(0, -1, 49, 60, 2.5, Number.NaN), weight: 1 },
);

/** A Layout_Definition Racks_Per_Row: unset, in range, or out of range. */
const arbDefinitionRacksPerRow: fc.Arbitrary<number | undefined> = fc.oneof(
  { arbitrary: fc.constant(undefined), weight: 2 },
  { arbitrary: arbSmallCount(RACKS_PER_ROW.min, RACKS_PER_ROW.max), weight: 4 },
  { arbitrary: fc.constantFrom(0, -3, 51, 75, 1.5, Number.NaN), weight: 1 },
);

/** The `rackKindSlots` names whose entries have no effect: Host_Rack, VM_Rack, and an undeclared one. */
const NO_EFFECT_NAMES: readonly KindName[] = [
  COMPUTE_KINDS.hostRack,
  COMPUTE_KINDS.vmRack,
  UNDECLARED_RACK_KIND,
];

/** The options of a Layout_Definition for the modules' Rack_Kinds, each set, unset, or out of range. */
function arbDefinitionOptions(
  modules: readonly ExtensionModule[],
): fc.Arbitrary<Partial<LayoutOptions>> {
  const others = rackKindsOf(modules)
    .map(({ name }) => name)
    .filter((name) => !isComputeRack(name));
  return fc
    .record({
      hostSlotsPerRack: arbDefinitionSlots,
      vmSlotsPerRack: arbDefinitionSlots,
      racksPerRow: arbDefinitionRacksPerRow,
      rackKindSlots: fc.tuple(...others.map(() => arbDefinitionSlots)),
      noEffect: fc.tuple(
        ...NO_EFFECT_NAMES.map(() =>
          fc.option(arbSmallCount(SLOT_RANGE.min, SLOT_RANGE.max), { nil: undefined, freq: 2 }),
        ),
      ),
    })
    .map(({ hostSlotsPerRack, vmSlotsPerRack, racksPerRow, rackKindSlots, noEffect }) => {
      const entries = [
        ...setEntries(NO_EFFECT_NAMES, noEffect),
        ...setEntries(others, rackKindSlots),
      ];
      return {
        ...(hostSlotsPerRack !== undefined ? { hostSlotsPerRack } : {}),
        ...(vmSlotsPerRack !== undefined ? { vmSlotsPerRack } : {}),
        ...(racksPerRow !== undefined ? { racksPerRow } : {}),
        ...(entries.length > 0 ? { rackKindSlots: Object.fromEntries(entries) } : {}),
      };
    });
}

/**
 * A Layout_Definition of one Data_Hall of the Inventory with the options, or null. It lists no Row,
 * no Rack, and no entry, so only its options take effect.
 */
function layoutDefinitionOf(
  inventory: Inventory,
  options: Partial<LayoutOptions> | undefined | null,
  regionPick: number,
): LayoutDefinition | null {
  if (options === null) {
    return null;
  }
  const regionNames = [...new Set(inventory.regions.map(({ name }) => name))];
  return {
    connectionId: inventory.connectionId,
    regionName: regionNames[regionPick % Math.max(1, regionNames.length)] ?? "region-without-hall",
    ...(options !== undefined ? { options } : {}),
    rows: [],
    racks: [],
    entries: [],
  };
}

const arbPrecedenceCase: fc.Arbitrary<PrecedenceCase> = arbModules.chain((modules) =>
  fc
    .record({
      config: arbBackendConfiguration(modules),
      earlierConfig: fc.option(arbBackendConfiguration(modules), { nil: undefined, freq: 2 }),
      // null: no Layout_Definition; undefined: a Layout_Definition that sets no option.
      definitionOptions: fc.oneof(
        { arbitrary: fc.constant(null), weight: 1 },
        { arbitrary: fc.constant(undefined), weight: 1 },
        { arbitrary: arbDefinitionOptions(modules), weight: 5 },
      ),
      regionPick: fc.nat({ max: 1_000 }),
    })
    .chain(({ config, earlierConfig, definitionOptions, regionPick }) => {
      const registry = registryOf(config, modules);
      return arbInventory({ registry, minConnections: 1, maxConnections: 1 }).map(
        ({ inventories }): PrecedenceCase => {
          const [inventory] = inventories;
          if (inventory === undefined) {
            throw new Error("arbInventory gave no Cloud_Connection");
          }
          return {
            modules,
            config,
            registry,
            layoutDefinition: layoutDefinitionOf(inventory, definitionOptions, regionPick),
            inventory,
            earlierConfig,
          };
        },
      );
    }),
);

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** Check 1: the options that `resolveLayoutOptions` gives against the expected values. */
function optionViolations(
  c: PrecedenceCase,
  layoutDefinition: LayoutDefinition | null,
  expected: Expected,
  label: string,
): string[] {
  const options = resolveLayoutOptions({
    registry: c.registry,
    config: c.config,
    layoutDefinition,
  });
  const violations: string[] = [];
  for (const [rackKind, slots] of expected.slots) {
    const actual = slotCountIn(options, rackKind);
    if (actual !== slots) {
      violations.push(`${label}: ${rackKind} has ${actual} Rack_Slots, expected ${slots}`);
    }
  }
  if (options.racksPerRow !== expected.racksPerRow) {
    violations.push(
      `${label}: Racks_Per_Row is ${options.racksPerRow}, expected ${expected.racksPerRow}`,
    );
  }
  return violations;
}

/** Check 2: every Rack's `slotCount` and every Row's Racks against the expected values. */
function layoutViolations(layout: Layout, expectedIn: (hall: DataHall) => Expected): string[] {
  const violations: string[] = [];
  for (const hall of layout.dataHalls) {
    const expected = expectedIn(hall);
    for (const row of hall.rows) {
      const where = `${hall.regionName}, Row ${row.position}`;
      if (row.racks.length > expected.racksPerRow) {
        violations.push(
          `${where} holds ${row.racks.length} Racks, Racks_Per_Row is ${expected.racksPerRow}`,
        );
      }
      for (const rack of row.racks) {
        if (rack.position > expected.racksPerRow) {
          violations.push(
            `${where}: Rack at position ${rack.position}, Racks_Per_Row is ${expected.racksPerRow}`,
          );
        }
        const slots = expected.slots.get(rack.rackKind);
        if (rack.slotCount !== slots) {
          violations.push(
            `${where}, Rack ${rack.position} (${rack.rackKind}) has slotCount ${rack.slotCount}, expected ${slots}`,
          );
        }
      }
    }
  }
  return violations;
}

/** A mapping with the options without the Layout_Definition, as the Inventory_Service gives them. */
function mapWith(
  inventory: Inventory,
  registry: ExtensionRegistry,
  config: BackendConfiguration,
  layoutDefinition: LayoutDefinition | null,
  previousLayout: Layout,
): Layout {
  return mapLayout({
    inventory,
    layoutDefinitions: layoutDefinition === null ? [] : [layoutDefinition],
    previousLayout,
    options: resolveLayoutOptions({ registry, config, layoutDefinition: null }),
    declarations: registry.declarations,
    hostsAbsent: false,
  }).layout;
}

interface CaseResult {
  readonly withDefinition: Expected;
  readonly withoutDefinition: Expected;
  readonly previousLayout: Layout;
  readonly layout: Layout;
  readonly violations: readonly string[];
}

function runCase(c: PrecedenceCase): CaseResult {
  const layers = { modules: c.modules, config: c.config };
  const withDefinition = expectedInEffect({ ...layers, definition: c.layoutDefinition?.options });
  const withoutDefinition = expectedInEffect({ ...layers, definition: undefined });

  const emptyLayout: Layout = { dataHalls: [] };
  const previousLayout =
    c.earlierConfig === undefined
      ? emptyLayout
      : mapWith(
          c.inventory,
          registryOf(c.earlierConfig, c.modules),
          c.earlierConfig,
          null,
          emptyLayout,
        );
  const layout = mapWith(c.inventory, c.registry, c.config, c.layoutDefinition, previousLayout);

  return {
    withDefinition,
    withoutDefinition,
    previousLayout,
    layout,
    violations: [
      ...optionViolations(c, c.layoutDefinition, withDefinition, "with the Layout_Definition"),
      ...optionViolations(c, null, withoutDefinition, "without the Layout_Definition"),
      ...layoutViolations(layout, (hall) =>
        isNamedBy(c.layoutDefinition, hall) ? withDefinition : withoutDefinition,
      ),
    ],
  };
}

// ---------------------------------------------------------------------------------------------
// What the cases reach
// ---------------------------------------------------------------------------------------------

/** The layer of a Layout_Definition value: counted, too short, out of range, or unset. */
function definitionSlotLabel(rackKind: RackKindDecl, layers: Layers): string {
  const value = slotSetting(layers.definition, rackKind.name);
  if (value === undefined) {
    return "Layout_Definition unset";
  }
  if (!isWholeIn(value, SLOT_RANGE)) {
    return "Layout_Definition out of range";
  }
  return definitionSlotCount(rackKind, layers) === undefined
    ? "Layout_Definition too short"
    : "Layout_Definition set";
}

/** The labels of what one case reaches, for the coverage test. */
function reachedBy(c: PrecedenceCase, result: CaseResult): string[] {
  const layers: Layers = {
    modules: c.modules,
    config: c.config,
    definition: c.layoutDefinition?.options,
  };
  const labels: string[] = [];
  for (const rackKind of rackKindsOf(c.modules)) {
    const configured = slotSetting(c.config, rackKind.name) !== undefined;
    labels.push(
      `slots: ${definitionSlotLabel(rackKind, layers)}, Backend_Configuration ${configured ? "set" : "unset"}`,
    );
  }
  const racksPerRow = layers.definition?.racksPerRow;
  const definitionLabel =
    racksPerRow === undefined
      ? "unset"
      : definitionRacksPerRow(layers) === undefined
        ? "out of range"
        : "set";
  labels.push(
    `Racks_Per_Row: Layout_Definition ${definitionLabel}, Backend_Configuration ${
      c.config.racksPerRow !== undefined ? "set" : "unset"
    }`,
  );
  if (
    NO_EFFECT_NAMES.some((name) => ownValue(layers.definition?.rackKindSlots, name) !== undefined)
  ) {
    labels.push("rackKindSlots entry without effect");
  }

  const previousSlots = new Map<string, number>();
  for (const hall of result.previousLayout.dataHalls) {
    for (const rack of hall.rows.flatMap(({ racks }) => racks)) {
      previousSlots.set(`${hall.id}/${rack.id}`, rack.slotCount);
    }
  }
  for (const hall of result.layout.dataHalls) {
    const expected = isNamedBy(c.layoutDefinition, hall)
      ? result.withDefinition
      : result.withoutDefinition;
    for (const row of hall.rows) {
      if (row.racks.length > 0) {
        labels.push(
          isNamedBy(c.layoutDefinition, hall)
            ? "Racks in the named Data_Hall"
            : "Racks in another Data_Hall",
        );
      }
      if (row.racks.length === expected.racksPerRow && expected.racksPerRow > 1) {
        labels.push("a Row holding Racks_Per_Row Racks");
      }
      for (const rack of row.racks) {
        const previous = previousSlots.get(`${hall.id}/${rack.id}`);
        if (previous !== undefined && previous !== rack.slotCount) {
          labels.push("a kept Rack with a new slotCount");
        }
      }
    }
  }
  return labels;
}

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: hall-model, Property 15: Slot-count and Racks_Per_Row precedence", () => {
  it(
    "uses the Layout_Definition's value if set, else the Backend_Configuration's, else the declared default, in the options and in every Rack and Row of the Layout",
    () => {
      fc.assert(
        fc.property(arbPrecedenceCase, (c) => {
          expect(runCase(c).violations).toEqual([]);
        }),
        { numRuns: 200 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  it(
    "generates every combination of set, unset, out-of-range, and too-short values, full Rows, and kept Racks whose slotCount changes",
    () => {
      const reached = new Set(
        fc
          .sample(arbPrecedenceCase, { numRuns: 300, seed: 15_022 })
          .flatMap((c) => reachedBy(c, runCase(c))),
      );
      const definitionSlotLabels = [
        "Layout_Definition set",
        "Layout_Definition too short",
        "Layout_Definition out of range",
        "Layout_Definition unset",
      ];
      const expected = [
        ...definitionSlotLabels.flatMap((label) => [
          `slots: ${label}, Backend_Configuration set`,
          `slots: ${label}, Backend_Configuration unset`,
        ]),
        ...["set", "out of range", "unset"].flatMap((label) => [
          `Racks_Per_Row: Layout_Definition ${label}, Backend_Configuration set`,
          `Racks_Per_Row: Layout_Definition ${label}, Backend_Configuration unset`,
        ]),
        "rackKindSlots entry without effect",
        "Racks in the named Data_Hall",
        "Racks in another Data_Hall",
        "a Row holding Racks_Per_Row Racks",
        "a kept Rack with a new slotCount",
      ];
      expect(expected.filter((label) => !reached.has(label))).toEqual([]);
    },
    TEST_TIMEOUT_MS,
  );
});
