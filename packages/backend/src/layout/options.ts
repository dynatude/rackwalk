// The layout options in effect for one mapping (design.md, "Layout_Mapper"; Req 3.22, 3.29).
// A pure function, no I/O.
//
// `resolveLayoutOptions` gives the contract's `LayoutOptions` with every value in effect. Each value
// is the Layout_Definition's value where the Layout_Definition of the mapping sets one (Req 3.22),
// else the value in effect without a Layout_Definition (administration, Introduction):
// - Host_Slots_Per_Rack and VM_Slots_Per_Rack, the numbers of Rack_Slots of Host_Rack and VM_Rack:
//   the Layout_Definition's value, else the registry's value, which is the Backend_Configuration's
//   value or the glossary default (design choice 16);
// - the number of Rack_Slots of every other Rack_Kind of the enabled declarations: the
//   Layout_Definition's `rackKindSlots` value, else the registry's value, which is the
//   Backend_Configuration's `rackKindSlots` value or the declared number (Req 3.29, 9.2);
// - Racks_Per_Row: the Layout_Definition's value, else the Backend_Configuration's value, else the
//   glossary default.
// The registry already applies the Backend_Configuration over the declarations
// (`inEffectSlotCount` in validate-declarations.ts), so this module adds only the Layout_Definition
// on top and does not repeat that precedence. `withLayoutDefinitionOptions` adds the
// Layout_Definition's values to options in effect without one; `resolveLayoutOptions` uses it, and
// so does the Layout_Mapper for the Data_Hall that its Layout_Definition names (task 6.3).
//
// What a Layout_Definition value has no effect on:
// - A `rackKindSlots` entry for Host_Rack or VM_Rack: their numbers of Rack_Slots are the
//   Layout_Definition's Host_Slots_Per_Rack and VM_Slots_Per_Rack (administration, Introduction).
// - A `rackKindSlots` entry for a Rack_Kind that no enabled declaration declares: the Layout holds
//   no Rack of such a kind (administration Requirement 3, criteria 22 and 26).
// - A value outside its allowed range. The requirements give no rule for it: the Layout_Parser
//   checks each uploaded file before the Layout_Mapper sees it (administration Requirement 3,
//   criteria 1 and 3), and the allowed ranges are whole numbers from 1 to 48 for every number of
//   Rack_Slots (shared glossary; Req 9.6, 9.7) and from 1 to 50 for Racks_Per_Row (shared glossary).
//   Such a value counts as not set, so the value in effect without a Layout_Definition applies.
//   Every value in effect therefore stays in its allowed range, which keeps Req 3.10 and 3.25
//   satisfiable whatever Layout_Definition the mapper receives.
// - A number of Rack_Slots that leaves an Equipment_Kind without a Rack_Kind that can hold it: where
//   the height of an Equipment_Kind exceeds the number in effect of every Rack_Kind that lists it,
//   each Layout_Definition value below that height among those Rack_Kinds counts as not set. The
//   Layout_Parser rejects such a file (administration Requirement 3, criterion 23, and its
//   decisions.md item 25), but a Layout_Definition in effect can reach this case later: one that
//   sets a Rack_Kind below the height while another Rack_Kind of the Equipment_Kind keeps enough
//   Rack_Slots, followed by a Backend_Configuration that lowers that other Rack_Kind. The
//   requirements give the Layout_Mapper no rule for it, and Req 3.10 needs a place for every
//   Equipment item, so this rule restores the values that the startup check of Req 9.8 covers.
//   Resetting a value can make another Equipment_Kind of that Rack_Kind lose its last Rack_Kind
//   with enough Rack_Slots, so the rule repeats, all failing Equipment_Kinds at once, until no
//   value changes; each round resets at least one value, so it ends. A value that leaves some
//   Equipment_Kind of the Rack_Kind too tall still applies while another Rack_Kind holds that
//   Equipment_Kind, as the Layout_Parser accepts it.
// The Backend_Configuration values need no check here: startup checks them (Req 1.22, 9.7, 9.8).
import {
  type BackendConfig,
  COMPUTE_KINDS,
  CORE_SETTING_RANGES,
  type ConnectionId,
  type DataHallId,
  type ExpectTrue,
  type KindName,
  type LayoutDefinition,
  type LayoutOptions,
} from "@rackwalk/contract";
import type { ExtensionRegistry, ResolvedDeclaration } from "../extensions/registry.js";
import { isAllowedSlotCount } from "../extensions/validate-declarations.js";
import type { WorldSettings } from "../sync/world-state.js";
import { layoutDefinitionFor } from "./map-layout.js";

/** The parts of the Backend_Configuration that the layout options read; a `BackendConfig` is one. */
export interface LayoutOptionsConfig {
  /** Host_Slots_Per_Rack; absent means the glossary default. */
  readonly hostSlotsPerRack?: number;
  /** VM_Slots_Per_Rack; absent means the glossary default. */
  readonly vmSlotsPerRack?: number;
  /** Racks_Per_Row; absent means the glossary default. */
  readonly racksPerRow?: number;
}

/** What the layout options in effect depend on. */
export interface LayoutOptionsInput {
  /**
   * The registry of the enabled Extensions, which gives the number of Rack_Slots of each Rack_Kind
   * before any Layout_Definition (Req 3.29).
   */
  readonly registry: Pick<ExtensionRegistry, "declarations" | "rackKindSlots">;
  /**
   * The Backend_Configuration, for Racks_Per_Row, and for Host_Slots_Per_Rack and VM_Slots_Per_Rack
   * while no enabled declaration declares Host_Rack or VM_Rack.
   */
  readonly config: LayoutOptionsConfig;
  /** The Layout_Definition of the mapping, or null; in hall-model always null. */
  readonly layoutDefinition: Pick<LayoutDefinition, "options"> | null;
}

/** Whether a number is an allowed Racks_Per_Row: a whole number from 1 to 50. */
export function isAllowedRacksPerRow(value: number): boolean {
  const { min, max } = CORE_SETTING_RANGES.racksPerRow;
  return Number.isInteger(value) && value >= min && value <= max;
}

/** The value of an own key of a record; a key such as `constructor` from the prototype gives none. */
function ownValue<T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined {
  return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The Layout_Definition's value where it is set and allowed, else undefined. */
function definitionValue(
  value: number | undefined,
  isAllowed: (value: number) => boolean,
): number | undefined {
  return value !== undefined && isAllowed(value) ? value : undefined;
}

function isComputeRack(name: KindName): boolean {
  return name === COMPUTE_KINDS.hostRack || name === COMPUTE_KINDS.vmRack;
}

/**
 * The layout options in effect for one mapping: the Layout_Definition's value of each option where
 * it sets one that has effect, else the value in effect without a Layout_Definition (Req 3.22,
 * 3.29). `rackKindSlots` holds every Rack_Kind of the enabled declarations other than Host_Rack and
 * VM_Rack, and nothing else.
 */
export function resolveLayoutOptions(input: LayoutOptionsInput): LayoutOptions {
  const { registry, config } = input;
  const withoutDefinition: LayoutOptions = {
    hostSlotsPerRack:
      registry.rackKindSlots(COMPUTE_KINDS.hostRack) ??
      config.hostSlotsPerRack ??
      CORE_SETTING_RANGES.hostSlotsPerRack.default,
    vmSlotsPerRack:
      registry.rackKindSlots(COMPUTE_KINDS.vmRack) ??
      config.vmSlotsPerRack ??
      CORE_SETTING_RANGES.vmSlotsPerRack.default,
    racksPerRow: config.racksPerRow ?? CORE_SETTING_RANGES.racksPerRow.default,
    // `Object.fromEntries` defines own properties, so no Rack_Kind name reaches the prototype.
    // `slotCount` is the registry's value, the one that `rackKindSlots(name)` returns.
    rackKindSlots: Object.fromEntries(
      registry.declarations.flatMap(({ rackKinds }) =>
        rackKinds
          .filter(({ name }) => !isComputeRack(name))
          .map(({ name, slotCount }): [KindName, number] => [name, slotCount]),
      ),
    ),
  };
  return withLayoutDefinitionOptions(
    withoutDefinition,
    input.layoutDefinition,
    registry.declarations,
  );
}

/**
 * The options in effect when mapping with a Layout_Definition (Req 3.22): `options`, the values in
 * effect without a Layout_Definition, with each value that the Layout_Definition sets in place,
 * except the values that the file header gives no effect. `rackKindSlots` keeps every entry of
 * `options` and gains the Layout_Definition's value of each other Rack_Kind of the declarations.
 * The Layout_Mapper receives the options without a Layout_Definition and applies this for the
 * Data_Hall that its Layout_Definition names.
 */
export function withLayoutDefinitionOptions(
  options: LayoutOptions,
  layoutDefinition: Pick<LayoutDefinition, "options"> | null,
  declarations: readonly Pick<ResolvedDeclaration, "equipmentKinds" | "rackKinds">[],
): LayoutOptions {
  const set = layoutDefinition?.options;
  if (set === undefined) {
    return options;
  }
  const rackKinds = declarations.flatMap((declaration) => declaration.rackKinds);

  // The allowed value that the Layout_Definition sets for each Rack_Kind, by Rack_Kind name.
  const definitionSlots = new Map<KindName, number>();
  const offer = (name: KindName, value: number | undefined): void => {
    const allowed = definitionValue(value, isAllowedSlotCount);
    if (allowed !== undefined) {
      definitionSlots.set(name, allowed);
    }
  };
  offer(COMPUTE_KINDS.hostRack, set.hostSlotsPerRack);
  offer(COMPUTE_KINDS.vmRack, set.vmSlotsPerRack);
  for (const { name } of rackKinds) {
    if (!isComputeRack(name)) {
      offer(name, ownValue(set.rackKindSlots, name));
    }
  }

  // The values that leave an Equipment_Kind without a Rack_Kind that can hold it count as not set.
  const slotCount = (rackKind: (typeof rackKinds)[number]): number =>
    definitionSlots.get(rackKind.name) ?? slotCountIn(options, rackKind.name) ?? rackKind.slotCount;
  for (;;) {
    const reset: KindName[] = [];
    for (const equipment of declarations.flatMap(({ equipmentKinds }) => equipmentKinds)) {
      const { height } = equipment.decl;
      const holders = rackKinds.filter((rackKind) =>
        rackKind.decl.equipmentKinds.includes(equipment.name),
      );
      if (holders.length === 0 || holders.some((rackKind) => slotCount(rackKind) >= height)) {
        continue;
      }
      for (const { name } of holders) {
        const value = definitionSlots.get(name);
        if (value !== undefined && value < height) {
          reset.push(name);
        }
      }
    }
    if (reset.length === 0) {
      break;
    }
    for (const name of reset) {
      definitionSlots.delete(name);
    }
  }

  const rackKindSlots = new Map<string, number>(Object.entries(options.rackKindSlots));
  for (const [name, value] of definitionSlots) {
    if (!isComputeRack(name)) {
      rackKindSlots.set(name, value);
    }
  }
  return {
    hostSlotsPerRack: definitionSlots.get(COMPUTE_KINDS.hostRack) ?? options.hostSlotsPerRack,
    vmSlotsPerRack: definitionSlots.get(COMPUTE_KINDS.vmRack) ?? options.vmSlotsPerRack,
    racksPerRow: definitionValue(set.racksPerRow, isAllowedRacksPerRow) ?? options.racksPerRow,
    rackKindSlots: Object.fromEntries(rackKindSlots),
  };
}

/**
 * The Racks_Per_Row in effect for a Data_Hall (Req 3.22, 8.2; design choice 18): the value of the
 * Layout_Definition in effect there where `isAllowedRacksPerRow` accepts it, else the
 * Backend_Configuration's value, else the glossary default of 20, which `settings.layoutOptions`
 * already holds (`resolveLayoutOptions`). The Layout_Definition is the one that `mapLayout` applies,
 * chosen by the same `layoutDefinitionFor`, so the served value and the mapped Rows agree.
 */
export function racksPerRowOf(
  settings: Pick<WorldSettings, "layoutOptions" | "layoutDefinitions" | "registry">,
  connectionId: ConnectionId,
  dataHall: DataHallId,
): number {
  return withLayoutDefinitionOptions(
    settings.layoutOptions,
    layoutDefinitionFor(settings.layoutDefinitions, connectionId, dataHall),
    settings.registry.declarations,
  ).racksPerRow;
}

/**
 * The number of Rack_Slots in effect for a Rack_Kind under the given options: Host_Slots_Per_Rack
 * for Host_Rack, VM_Slots_Per_Rack for VM_Rack, and the `rackKindSlots` value of every other
 * Rack_Kind, or undefined for a Rack_Kind that `rackKindSlots` does not hold. Host_Rack and VM_Rack
 * always give a number; while no enabled declaration declares them, the Layout holds no Rack of
 * either kind, so the number has no effect.
 */
export function slotCountIn(options: LayoutOptions, rackKind: KindName): number | undefined {
  if (rackKind === COMPUTE_KINDS.hostRack) {
    return options.hostSlotsPerRack;
  }
  if (rackKind === COMPUTE_KINDS.vmRack) {
    return options.vmSlotsPerRack;
  }
  return ownValue(options.rackKindSlots, rackKind);
}

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type BackendConfigFits = ExpectTrue<BackendConfig extends LayoutOptionsConfig ? true : false>;
