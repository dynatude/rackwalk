// The Extension_Declaration validator (design.md, "Extension_Registry" and Error Handling,
// "Startup faults"; Req 1.28, 9.3 to 9.8, 9.23, 9.26, 9.30, vm-operations Req 3.17, and
// network-topology Req 8.3, 10.11, and 11.16, and hall-polish Req 11.14). A pure function, no I/O.
//
// The Extension_Registry runs it at startup over the declarations of the enabled Extensions and the
// Backend_Configuration values whose ranges the declarations give: the configured numbers of
// Rack_Slots, the Extension settings, and the simulation counts of each Cloud_Connection with the
// Simulated_Adapter. It returns the declarations where it finds no fault, and otherwise every fault
// it finds, each as a structured value whose message names the Extension, the kinds, and the value
// or the allowed range. The inputs hold no credential, so no message can hold one.
//
// Kind names are unique across all kinds of all enabled declarations, and a declaration may name
// the kinds of another enabled Extension (decisions.md item 21). A reference resolves only to a
// kind of the expected category among the enabled declarations, so a declaration that names a kind
// of a disabled Extension, such as Host_Server while the Compute_Extension is disabled, stops
// startup (Req 9.4; design choice 16).
//
// One fault does not bring further faults with it: the membership check passes over kinds that no
// enabled declaration declares, which the reference check reports, and the height check passes over
// an Equipment_Kind held by a Rack_Kind whose number of Rack_Slots in effect is itself at fault.
import {
  COMPUTE_KINDS,
  type ComponentKindDecl,
  type EquipmentKindDecl,
  type ExtensionDeclaration,
  type FeatureId,
  type FieldDecl,
  HEALTH_RULE_SUMMARY_MAX_LENGTH,
  HEALTH_RULE_SUMMARY_MIN_LENGTH,
  type KindName,
  type LinkKindDecl,
  type OperationDecl,
  type OperationName,
  parseImpactTemplate,
  RACK_POSITIONS,
  RACK_SLOT_COUNT_RANGE,
  type RackKindDecl,
  type SimulationFaultDecl,
  TEXT_FORMS,
} from "@rackwalk/contract";
import { COMPUTE_EXTENSION_NAME } from "./compute-name.js";

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

/** The numbers of Rack_Slots that the Backend_Configuration sets (Req 1.19, 9.2). */
export interface ConfiguredSlotCounts {
  /** Host_Slots_Per_Rack, the number of Rack_Slots of Host_Rack (design choice 16). */
  readonly hostSlotsPerRack: number;
  /** VM_Slots_Per_Rack, the number of Rack_Slots of VM_Rack (design choice 16). */
  readonly vmSlotsPerRack: number;
  /**
   * The `rackKindSlots` of the Backend_Configuration: the number of Rack_Slots of each other
   * Rack_Kind that it sets, by Rack_Kind name. An entry for Host_Rack or VM_Rack has no effect,
   * and the Backend_Configuration schema rejects one.
   */
  readonly rackKindSlots: Readonly<Record<string, number>>;
}

/** The simulation counts that the Simulated_Adapter settings of one Cloud_Connection set (Req 1.26). */
export interface ConfiguredSimulationCounts {
  /** The name of the Cloud_Connection, which a fault names. */
  readonly connection: string;
  /** The `extensionCounts` of the settings: each count by Extension name and count name. */
  readonly extensionCounts: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

/** What the validator checks. */
export interface DeclarationValidationInput extends ConfiguredSlotCounts {
  /** The declarations of the enabled Extensions. */
  readonly declarations: readonly ExtensionDeclaration[];
  /** The `settings` of each Extension's section of the Backend_Configuration, by Extension name. */
  readonly settings: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** The simulation counts of each Cloud_Connection with the Simulated_Adapter. */
  readonly simulationCounts: readonly ConfiguredSimulationCounts[];
}

// ---------------------------------------------------------------------------------------------
// Faults and results
// ---------------------------------------------------------------------------------------------

/** The startup faults that the validator finds, in the order in which it reports them. */
export const DECLARATION_FAULT_TYPES = [
  /** A kind name that the enabled declarations declare more than once, in any categories (Req 9.3). */
  "duplicate-kind",
  /** A kind named by a declared kind that no enabled declaration declares in that role (Req 9.4). */
  "undeclared-kind",
  /** An Equipment_Kind and a Rack_Kind that disagree about holding each other (Req 9.5). */
  "rack-membership-mismatch",
  /** A declared number of Rack_Slots outside 1 to 48 (Req 9.6). */
  "declared-slot-count",
  /** A configured number of Rack_Slots outside 1 to 48 (Req 9.7). */
  "configured-slot-count",
  /** An Equipment_Kind taller than the Rack_Slots in effect of every Rack_Kind that holds it (Req 9.8). */
  "equipment-too-tall",
  /** A Rack position other than first, middle, or last (Req 9.23). */
  "rack-position",
  /** A configured Extension setting outside its declared range (Req 9.26). */
  "setting-out-of-range",
  /** A configured simulation count outside its declared range (Req 1.28). */
  "simulation-count-out-of-range",
  /** More than one fallback kind among the enabled declarations (Req 9.30). */
  "multiple-fallback-kinds",
  /** A membership Association_Kind among the Health_Signal inputs of a Component_Kind or an entity kind (Req 9.37). */
  "membership-health-input",
  /**
   * A field with a text form whose `valueType` is neither `string` nor `string-list`, or with a
   * text form that does not exist (network-topology Req 10.11).
   */
  "field-text-form",
  /**
   * A simulation fault whose `criticalSpreadsAlong` is given on a kind other than a Component_Kind
   * of the declaration, without `critical` values, or with a name that is no Link_Kind of the
   * declaration connecting the fault's Component_Kind (network-topology Req 11.16; design choice 8).
   */
  "simulation-fault-spread",
  /** A default Health_Rule whose summary is not 1 to 80 characters long (hall-polish Req 11.14). */
  "health-rule-summary",
  /** An Operation name that the enabled declarations declare more than once (vm-operations Req 3.17). */
  "duplicate-operation",
  /** An Operation whose target kind is no entity kind or Component_Kind of an enabled declaration. */
  "operation-target-kind",
  /** An Operation whose validity table names a state field that its target kind does not declare. */
  "operation-state-field",
  /**
   * An Operation with `entityState` or `conflictsWith` on an entity kind target, or whose
   * `entityState` or `conflictsWith` names a field or Operations of no entity kind that its
   * Component_Kind belongs to.
   */
  "operation-entity-part",
  /** An Operation assigned to a Capability_Set feature that no enabled declaration declares. */
  "operation-feature",
  /** An Operation outside the Compute_Extension without a pending value (vm-operations design choice 2). */
  "operation-pending-value",
  /** An impact statement that does not parse or that names a field its target or entity does not declare. */
  "operation-impact-statement",
] as const;

export type DeclarationFaultType = (typeof DECLARATION_FAULT_TYPES)[number];

/** An allowed range of numbers, both ends included. */
export interface AllowedRange {
  readonly min: number;
  readonly max: number;
}

/** One startup fault. Every field is declaration or configuration data that holds no credential. */
export interface DeclarationFault {
  readonly type: DeclarationFaultType;
  /**
   * The names of the Extensions that the fault concerns: the declaring Extension first, then the
   * Extension of each other kind concerned. Every declaring Extension for `multiple-fallback-kinds`.
   */
  readonly extensions: readonly string[];
  /**
   * The names of the kinds that the fault concerns, the declared kind first: for
   * `undeclared-kind`, the declared kind and the undeclared kind; for `rack-membership-mismatch`,
   * the declared kind and the kind it disagrees with; for `equipment-too-tall`, the Equipment_Kind
   * and each Rack_Kind that holds it; for `multiple-fallback-kinds`, every fallback kind. Empty for
   * the setting and simulation count faults.
   */
  readonly kinds: readonly KindName[];
  /**
   * The name of the Extension setting or simulation count, or of Host_Slots_Per_Rack or
   * VM_Slots_Per_Rack where one of them is at fault.
   */
  readonly setting?: string;
  /** For the Operation faults: the name of the Operation at fault. */
  readonly operation?: string;
  /** For `field-text-form`: the name of the field at fault. */
  readonly field?: string;
  /** For `health-rule-summary`: the identifier of the Health_Rule at fault. */
  readonly healthRule?: string;
  /** For `simulation-count-out-of-range`: the Cloud_Connection whose settings set the count. */
  readonly connection?: string;
  /** The value at fault: a number of Rack_Slots, a height, a Rack position, a setting, or a count. */
  readonly value?: number | string;
  /** The allowed range, for the faults of a number outside its range. */
  readonly range?: AllowedRange;
  /** The allowed values, for `rack-position`. */
  readonly allowedValues?: readonly string[];
  /** A message that names the Extension, the kinds, and the value or the allowed range. */
  readonly message: string;
}

/** The validated declarations, or every fault that the validator found. */
export type DeclarationValidationResult =
  | { readonly ok: true; readonly declarations: readonly ExtensionDeclaration[] }
  | { readonly ok: false; readonly faults: readonly DeclarationFault[] };

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------
// Above the checks, because module-level constants below use `num` at load time.

/** The value of an own key of a record; a key such as `constructor` from the prototype gives none. */
function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

const numberFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 20 });

/** A number as message text, with thousands separators, such as `20,000`. */
function num(value: number): string {
  return Number.isFinite(value) ? numberFormat.format(value) : String(value);
}

function rangeText(range: AllowedRange, whole: boolean): string {
  return `${whole ? "whole numbers " : ""}from ${num(range.min)} to ${num(range.max)}`;
}

/** `a`, `a and b`, or `a, b, and c`, with `or` in place of `and` where asked. */
function joinList(items: readonly string[], conjunction: "and" | "or"): string {
  if (items.length <= 2) {
    return items.join(` ${conjunction} `);
  }
  return `${items.slice(0, -1).join(", ")}, ${conjunction} ${items.at(-1)}`;
}

// ---------------------------------------------------------------------------------------------
// Numbers of Rack_Slots
// ---------------------------------------------------------------------------------------------

/** Whether a number of Rack_Slots lies in the allowed range: a whole number from 1 to 48. */
export function isAllowedSlotCount(count: number): boolean {
  return (
    Number.isInteger(count) &&
    count >= RACK_SLOT_COUNT_RANGE.min &&
    count <= RACK_SLOT_COUNT_RANGE.max
  );
}

/**
 * The number of Rack_Slots in effect for a Rack_Kind at startup, before any Layout_Definition:
 * Host_Slots_Per_Rack for Host_Rack and VM_Slots_Per_Rack for VM_Rack (design choice 16), and for
 * every other Rack_Kind the number that `rackKindSlots` sets, else the declared number (Req 3.29).
 */
export function inEffectSlotCount(
  rackKind: Pick<RackKindDecl, "name" | "declaredSlotCount">,
  configured: ConfiguredSlotCounts,
): number {
  if (rackKind.name === COMPUTE_KINDS.hostRack) {
    return configured.hostSlotsPerRack;
  }
  if (rackKind.name === COMPUTE_KINDS.vmRack) {
    return configured.vmSlotsPerRack;
  }
  return ownValue(configured.rackKindSlots, rackKind.name) ?? rackKind.declaredSlotCount;
}

/** The Backend_Configuration setting that sets the Rack_Slots of Host_Rack or VM_Rack. */
function computeSlotSetting(
  rackKind: KindName,
  configured: ConfiguredSlotCounts,
): { setting: string; value: number } | undefined {
  if (rackKind === COMPUTE_KINDS.hostRack) {
    return { setting: "Host_Slots_Per_Rack", value: configured.hostSlotsPerRack };
  }
  if (rackKind === COMPUTE_KINDS.vmRack) {
    return { setting: "VM_Slots_Per_Rack", value: configured.vmSlotsPerRack };
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------
// Kinds of the enabled declarations
// ---------------------------------------------------------------------------------------------

type KindCategory = "entity" | "equipment" | "rack" | "component" | "link" | "association";

const CATEGORY_LABELS: Readonly<Record<KindCategory, string>> = {
  entity: "entity kind",
  equipment: "Equipment_Kind",
  rack: "Rack_Kind",
  component: "Component_Kind",
  link: "Link_Kind",
  association: "Association_Kind",
};

const CATEGORY_ARTICLES: Readonly<Record<KindCategory, string>> = {
  entity: "an",
  equipment: "an",
  rack: "a",
  component: "a",
  link: "a",
  association: "an",
};

/** One declared kind, with the Extension that declares it. */
interface DeclaredKind {
  readonly extension: string;
  readonly name: KindName;
  readonly category: KindCategory;
}

/** Every kind of one declaration, in the order of the declaration's categories. */
function kindsOf(declaration: ExtensionDeclaration): DeclaredKind[] {
  const extension = declaration.name;
  const of = (category: KindCategory, kinds: readonly { name: KindName }[]) =>
    kinds.map(({ name }): DeclaredKind => ({ extension, name, category }));
  return [
    ...of("entity", declaration.entityKinds),
    ...of("equipment", declaration.equipmentKinds),
    ...of("rack", declaration.rackKinds),
    ...of("component", declaration.componentKinds),
    ...of("link", declaration.linkKinds),
    ...of("association", declaration.associationKinds),
  ];
}

/** A declared Rack_Kind or Equipment_Kind with the Extension that declares it. */
interface Owned<T> {
  readonly extension: string;
  readonly decl: T;
}

/** The kinds of the enabled declarations, looked up by name. */
interface KindIndex {
  /** Every declaration of each kind name, in declaration order. */
  readonly byName: ReadonlyMap<KindName, readonly DeclaredKind[]>;
  /** The first Rack_Kind of each name. */
  readonly racks: ReadonlyMap<KindName, Owned<RackKindDecl>>;
  /** The first Equipment_Kind of each name. */
  readonly equipment: ReadonlyMap<KindName, Owned<EquipmentKindDecl>>;
  /** Every Rack_Kind, in declaration order. */
  readonly allRacks: readonly Owned<RackKindDecl>[];
}

function indexKinds(declarations: readonly ExtensionDeclaration[]): KindIndex {
  const byName = new Map<KindName, DeclaredKind[]>();
  const racks = new Map<KindName, Owned<RackKindDecl>>();
  const equipment = new Map<KindName, Owned<EquipmentKindDecl>>();
  const allRacks: Owned<RackKindDecl>[] = [];
  for (const declaration of declarations) {
    for (const kind of kindsOf(declaration)) {
      const named = byName.get(kind.name);
      if (named === undefined) {
        byName.set(kind.name, [kind]);
      } else {
        named.push(kind);
      }
    }
    for (const decl of declaration.rackKinds) {
      const owned = { extension: declaration.name, decl };
      allRacks.push(owned);
      if (!racks.has(decl.name)) {
        racks.set(decl.name, owned);
      }
    }
    for (const decl of declaration.equipmentKinds) {
      if (!equipment.has(decl.name)) {
        equipment.set(decl.name, { extension: declaration.name, decl });
      }
    }
  }
  return { byName, racks, equipment, allRacks };
}

function isDeclaredAs(
  index: KindIndex,
  name: KindName,
  categories: readonly KindCategory[],
): boolean {
  return index.byName.get(name)?.some((kind) => categories.includes(kind.category)) ?? false;
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** Req 9.3: each kind name is declared once across all kinds of the enabled declarations. */
function* duplicateKindFaults(
  declarations: readonly ExtensionDeclaration[],
): Generator<DeclarationFault> {
  const first = new Map<KindName, DeclaredKind>();
  for (const declaration of declarations) {
    for (const kind of kindsOf(declaration)) {
      const earlier = first.get(kind.name);
      if (earlier === undefined) {
        first.set(kind.name, kind);
        continue;
      }
      yield {
        type: "duplicate-kind",
        extensions: unique([kind.extension, earlier.extension]),
        kinds: [kind.name],
        message:
          `The Extension ${kind.extension} declares the ${CATEGORY_LABELS[kind.category]} ` +
          `${kind.name} under the name of the ${CATEGORY_LABELS[earlier.category]} ${kind.name} ` +
          `of the Extension ${earlier.extension}; a kind name may be declared only once across ` +
          "all kinds of the enabled Extensions",
      };
    }
  }
}

/** A list of kinds that one declared kind names, with the categories that the names must have. */
interface Reference {
  readonly declared: DeclaredKind;
  /** Completes "which names X ...", such as "among its Rack_Kinds". */
  readonly role: string;
  readonly expected: readonly KindCategory[];
  readonly names: readonly KindName[] | undefined;
}

/** Every reference that the kinds of one declaration make, health inputs included (Req 9.4). */
function* referencesOf(declaration: ExtensionDeclaration): Generator<Reference> {
  const extension = declaration.name;
  const declared = (category: KindCategory, name: KindName): DeclaredKind => ({
    extension,
    name,
    category,
  });
  const inputsRole = "among its Health_Signal inputs";

  for (const kind of declaration.entityKinds) {
    const self = declared("entity", kind.name);
    const inputs = kind.healthInputs;
    yield {
      declared: self,
      role: inputsRole,
      expected: ["component"],
      names: inputs?.componentKinds,
    };
    yield { declared: self, role: inputsRole, expected: ["link"], names: inputs?.linkKinds };
    yield {
      declared: self,
      role: inputsRole,
      expected: ["association"],
      names: inputs?.associationKinds,
    };
    yield {
      declared: self,
      role: inputsRole,
      expected: ["association"],
      names: inputs?.memberAssociationKinds,
    };
  }
  for (const kind of declaration.equipmentKinds) {
    const self = declared("equipment", kind.name);
    yield {
      declared: self,
      role: "as its entity kind",
      expected: ["entity"],
      names: [kind.entityKind],
    };
    yield {
      declared: self,
      role: "among its Rack_Kinds",
      expected: ["rack"],
      names: kind.rackKinds,
    };
  }
  for (const kind of declaration.rackKinds) {
    yield {
      declared: declared("rack", kind.name),
      role: "among its Equipment_Kinds",
      expected: ["equipment"],
      names: kind.equipmentKinds,
    };
  }
  for (const kind of declaration.componentKinds) {
    const self = declared("component", kind.name);
    const inputs = kind.healthInputs;
    yield {
      declared: self,
      role: "among its Equipment_Kinds",
      expected: ["equipment"],
      names: kind.equipmentKinds,
    };
    yield { declared: self, role: inputsRole, expected: ["link"], names: inputs?.linkKinds };
    yield {
      declared: self,
      role: inputsRole,
      expected: ["association"],
      names: inputs?.associationKinds,
    };
  }
  for (const kind of declaration.linkKinds) {
    yield {
      declared: declared("link", kind.name),
      role: "among its Component_Kinds",
      expected: ["component"],
      names: kind.componentKinds,
    };
  }
  for (const kind of declaration.associationKinds) {
    const self = declared("association", kind.name);
    if (kind.membershipGroupEntityKind !== undefined) {
      yield {
        declared: self,
        role: "as its group entity kind",
        expected: ["entity"],
        names: [kind.membershipGroupEntityKind],
      };
      yield {
        declared: self,
        role: "among its member kinds",
        expected: ["equipment", "component", "link"],
        names: kind.memberKinds,
      };
    } else {
      yield {
        declared: self,
        role: "among its holder kinds",
        expected: ["equipment", "component"],
        names: kind.holderKinds,
      };
      yield {
        declared: self,
        role: "among its other-end kinds",
        expected: ["equipment", "component", "link"],
        names: kind.otherEndKinds,
      };
    }
  }
}

/** Req 9.4: every kind that a declared kind names is declared, in the expected category. */
function* undeclaredKindFaults(
  declarations: readonly ExtensionDeclaration[],
  index: KindIndex,
): Generator<DeclarationFault> {
  for (const declaration of declarations) {
    for (const { declared, role, expected, names } of referencesOf(declaration)) {
      for (const name of unique(names ?? [])) {
        if (isDeclaredAs(index, name, expected)) {
          continue;
        }
        const wanted = joinList(
          expected.map((category) => `${CATEGORY_ARTICLES[category]} ${CATEGORY_LABELS[category]}`),
          "or",
        );
        yield {
          type: "undeclared-kind",
          extensions: [declared.extension],
          kinds: [declared.name, name],
          message:
            `The Extension ${declared.extension} declares the ${CATEGORY_LABELS[declared.category]} ` +
            `${declared.name}, which names ${name} ${role}, but no enabled Extension declares ` +
            `${wanted} named ${name}`,
        };
      }
    }
  }
}

/** Req 9.5: an Equipment_Kind and a Rack_Kind agree about holding each other. */
function* rackMembershipFaults(
  declarations: readonly ExtensionDeclaration[],
  index: KindIndex,
): Generator<DeclarationFault> {
  for (const declaration of declarations) {
    const extension = declaration.name;
    for (const equipment of declaration.equipmentKinds) {
      for (const rackName of unique(equipment.rackKinds)) {
        const rack = index.racks.get(rackName);
        if (rack === undefined || rack.decl.equipmentKinds.includes(equipment.name)) {
          continue;
        }
        yield {
          type: "rack-membership-mismatch",
          extensions: unique([extension, rack.extension]),
          kinds: [equipment.name, rackName],
          message:
            `The Extension ${extension} declares the Equipment_Kind ${equipment.name} in the ` +
            `Rack_Kind ${rackName}, but the Rack_Kind ${rackName} of the Extension ` +
            `${rack.extension} does not list the Equipment_Kind ${equipment.name}`,
        };
      }
    }
    for (const rack of declaration.rackKinds) {
      for (const equipmentName of unique(rack.equipmentKinds)) {
        const equipment = index.equipment.get(equipmentName);
        if (equipment === undefined || equipment.decl.rackKinds.includes(rack.name)) {
          continue;
        }
        yield {
          type: "rack-membership-mismatch",
          extensions: unique([extension, equipment.extension]),
          kinds: [rack.name, equipmentName],
          message:
            `The Extension ${extension} declares the Rack_Kind ${rack.name} to hold the ` +
            `Equipment_Kind ${equipmentName}, but the Equipment_Kind ${equipmentName} of the ` +
            `Extension ${equipment.extension} does not list the Rack_Kind ${rack.name}`,
        };
      }
    }
  }
}

const SLOT_RANGE: AllowedRange = { min: RACK_SLOT_COUNT_RANGE.min, max: RACK_SLOT_COUNT_RANGE.max };
const SLOT_RANGE_TEXT = `the allowed range is ${rangeText(SLOT_RANGE, true)}`;

/** Req 9.6: every declared number of Rack_Slots lies in 1 to 48. */
function* declaredSlotCountFaults(index: KindIndex): Generator<DeclarationFault> {
  for (const { extension, decl } of index.allRacks) {
    if (isAllowedSlotCount(decl.declaredSlotCount)) {
      continue;
    }
    yield {
      type: "declared-slot-count",
      extensions: [extension],
      kinds: [decl.name],
      value: decl.declaredSlotCount,
      range: SLOT_RANGE,
      message:
        `The Extension ${extension} declares the Rack_Kind ${decl.name} with ` +
        `${num(decl.declaredSlotCount)} Rack_Slots; ${SLOT_RANGE_TEXT}`,
    };
  }
}

/** Req 9.7: every configured number of Rack_Slots of a declared Rack_Kind lies in 1 to 48. */
function* configuredSlotCountFaults(
  index: KindIndex,
  configured: ConfiguredSlotCounts,
): Generator<DeclarationFault> {
  const checked = new Set<KindName>();
  for (const { extension, decl } of index.allRacks) {
    if (checked.has(decl.name)) {
      continue;
    }
    checked.add(decl.name);
    const computeSetting = computeSlotSetting(decl.name, configured);
    if (computeSetting !== undefined) {
      if (isAllowedSlotCount(computeSetting.value)) {
        continue;
      }
      yield {
        type: "configured-slot-count",
        extensions: [extension],
        kinds: [decl.name],
        setting: computeSetting.setting,
        value: computeSetting.value,
        range: SLOT_RANGE,
        message:
          `The Backend_Configuration sets ${computeSetting.setting}, the number of Rack_Slots of ` +
          `the Rack_Kind ${decl.name} of the Extension ${extension}, to ` +
          `${num(computeSetting.value)}; ${SLOT_RANGE_TEXT}`,
      };
      continue;
    }
    const value = ownValue(configured.rackKindSlots, decl.name);
    if (value === undefined || isAllowedSlotCount(value)) {
      continue;
    }
    yield {
      type: "configured-slot-count",
      extensions: [extension],
      kinds: [decl.name],
      value,
      range: SLOT_RANGE,
      message:
        `The Backend_Configuration sets ${num(value)} Rack_Slots for the Rack_Kind ${decl.name} ` +
        `of the Extension ${extension}; ${SLOT_RANGE_TEXT}`,
    };
  }
}

/**
 * Req 9.8: every Equipment_Kind fits the Rack_Slots in effect of at least one Rack_Kind that lists
 * it, after the configured numbers apply.
 */
function* equipmentHeightFaults(
  declarations: readonly ExtensionDeclaration[],
  index: KindIndex,
  configured: ConfiguredSlotCounts,
): Generator<DeclarationFault> {
  for (const declaration of declarations) {
    for (const equipment of declaration.equipmentKinds) {
      const holders = index.allRacks
        .filter(({ decl }) => decl.equipmentKinds.includes(equipment.name))
        .map(({ decl }) => ({ name: decl.name, slots: inEffectSlotCount(decl, configured) }));
      // No holder: the reference or membership checks report the Equipment_Kind's Rack_Kinds.
      // A holder whose count is at fault: the slot count checks report it.
      if (holders.length === 0 || holders.some(({ slots }) => !isAllowedSlotCount(slots))) {
        continue;
      }
      if (!holders.every(({ slots }) => equipment.height > slots)) {
        continue;
      }
      const inEffect = joinList(
        holders.map(({ name, slots }) => `${num(slots)} for the Rack_Kind ${name}`),
        "and",
      );
      yield {
        type: "equipment-too-tall",
        extensions: [declaration.name],
        kinds: [equipment.name, ...unique(holders.map(({ name }) => name))],
        value: equipment.height,
        message:
          `The Extension ${declaration.name} declares the Equipment_Kind ${equipment.name} ` +
          `${num(equipment.height)} Rack_Slots high, more than the Rack_Slots in effect for ` +
          `every Rack_Kind that holds it: ${inEffect}`,
      };
    }
  }
}

/** Req 9.23: every declared Rack position is first, middle, or last. */
function* rackPositionFaults(index: KindIndex): Generator<DeclarationFault> {
  for (const { extension, decl } of index.allRacks) {
    const position: unknown = decl.position;
    if (position === undefined || RACK_POSITIONS.some((allowed) => allowed === position)) {
      continue;
    }
    yield {
      type: "rack-position",
      extensions: [extension],
      kinds: [decl.name],
      value: String(position),
      allowedValues: RACK_POSITIONS,
      message:
        `The Extension ${extension} declares that the Racks of the Rack_Kind ${decl.name} stand ` +
        `${JSON.stringify(position) ?? String(position)} in a Row; the allowed values are ` +
        `${joinList(RACK_POSITIONS, "and")}`,
    };
  }
}

/** Req 9.26: every configured setting of an enabled Extension lies in its declared range. */
function* settingFaults(
  declarations: readonly ExtensionDeclaration[],
  settings: DeclarationValidationInput["settings"],
): Generator<DeclarationFault> {
  for (const declaration of declarations) {
    const configured = ownValue(settings, declaration.name);
    if (configured === undefined) {
      continue;
    }
    for (const setting of declaration.settings) {
      const value = ownValue(configured, setting.name);
      if (value === undefined || (value >= setting.min && value <= setting.max)) {
        continue;
      }
      const range = { min: setting.min, max: setting.max };
      yield {
        type: "setting-out-of-range",
        extensions: [declaration.name],
        kinds: [],
        setting: setting.name,
        value,
        range,
        message:
          `The Backend_Configuration sets the setting ${setting.name} of the Extension ` +
          `${declaration.name} to ${num(value)}; the allowed range is ${rangeText(range, false)}`,
      };
    }
  }
}

/** Req 1.28: every configured simulation count of an enabled Extension lies in its declared range. */
function* simulationCountFaults(
  declarations: readonly ExtensionDeclaration[],
  simulationCounts: readonly ConfiguredSimulationCounts[],
): Generator<DeclarationFault> {
  for (const { connection, extensionCounts } of simulationCounts) {
    for (const declaration of declarations) {
      const configured = ownValue(extensionCounts, declaration.name);
      if (configured === undefined || declaration.simulation === undefined) {
        continue;
      }
      for (const count of declaration.simulation.counts) {
        const value = ownValue(configured, count.name);
        if (
          value === undefined ||
          (Number.isInteger(value) && value >= count.min && value <= count.max)
        ) {
          continue;
        }
        const range = { min: count.min, max: count.max };
        yield {
          type: "simulation-count-out-of-range",
          extensions: [declaration.name],
          kinds: [],
          setting: count.name,
          connection,
          value,
          range,
          message:
            `The Simulated_Adapter settings of the Cloud_Connection ${JSON.stringify(connection)} ` +
            `set the simulation count ${count.name} of the Extension ${declaration.name} to ` +
            `${num(value)}; the allowed range is ${rangeText(range, true)}`,
        };
      }
    }
  }
}

/**
 * The check of Req 1.28 on its own, for the simulation counts of one or more Cloud_Connections
 * outside startup: the AdministrationService checks the counts of a create or change request with
 * it (administration design choice 4), so the range check has one implementation. Returns each
 * out-of-range count as a `simulation-count-out-of-range` fault that names the Cloud_Connection,
 * the Extension, the count, and the range; an empty list where every count lies in its range.
 */
export function checkSimulationCounts(
  declarations: readonly ExtensionDeclaration[],
  counts: readonly ConfiguredSimulationCounts[],
): DeclarationFault[] {
  return [...simulationCountFaults(declarations, counts)];
}

/** Req 9.30: the enabled declarations together declare at most one fallback kind. */
function* fallbackKindFaults(
  declarations: readonly ExtensionDeclaration[],
): Generator<DeclarationFault> {
  const fallbacks = declarations.flatMap(({ name, fallbackKind }) =>
    fallbackKind === undefined ? [] : [{ extension: name, kind: fallbackKind }],
  );
  if (fallbacks.length <= 1) {
    return;
  }
  const listed = joinList(
    fallbacks.map(({ extension, kind }) => `${kind} of the Extension ${extension}`),
    "and",
  );
  yield {
    type: "multiple-fallback-kinds",
    extensions: unique(fallbacks.map(({ extension }) => extension)),
    kinds: fallbacks.map(({ kind }) => kind),
    message: `The enabled Extensions declare more than one fallback kind: ${listed}; at most one is allowed`,
  };
}

// ---------------------------------------------------------------------------------------------
// The validator
/**
 * Req 9.37: no Component_Kind and no entity kind names, among its Health_Signal inputs, an
 * Association_Kind that is declared as membership in a group entity. Such an input would give
 * every member the Health_Signals of every other member of its group entities, which grows with
 * the square of the size of a group; a group entity takes the Health_Signals of its members
 * instead (Req 4.20).
 */
function* membershipHealthInputFaults(
  declarations: readonly ExtensionDeclaration[],
): Generator<DeclarationFault> {
  /** Each membership Association_Kind with the Extension that declares it first. */
  const memberships = new Map<KindName, string>();
  for (const declaration of declarations) {
    for (const association of declaration.associationKinds) {
      if (
        association.membershipGroupEntityKind !== undefined &&
        !memberships.has(association.name)
      ) {
        memberships.set(association.name, declaration.name);
      }
    }
  }
  for (const declaration of declarations) {
    const kinds = [
      ...declaration.entityKinds.map((kind) => ({ category: "entity kind", kind })),
      ...declaration.componentKinds.map((kind) => ({ category: "Component_Kind", kind })),
    ];
    for (const { category, kind } of kinds) {
      for (const name of new Set(kind.healthInputs?.associationKinds ?? [])) {
        const owner = memberships.get(name);
        if (owner === undefined) {
          continue;
        }
        yield {
          type: "membership-health-input",
          extensions: unique([declaration.name, owner]),
          kinds: [kind.name, name],
          message:
            `The Extension ${declaration.name} declares the ${category} ${kind.name} with the ` +
            `Association_Kind ${name} among its Health_Signal inputs, but ${name} is declared as ` +
            "membership in a group entity; only an Association_Kind that is no membership may be " +
            "such an input",
        };
      }
    }
  }
}

/** The value types on which a field may declare a text form. */
const TEXT_FORM_VALUE_TYPES: readonly FieldDecl["valueType"][] = ["string", "string-list"];

/**
 * network-topology Req 10.11: a text form is declared only on a `string` or `string-list` field,
 * and only a text form that Rackwalk knows, so the Topology_Parser and the published topology
 * schema can check every value against it.
 */
function* fieldTextFormFaults(
  declarations: readonly ExtensionDeclaration[],
): Generator<DeclarationFault> {
  for (const declaration of declarations) {
    const kinds = [
      ...declaration.entityKinds.map((kind) => ({ category: "entity" as const, kind })),
      ...declaration.componentKinds.map((kind) => ({ category: "component" as const, kind })),
      ...declaration.linkKinds.map((kind) => ({ category: "link" as const, kind })),
    ];
    for (const { category, kind } of kinds) {
      for (const field of kind.fields) {
        const textForm: unknown = field.textForm;
        if (textForm === undefined) {
          continue;
        }
        const declared =
          `The Extension ${declaration.name} declares the field ${field.name} of the ` +
          `${CATEGORY_LABELS[category]} ${kind.name} with the text form ` +
          `${JSON.stringify(textForm) ?? String(textForm)}`;
        const common = {
          type: "field-text-form" as const,
          extensions: [declaration.name],
          kinds: [kind.name],
          field: field.name,
          value: String(textForm),
        };
        if (!TEXT_FORMS.some((form) => form === textForm)) {
          yield {
            ...common,
            allowedValues: TEXT_FORMS,
            message: `${declared}; the allowed text forms are ${joinList(TEXT_FORMS, "and")}`,
          };
        } else if (!TEXT_FORM_VALUE_TYPES.includes(field.valueType)) {
          yield {
            ...common,
            message:
              `${declared} on the value type ${field.valueType}; a text form is allowed only on a ` +
              `field of the value type ${joinList(TEXT_FORM_VALUE_TYPES, "or")}`,
          };
        }
      }
    }
  }
}

/** The allowed length of a Health_Rule summary, in characters (hall-polish Req 11.14). */
const HEALTH_RULE_SUMMARY_LENGTH: AllowedRange = {
  min: HEALTH_RULE_SUMMARY_MIN_LENGTH,
  max: HEALTH_RULE_SUMMARY_MAX_LENGTH,
};

/**
 * hall-polish Req 11.14: the summary of a default Health_Rule, where the declaration gives one, is
 * a string of 1 to 80 characters. The fault gives the length, not the summary text.
 */
function* healthRuleSummaryFaults(
  declarations: readonly ExtensionDeclaration[],
): Generator<DeclarationFault> {
  for (const declaration of declarations) {
    for (const rule of declaration.healthRules) {
      const summary: unknown = rule.summary;
      if (summary === undefined) {
        continue;
      }
      const length = typeof summary === "string" ? summary.length : undefined;
      if (
        length !== undefined &&
        length >= HEALTH_RULE_SUMMARY_LENGTH.min &&
        length <= HEALTH_RULE_SUMMARY_LENGTH.max
      ) {
        continue;
      }
      const given =
        length === undefined
          ? "a summary that is not a string"
          : `a summary of ${num(length)} characters`;
      yield {
        type: "health-rule-summary",
        extensions: [declaration.name],
        kinds: [...rule.kinds],
        healthRule: rule.id,
        ...(length !== undefined ? { value: length } : {}),
        range: HEALTH_RULE_SUMMARY_LENGTH,
        message:
          `The Extension ${declaration.name} declares the default Health_Rule ${rule.id} with ` +
          `${given}; a Health_Rule summary is ${num(HEALTH_RULE_SUMMARY_LENGTH.min)} to ` +
          `${num(HEALTH_RULE_SUMMARY_LENGTH.max)} characters long`,
      };
    }
  }
}

/**
 * network-topology Req 11.16 and design choice 8: a simulation fault gives `criticalSpreadsAlong`
 * only on a Component_Kind of its declaration, only with `critical` values, which are the values
 * that spread, and names only Link_Kinds of the declaration that connect the Component_Kind. A
 * fault on another kind brings no further fault about its Link_Kinds.
 */
function* simulationFaultSpreadFaults(
  declarations: readonly ExtensionDeclaration[],
): Generator<DeclarationFault> {
  for (const declaration of declarations) {
    const extension = declaration.name;
    const ownKinds = kindsOf(declaration);
    const links = new Map(declaration.linkKinds.map((link) => [link.name, link]));
    for (const fault of declaration.simulation?.faults ?? []) {
      const along = fault.criticalSpreadsAlong;
      if (along === undefined) {
        continue;
      }
      yield* oneFaultSpreadFaults(extension, fault, along, ownKinds, links);
    }
  }
}

function* oneFaultSpreadFaults(
  extension: string,
  fault: SimulationFaultDecl,
  along: readonly KindName[],
  ownKinds: readonly DeclaredKind[],
  links: ReadonlyMap<KindName, LinkKindDecl>,
): Generator<DeclarationFault> {
  const kind = fault.kind;
  const spreadFault = (detail: string, kinds: readonly KindName[] = [kind]): DeclarationFault => ({
    type: "simulation-fault-spread",
    extensions: [extension],
    kinds,
    message: `The Extension ${extension} declares a simulation fault on ${detail}`,
  });

  if (!ownKinds.some(({ name, category }) => name === kind && category === "component")) {
    const declared = ownKinds.find(({ name }) => name === kind);
    const what =
      declared === undefined
        ? `${kind}, which is no Component_Kind that the Extension declares,`
        : `the ${CATEGORY_LABELS[declared.category]} ${kind}`;
    yield spreadFault(
      `${what} with criticalSpreadsAlong; only the fault of a Component_Kind of the declaration ` +
        "may spread along Links",
    );
    return;
  }
  const critical = fault.critical;
  if (critical === undefined || Object.keys(critical).length === 0) {
    yield spreadFault(
      `the Component_Kind ${kind} with criticalSpreadsAlong but without critical values; only ` +
        "the critical values spread along Links",
    );
  }
  if (along.length === 0) {
    yield spreadFault(
      `the Component_Kind ${kind} with an empty criticalSpreadsAlong; it names at least one ` +
        `Link_Kind of the declaration that connects ${kind}`,
    );
  }
  for (const name of unique(along)) {
    const link = links.get(name);
    if (link === undefined) {
      yield spreadFault(
        `the Component_Kind ${kind} whose criticalSpreadsAlong names ${name}, but the Extension ` +
          `${extension} declares no Link_Kind named ${name}`,
        [kind, name],
      );
    } else if (!link.componentKinds.includes(kind)) {
      yield spreadFault(
        `the Component_Kind ${kind} whose criticalSpreadsAlong names the Link_Kind ${name}, which ` +
          `does not connect ${kind}; its Component_Kinds are ` +
          `${joinList(link.componentKinds, "and")}`,
        [kind, name],
      );
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Operations (vm-operations Req 3.17; design.md, "extensions/validate-declarations.ts")
// ---------------------------------------------------------------------------------------------

/** What the Operation checks look up across the enabled declarations. */
interface OperationIndex {
  /** The declared field names of each entity kind and Component_Kind, from the first declaration. */
  readonly fields: ReadonlyMap<KindName, ReadonlySet<string>>;
  /** The first Component_Kind of each name. */
  readonly components: ReadonlyMap<KindName, ComponentKindDecl>;
  /** The Operations of each target kind, across the enabled declarations. */
  readonly operationsByTarget: ReadonlyMap<KindName, ReadonlySet<OperationName>>;
  /** The Capability_Set features of the enabled declarations. */
  readonly features: ReadonlySet<FeatureId>;
}

function indexOperations(declarations: readonly ExtensionDeclaration[]): OperationIndex {
  const fields = new Map<KindName, ReadonlySet<string>>();
  const components = new Map<KindName, ComponentKindDecl>();
  const operationsByTarget = new Map<KindName, Set<OperationName>>();
  const features = new Set<FeatureId>();
  for (const declaration of declarations) {
    for (const kind of [...declaration.entityKinds, ...declaration.componentKinds]) {
      if (!fields.has(kind.name)) {
        fields.set(kind.name, new Set(kind.fields.map(({ name }) => name)));
      }
    }
    for (const kind of declaration.componentKinds) {
      if (!components.has(kind.name)) {
        components.set(kind.name, kind);
      }
    }
    for (const operation of declaration.operations) {
      const named = operationsByTarget.get(operation.targetKind);
      if (named === undefined) {
        operationsByTarget.set(operation.targetKind, new Set([operation.name]));
      } else {
        named.add(operation.name);
      }
    }
    for (const feature of declaration.capabilityFeatures) {
      features.add(feature.id);
    }
  }
  return { fields, components, operationsByTarget, features };
}

/**
 * The entity kinds that a Component_Kind belongs to, through the entity kinds of its
 * Equipment_Kinds; `undefined` where an Equipment_Kind or its entity kind is undeclared, which the
 * reference check reports, so that the fault brings no further fault with it.
 */
function entityKindsOf(
  component: ComponentKindDecl,
  index: KindIndex,
): readonly KindName[] | undefined {
  const entityKinds: KindName[] = [];
  for (const equipmentName of component.equipmentKinds) {
    const equipment = index.equipment.get(equipmentName);
    if (equipment === undefined || !isDeclaredAs(index, equipment.decl.entityKind, ["entity"])) {
      return undefined;
    }
    entityKinds.push(equipment.decl.entityKind);
  }
  return unique(entityKinds);
}

/** The Operation checks of vm-operations Req 3.17, in declaration order. */
function* operationFaults(
  declarations: readonly ExtensionDeclaration[],
  index: KindIndex,
): Generator<DeclarationFault> {
  const operations = indexOperations(declarations);
  const firstOwner = new Map<OperationName, string>();
  for (const declaration of declarations) {
    for (const operation of declaration.operations) {
      const earlier = firstOwner.get(operation.name);
      if (earlier === undefined) {
        firstOwner.set(operation.name, declaration.name);
      } else {
        yield {
          type: "duplicate-operation",
          extensions: unique([declaration.name, earlier]),
          kinds: [operation.targetKind],
          operation: operation.name,
          message:
            `The Extension ${declaration.name} declares the Operation ${operation.name}, which ` +
            `the Extension ${earlier} already declares; an Operation name may be declared only ` +
            "once across the enabled Extensions",
        };
      }
      yield* oneOperationFaults(declaration.name, operation, index, operations);
    }
  }
}

function* oneOperationFaults(
  extension: string,
  operation: OperationDecl,
  index: KindIndex,
  operations: OperationIndex,
): Generator<DeclarationFault> {
  const { name, targetKind, validity } = operation;
  const fault = (
    type: DeclarationFaultType,
    detail: string,
    kinds: readonly KindName[] = [targetKind],
  ): DeclarationFault => ({
    type,
    extensions: [extension],
    kinds,
    operation: name,
    message: `The Extension ${extension} declares the Operation ${name} on ${targetKind}, ${detail}`,
  });

  if (!operations.features.has(operation.feature)) {
    yield fault(
      "operation-feature",
      `assigned to the Capability_Set feature ${operation.feature}, which no enabled Extension declares`,
    );
  }
  if (operation.pendingValue === undefined && extension !== COMPUTE_EXTENSION_NAME) {
    yield fault(
      "operation-pending-value",
      "without a pending value; every Operation outside the Compute_Extension declares the value " +
        "of its target's state while it is Submitted or In_Progress",
    );
  }
  // A non-disruptive Operation's optional impact statement is parsed and checked as a disruptive
  // one's, though no Confirmation_Dialog shows it (network-topology design choice 9).
  const parts =
    typeof operation.impactStatement === "string"
      ? parseImpactTemplate(operation.impactStatement)
      : [];
  if (parts === undefined) {
    yield fault(
      "operation-impact-statement",
      `with the impact statement ${JSON.stringify(operation.impactStatement)}, which does not ` +
        "parse; the allowed placeholders are {target.<field>}, {entity.<field>}, and {groupEntities}",
    );
  }

  const isEntity = isDeclaredAs(index, targetKind, ["entity"]);
  const isComponent = isDeclaredAs(index, targetKind, ["component"]);
  if (!isEntity && !isComponent) {
    yield fault(
      "operation-target-kind",
      `but no enabled Extension declares an entity kind or a Component_Kind named ${targetKind}`,
    );
    return;
  }

  const targetFields = operations.fields.get(targetKind) ?? new Set<string>();
  if (!targetFields.has(validity.stateField)) {
    yield fault(
      "operation-state-field",
      `whose validity table names the state field ${validity.stateField}, which ${targetKind} ` +
        "does not declare",
    );
  }

  const component = isComponent ? operations.components.get(targetKind) : undefined;
  const entityKinds = component === undefined ? [] : entityKindsOf(component, index);
  const entityFieldDeclared = (field: string) =>
    entityKinds?.some((kind) => operations.fields.get(kind)?.has(field) ?? false) ?? true;
  const entitiesText = joinList(entityKinds ?? [], "or");

  if (component === undefined) {
    if (validity.entityState !== undefined) {
      yield fault(
        "operation-entity-part",
        "with an entity state in its validity table; only an Operation on a Component_Kind may " +
          "name a state of its target's entity",
      );
    }
    if (operation.conflictsWith !== undefined) {
      yield fault(
        "operation-entity-part",
        "with conflicting Operations; only an Operation on a Component_Kind may name Operations " +
          "of its target's entity",
      );
    }
  } else if (entityKinds !== undefined) {
    const field = validity.entityState?.field;
    if (field !== undefined && !entityFieldDeclared(field)) {
      yield fault(
        "operation-entity-part",
        `whose validity table names the entity state field ${field}, which no entity kind that ` +
          `${targetKind} belongs to declares (${entitiesText})`,
        [targetKind, ...entityKinds],
      );
    }
    const entityOperations = new Set(
      entityKinds.flatMap((kind) => [...(operations.operationsByTarget.get(kind) ?? [])]),
    );
    for (const conflict of unique(operation.conflictsWith ?? [])) {
      if (entityOperations.has(conflict)) {
        continue;
      }
      yield fault(
        "operation-entity-part",
        `conflicting with the Operation ${conflict}, which is no Operation on an entity kind ` +
          `that ${targetKind} belongs to (${entitiesText})`,
        [targetKind, ...entityKinds],
      );
    }
  }

  for (const part of parts ?? []) {
    if (part.kind === "target" && !targetFields.has(part.field)) {
      yield fault(
        "operation-impact-statement",
        `whose impact statement names {target.${part.field}}, a field that ${targetKind} does ` +
          "not declare",
      );
    } else if (part.kind === "entity" && component === undefined) {
      yield fault(
        "operation-impact-statement",
        `whose impact statement names {entity.${part.field}}; only the impact statement of an ` +
          "Operation on a Component_Kind may name a field of the target's entity",
      );
    } else if (part.kind === "entity" && !entityFieldDeclared(part.field)) {
      yield fault(
        "operation-impact-statement",
        `whose impact statement names {entity.${part.field}}, a field that no entity kind that ` +
          `${targetKind} belongs to declares (${entitiesText})`,
        [targetKind, ...(entityKinds ?? [])],
      );
    }
  }
}

/** The Operation faults, grouped by type in the order of `DECLARATION_FAULT_TYPES`. */
function sortedOperationFaults(
  declarations: readonly ExtensionDeclaration[],
  index: KindIndex,
): DeclarationFault[] {
  const order = (fault: DeclarationFault) => DECLARATION_FAULT_TYPES.indexOf(fault.type);
  return [...operationFaults(declarations, index)].sort((a, b) => order(a) - order(b));
}

// ---------------------------------------------------------------------------------------------

/**
 * Checks the declarations of the enabled Extensions and the configured values that their
 * declarations give ranges to. Returns the declarations where it finds no fault, and otherwise
 * every startup fault it finds, in the order of `DECLARATION_FAULT_TYPES` and, within one type, in
 * declaration order.
 */
export function validateDeclarations(
  input: DeclarationValidationInput,
): DeclarationValidationResult {
  const { declarations } = input;
  const index = indexKinds(declarations);
  const faults: DeclarationFault[] = [
    ...duplicateKindFaults(declarations),
    ...undeclaredKindFaults(declarations, index),
    ...rackMembershipFaults(declarations, index),
    ...declaredSlotCountFaults(index),
    ...configuredSlotCountFaults(index, input),
    ...equipmentHeightFaults(declarations, index, input),
    ...rackPositionFaults(index),
    ...settingFaults(declarations, input.settings),
    ...simulationCountFaults(declarations, input.simulationCounts),
    ...fallbackKindFaults(declarations),
    ...membershipHealthInputFaults(declarations),
    ...fieldTextFormFaults(declarations),
    ...simulationFaultSpreadFaults(declarations),
    ...healthRuleSummaryFaults(declarations),
    ...sortedOperationFaults(declarations, index),
  ];
  return faults.length === 0 ? { ok: true, declarations } : { ok: false, faults };
}
