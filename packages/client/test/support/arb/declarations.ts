// fast-check arbitraries for sets of public Extension_Declaration parts (hall-view tasks.md,
// task 3.3).
//
// `arbPublicDeclarations` builds a `PublicDeclarationSet`: the `ExtensionDeclarationPublic` parts
// that a Rackwalk_Client receives with the Data_Hall list (hall-model Req 8.23), with the
// Compute_Extension's public part always first, plus a test-only `structure`. The public parts
// leave out how the kinds relate (which entity kind an Equipment_Kind represents, which Rack_Kind
// holds it, which Equipment_Kinds a Component_Kind belongs to, which Component_Kinds a Link_Kind
// connects, and which kinds may stand at each end of an Association_Kind), so the structure
// records those relations for the hall-state arbitraries (`hall-state.ts`), which build Layouts
// and states whose references follow them.
//
// The generated Extensions hold Equipment_Kinds of height 1 to 3 in one Rack_Kind per Extension,
// entity kinds with and without Equipment, Component_Kinds on both Panel_Faces that do and do not
// count toward their Equipment (belonging to the Equipment_Kinds of any Extension, the
// Compute_Extension's Host_Server and VM_Server among them), Link_Kinds, pair and membership
// Association_Kinds, fields with and without the display and search marks, appearance
// identifiers, and a View_Layer or none. Kind names carry the Extension's index, so they are
// unique across the set (hall-model Req 9.3).
//
// The client cannot import `@rackwalk/backend`, so `COMPUTE_PUBLIC_DECLARATION` restates the
// public part that the backend's Extension_Registry projects from
// `packages/backend/src/extensions/compute.ts` (`publicParts()` in `registry.ts`).
import {
  COMPUTE_FEATURE_IDS,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ComponentKindPublic,
  type EntityKindPublic,
  type EquipmentKindPublic,
  type ExtensionDeclarationPublic,
  type FeatureId,
  type FieldDeclPublic,
  type FieldValueType,
  type KindName,
  type LinkKindPublic,
  type PanelFace,
  type RackKindPublic,
} from "@rackwalk/contract";
import fc from "fast-check";
import type {
  ClientExtensionPart,
  ComponentAppearance,
  EquipmentAppearance,
  MarkerPattern,
} from "../../../src/render-model/appearances.js";
import { ATLAS_CHARSET } from "../../../src/renderer/glyph-layout.js";

// ---------------------------------------------------------------------------------------------
// The structure that the public parts leave out
// ---------------------------------------------------------------------------------------------

/** The value type of one declared field, which the hall-state arbitraries generate values of. */
export interface FieldTypeInfo {
  readonly name: string;
  readonly valueType: FieldValueType;
}

export interface EntityKindInfo {
  readonly name: KindName;
  readonly extension: string;
  /** The Equipment_Kind that represents the entities of the kind; absent for a kind without Equipment. */
  readonly equipmentKind?: KindName;
  /** Whether the kind is the group entity kind of a membership Association_Kind. */
  readonly group: boolean;
  readonly fields: readonly FieldTypeInfo[];
}

export interface EquipmentKindInfo {
  readonly name: KindName;
  readonly extension: string;
  /** The entity kind whose entities the Equipment_Kind represents. */
  readonly entityKind: KindName;
  /** The one Rack_Kind that holds the Equipment_Kind. */
  readonly rackKind: KindName;
  /** The Rack_Slots that each Equipment item occupies. */
  readonly height: number;
  /**
   * Whether each entity of the kind belongs to an Availability_Zone, and so stands in a Row of
   * that Availability_Zone; otherwise it belongs to none (`"none"`) and stands in a Row without one.
   */
  readonly zoned: boolean;
}

export interface RackKindInfo {
  readonly name: KindName;
  readonly extension: string;
  /** The Equipment_Kinds that the Rack_Slots hold. */
  readonly equipmentKinds: readonly KindName[];
}

export interface ComponentKindInfo {
  readonly name: KindName;
  readonly extension: string;
  /** The Equipment_Kinds whose entities the Components belong to. */
  readonly equipmentKinds: readonly KindName[];
  readonly panelFace: PanelFace;
  readonly countsTowardEquipment: boolean;
  readonly fields: readonly FieldTypeInfo[];
}

export interface LinkKindInfo {
  readonly name: KindName;
  readonly extension: string;
  /** The Component_Kinds that the Links connect. */
  readonly componentKinds: readonly KindName[];
  readonly fields: readonly FieldTypeInfo[];
}

export interface PairKindInfo {
  readonly name: KindName;
  readonly extension: string;
  /** Equipment_Kinds (given by their entity) and Component_Kinds. */
  readonly holderKinds: readonly KindName[];
  /** Equipment_Kinds, Component_Kinds, and Link_Kinds. */
  readonly otherEndKinds: readonly KindName[];
  readonly atMostOneOtherEnd: boolean;
}

export interface MembershipKindInfo {
  readonly name: KindName;
  readonly extension: string;
  readonly groupEntityKind: KindName;
  /** Equipment_Kinds (given by their entity), Component_Kinds, and Link_Kinds. */
  readonly memberKinds: readonly KindName[];
}

/** The relations between the kinds of a declaration set, in declaration order. */
export interface DeclarationStructure {
  readonly entityKinds: readonly EntityKindInfo[];
  readonly equipmentKinds: readonly EquipmentKindInfo[];
  readonly rackKinds: readonly RackKindInfo[];
  readonly componentKinds: readonly ComponentKindInfo[];
  readonly linkKinds: readonly LinkKindInfo[];
  readonly pairKinds: readonly PairKindInfo[];
  readonly membershipKinds: readonly MembershipKindInfo[];
  /** Every Capability_Set feature that the set declares, the Compute_Extension's first. */
  readonly features: readonly FeatureId[];
}

/** The public parts of the enabled Extensions, the Compute_Extension's first, and their structure. */
export interface PublicDeclarationSet {
  readonly declarations: readonly ExtensionDeclarationPublic[];
  readonly structure: DeclarationStructure;
}

// ---------------------------------------------------------------------------------------------
// The Compute_Extension
// ---------------------------------------------------------------------------------------------

/** The name of the Compute_Extension (`COMPUTE_EXTENSION_NAME` in the backend). */
export const COMPUTE_EXTENSION_NAME = "Compute";

const field = (name: string, label: string): FieldDeclPublic => ({ name, label });

/** The tags of Hosts and VMs, the one Compute field with a mark (hall-polish design choice 25). */
const TAGS_FIELD: FieldDeclPublic = { name: "tags", label: "Tags", searchField: true };

/**
 * The public part of the Compute_Extension, as the backend's Extension_Registry projects it from
 * `packages/backend/src/extensions/compute.ts`: only `tags` carries a mark, the search-field mark
 * (hall-polish design choice 25), no View_Layer, and no Operation until vm-operations declares them.
 */
export const COMPUTE_PUBLIC_DECLARATION: ExtensionDeclarationPublic = {
  name: COMPUTE_EXTENSION_NAME,
  entityKinds: [
    {
      name: COMPUTE_KINDS.host,
      fields: [
        field("maintenanceMode", "Maintenance mode"),
        field("cpuUtilization", "CPU utilization"),
        field("memoryUtilization", "Memory utilization"),
        TAGS_FIELD,
      ],
      features: [COMPUTE_FEATURES.hosts],
    },
    {
      name: COMPUTE_KINDS.vm,
      fields: [
        field("powerState", "Power state"),
        field("vcpuCount", "vCPU count"),
        field("memoryBytes", "Memory size"),
        field("ipAddresses", "IP addresses"),
        field("lastPowerChange", "Last power change"),
        field("canSuspend", "Can be suspended"),
        field("cpuUtilization", "CPU utilization"),
        field("memoryUtilization", "Memory utilization"),
        field("networkInBitsPerSecond", "Network in (bit/s)"),
        field("networkOutBitsPerSecond", "Network out (bit/s)"),
        TAGS_FIELD,
      ],
      features: [COMPUTE_FEATURES.virtualMachines],
    },
  ],
  equipmentKinds: [
    { name: COMPUTE_KINDS.hostServer, height: 1, appearanceId: "compute-host-server" },
    { name: COMPUTE_KINDS.vmServer, height: 1, appearanceId: "compute-vm-server" },
  ],
  rackKinds: [
    { name: COMPUTE_KINDS.hostRack, overviewAppearanceId: "compute-host-rack" },
    { name: COMPUTE_KINDS.vmRack, overviewAppearanceId: "compute-vm-rack" },
  ],
  componentKinds: [],
  linkKinds: [],
  associationKinds: [
    { name: COMPUTE_KINDS.hostingAssociation, features: [COMPUTE_FEATURES.hosts] },
  ],
  operations: [],
};

const COMPUTE_STRUCTURE: DeclarationStructure = {
  entityKinds: [
    {
      name: COMPUTE_KINDS.host,
      extension: COMPUTE_EXTENSION_NAME,
      equipmentKind: COMPUTE_KINDS.hostServer,
      group: false,
      fields: [
        { name: "maintenanceMode", valueType: "boolean" },
        { name: "cpuUtilization", valueType: "number" },
        { name: "memoryUtilization", valueType: "number" },
        { name: "tags", valueType: "string-list" },
      ],
    },
    {
      name: COMPUTE_KINDS.vm,
      extension: COMPUTE_EXTENSION_NAME,
      equipmentKind: COMPUTE_KINDS.vmServer,
      group: false,
      fields: [
        { name: "powerState", valueType: "string" },
        { name: "vcpuCount", valueType: "number" },
        { name: "memoryBytes", valueType: "number" },
        { name: "ipAddresses", valueType: "string-list" },
        { name: "lastPowerChange", valueType: "number" },
        { name: "canSuspend", valueType: "boolean" },
        { name: "cpuUtilization", valueType: "number" },
        { name: "memoryUtilization", valueType: "number" },
        { name: "networkInBitsPerSecond", valueType: "number" },
        { name: "networkOutBitsPerSecond", valueType: "number" },
        { name: "tags", valueType: "string-list" },
      ],
    },
  ],
  equipmentKinds: [
    {
      name: COMPUTE_KINDS.hostServer,
      extension: COMPUTE_EXTENSION_NAME,
      entityKind: COMPUTE_KINDS.host,
      rackKind: COMPUTE_KINDS.hostRack,
      height: 1,
      zoned: true,
    },
    {
      name: COMPUTE_KINDS.vmServer,
      extension: COMPUTE_EXTENSION_NAME,
      entityKind: COMPUTE_KINDS.vm,
      rackKind: COMPUTE_KINDS.vmRack,
      height: 1,
      zoned: true,
    },
  ],
  rackKinds: [
    {
      name: COMPUTE_KINDS.hostRack,
      extension: COMPUTE_EXTENSION_NAME,
      equipmentKinds: [COMPUTE_KINDS.hostServer],
    },
    {
      name: COMPUTE_KINDS.vmRack,
      extension: COMPUTE_EXTENSION_NAME,
      equipmentKinds: [COMPUTE_KINDS.vmServer],
    },
  ],
  componentKinds: [],
  linkKinds: [],
  pairKinds: [
    {
      name: COMPUTE_KINDS.hostingAssociation,
      extension: COMPUTE_EXTENSION_NAME,
      holderKinds: [COMPUTE_KINDS.vmServer],
      otherEndKinds: [COMPUTE_KINDS.hostServer],
      atMostOneOtherEnd: true,
    },
  ],
  membershipKinds: [],
  // The Compute_Extension also declares `vm-activity` (hall-polish Req 26.3), which is left out
  // here: adding a feature changes the Capability_Sets that the arbitraries draw from a seed, and so
  // every case of the recorded preservation baselines. A test of the activity gauges adds it.
  features: [...COMPUTE_FEATURE_IDS],
};

/** The set that holds the Compute_Extension only. */
export const COMPUTE_ONLY_DECLARATIONS: PublicDeclarationSet = {
  declarations: [COMPUTE_PUBLIC_DECLARATION],
  structure: COMPUTE_STRUCTURE,
};

// ---------------------------------------------------------------------------------------------
// Blueprints
// ---------------------------------------------------------------------------------------------

interface FieldBlueprint {
  valueType: FieldValueType;
  forDisplay: boolean | undefined;
  searchField: boolean | undefined;
}

interface EquipmentBlueprint {
  height: number;
  zoned: boolean;
  fields: FieldBlueprint[];
}

interface ComponentBlueprint {
  panelFace: PanelFace;
  countsTowardEquipment: boolean;
  /** Picks among the Equipment_Kinds of the whole set, taken modulo their count. */
  equipmentPicks: number[];
  fields: FieldBlueprint[];
}

interface LinkBlueprint {
  /** Picks among the Component_Kinds of the whole set. */
  componentPicks: number[];
  fields: FieldBlueprint[];
}

interface PairBlueprint {
  /** Picks among the Equipment_Kinds and Component_Kinds of the whole set. */
  holderPicks: number[];
  /** Picks among the Equipment_Kinds, Component_Kinds, and Link_Kinds of the whole set. */
  otherEndPicks: number[];
  atMostOneOtherEnd: boolean;
}

interface MembershipBlueprint {
  /** Picks among the Equipment_Kinds, Component_Kinds, and Link_Kinds of the whole set. */
  memberPicks: number[];
}

interface ExtensionBlueprint {
  equipment: EquipmentBlueprint[];
  /** The fields of each entity kind without Equipment that is no group entity kind. */
  plainEntityKinds: FieldBlueprint[][];
  components: ComponentBlueprint[];
  links: LinkBlueprint[];
  pairs: PairBlueprint[];
  memberships: MembershipBlueprint[];
  viewLayer: boolean;
}

const VALUE_TYPES: readonly FieldValueType[] = [
  "string",
  "number",
  "boolean",
  "string-list",
  "number-list",
  "boolean-list",
];

const optionalMark = fc.constantFrom<boolean | undefined>(true, false, undefined);

const fieldBlueprintArb: fc.Arbitrary<FieldBlueprint> = fc.record({
  valueType: fc.constantFrom(...VALUE_TYPES),
  forDisplay: optionalMark,
  searchField: optionalMark,
});

const fieldsArb = fc.array(fieldBlueprintArb, { maxLength: 2 });
const picksArb = fc.array(fc.nat({ max: 1_000 }), { minLength: 1, maxLength: 2 });

const extensionBlueprintArb: fc.Arbitrary<ExtensionBlueprint> = fc.record({
  equipment: fc.array(
    fc.record({ height: fc.integer({ min: 1, max: 3 }), zoned: fc.boolean(), fields: fieldsArb }),
    { maxLength: 2 },
  ),
  plainEntityKinds: fc.array(fieldsArb, { maxLength: 1 }),
  components: fc.array(
    fc.record({
      panelFace: fc.constantFrom<PanelFace>("front", "rear"),
      countsTowardEquipment: fc.boolean(),
      equipmentPicks: picksArb,
      fields: fieldsArb,
    }),
    { maxLength: 2 },
  ),
  links: fc.array(fc.record({ componentPicks: picksArb, fields: fieldsArb }), { maxLength: 1 }),
  pairs: fc.array(
    fc.record({
      holderPicks: picksArb,
      otherEndPicks: picksArb,
      atMostOneOtherEnd: fc.boolean(),
    }),
    { maxLength: 1 },
  ),
  memberships: fc.array(
    fc.record({ memberPicks: fc.array(fc.nat({ max: 1_000 }), { minLength: 1, maxLength: 3 }) }),
    {
      maxLength: 1,
    },
  ),
  viewLayer: fc.boolean(),
});

// ---------------------------------------------------------------------------------------------
// Building a set from blueprints
// ---------------------------------------------------------------------------------------------

const kind = (name: string): KindName => name as KindName;

function fieldsOf(blueprints: readonly FieldBlueprint[]): {
  public: FieldDeclPublic[];
  types: FieldTypeInfo[];
} {
  const result = { public: [] as FieldDeclPublic[], types: [] as FieldTypeInfo[] };
  for (const [index, bp] of blueprints.entries()) {
    const name = `f${index}`;
    result.public.push({
      name,
      label: `Field ${index}`,
      ...(bp.forDisplay !== undefined ? { forDisplay: bp.forDisplay } : {}),
      ...(bp.searchField !== undefined ? { searchField: bp.searchField } : {}),
    });
    result.types.push({ name, valueType: bp.valueType });
  }
  return result;
}

/** The distinct kinds that the picks name in `pool`, in pick order; empty for an empty pool. */
function picked(pool: readonly KindName[], picks: readonly number[]): KindName[] {
  if (pool.length === 0) {
    return [];
  }
  const result: KindName[] = [];
  for (const pick of picks) {
    const name = pool[pick % pool.length];
    if (name !== undefined && !result.includes(name)) {
      result.push(name);
    }
  }
  return result;
}

interface ExtensionParts {
  name: string;
  feature: FeatureId;
  bp: ExtensionBlueprint;
  entityKinds: EntityKindPublic[];
  equipmentKinds: EquipmentKindPublic[];
  rackKinds: RackKindPublic[];
  componentKinds: ComponentKindPublic[];
  linkKinds: LinkKindPublic[];
  associationKinds: ExtensionDeclarationPublic["associationKinds"];
}

/** Builds the set from one blueprint per generated Extension, after the Compute_Extension. */
export function buildPublicDeclarations(
  blueprints: readonly ExtensionBlueprint[],
): PublicDeclarationSet {
  const entityKinds: EntityKindInfo[] = [...COMPUTE_STRUCTURE.entityKinds];
  const equipmentKinds: EquipmentKindInfo[] = [...COMPUTE_STRUCTURE.equipmentKinds];
  const rackKinds: RackKindInfo[] = [...COMPUTE_STRUCTURE.rackKinds];
  const componentKinds: ComponentKindInfo[] = [];
  const linkKinds: LinkKindInfo[] = [];
  const pairKinds: PairKindInfo[] = [...COMPUTE_STRUCTURE.pairKinds];
  const membershipKinds: MembershipKindInfo[] = [];
  const features: FeatureId[] = [...COMPUTE_STRUCTURE.features];

  // Pass 1: entity kinds, Equipment_Kinds, and Rack_Kinds of every Extension, so that the later
  // passes can pick among the kinds of the whole set.
  const parts: ExtensionParts[] = blueprints.map((bp, index) => {
    const d = index + 1;
    const name = `Ext${d}`;
    const feature = `ext${d}-items` as FeatureId;
    features.push(feature);
    const ext: ExtensionParts = {
      name,
      feature,
      bp,
      entityKinds: [],
      equipmentKinds: [],
      rackKinds: [],
      componentKinds: [],
      linkKinds: [],
      associationKinds: [],
    };
    const rackKind = kind(`Rack_${d}`);
    for (const [u, eq] of bp.equipment.entries()) {
      const entityKind = kind(`Ent_${d}_${u}`);
      const equipmentKind = kind(`Eq_${d}_${u}`);
      const fields = fieldsOf(eq.fields);
      ext.entityKinds.push({ name: entityKind, fields: fields.public, features: [feature] });
      entityKinds.push({
        name: entityKind,
        extension: name,
        equipmentKind,
        group: false,
        fields: fields.types,
      });
      ext.equipmentKinds.push({
        name: equipmentKind,
        height: eq.height,
        appearanceId: `appearance-${equipmentKind}`,
      });
      equipmentKinds.push({
        name: equipmentKind,
        extension: name,
        entityKind,
        rackKind,
        height: eq.height,
        zoned: eq.zoned,
      });
    }
    if (bp.equipment.length > 0) {
      ext.rackKinds.push({ name: rackKind, overviewAppearanceId: `overview-${rackKind}` });
      rackKinds.push({
        name: rackKind,
        extension: name,
        equipmentKinds: ext.equipmentKinds.map((eq) => eq.name),
      });
    }
    for (const [u, fieldBps] of bp.plainEntityKinds.entries()) {
      const entityKind = kind(`Thing_${d}_${u}`);
      const fields = fieldsOf(fieldBps);
      ext.entityKinds.push({ name: entityKind, fields: fields.public, features: [feature] });
      entityKinds.push({ name: entityKind, extension: name, group: false, fields: fields.types });
    }
    return ext;
  });

  // Pass 2: Component_Kinds, on the Equipment_Kinds of any Extension.
  const equipmentPool = equipmentKinds.map((eq) => eq.name);
  for (const [index, ext] of parts.entries()) {
    const d = index + 1;
    for (const [u, ck] of ext.bp.components.entries()) {
      const name = kind(`Comp_${d}_${u}`);
      const fields = fieldsOf(ck.fields);
      ext.componentKinds.push({
        name,
        panelFace: ck.panelFace,
        countsTowardEquipment: ck.countsTowardEquipment,
        appearanceId: `appearance-${name}`,
        fields: fields.public,
        features: [ext.feature],
      });
      componentKinds.push({
        name,
        extension: ext.name,
        equipmentKinds: picked(equipmentPool, ck.equipmentPicks),
        panelFace: ck.panelFace,
        countsTowardEquipment: ck.countsTowardEquipment,
        fields: fields.types,
      });
    }
  }

  // Pass 3: Link_Kinds, between the Component_Kinds of any Extension.
  const componentPool = componentKinds.map((ck) => ck.name);
  for (const [index, ext] of parts.entries()) {
    const d = index + 1;
    if (componentPool.length === 0) {
      continue;
    }
    for (const [u, lk] of ext.bp.links.entries()) {
      const name = kind(`Link_${d}_${u}`);
      const fields = fieldsOf(lk.fields);
      ext.linkKinds.push({
        name,
        route: "overhead-trays",
        appearanceId: `appearance-${name}`,
        fields: fields.public,
        features: [ext.feature],
      });
      linkKinds.push({
        name,
        extension: ext.name,
        componentKinds: picked(componentPool, lk.componentPicks),
        fields: fields.types,
      });
    }
  }

  // Pass 4: Association_Kinds over the kinds of the whole set.
  const linkPool = linkKinds.map((lk) => lk.name);
  const holderPool = [...equipmentPool, ...componentPool];
  const endPool = [...equipmentPool, ...componentPool, ...linkPool];
  for (const [index, ext] of parts.entries()) {
    const d = index + 1;
    for (const [u, pair] of ext.bp.pairs.entries()) {
      const name = kind(`Pair_${d}_${u}`);
      ext.associationKinds.push({ name, features: [ext.feature] });
      pairKinds.push({
        name,
        extension: ext.name,
        holderKinds: picked(holderPool, pair.holderPicks),
        otherEndKinds: picked(endPool, pair.otherEndPicks),
        atMostOneOtherEnd: pair.atMostOneOtherEnd,
      });
    }
    for (const [u, membership] of ext.bp.memberships.entries()) {
      const name = kind(`Member_${d}_${u}`);
      const groupEntityKind = kind(`Group_${d}_${u}`);
      ext.entityKinds.push({ name: groupEntityKind, fields: [], features: [ext.feature] });
      entityKinds.push({ name: groupEntityKind, extension: ext.name, group: true, fields: [] });
      ext.associationKinds.push({
        name,
        membershipGroupEntityKind: groupEntityKind,
        features: [ext.feature],
      });
      membershipKinds.push({
        name,
        extension: ext.name,
        groupEntityKind,
        memberKinds: picked(endPool, membership.memberPicks),
      });
    }
  }

  const declarations: ExtensionDeclarationPublic[] = [
    COMPUTE_PUBLIC_DECLARATION,
    ...parts.map(
      (ext, index): ExtensionDeclarationPublic => ({
        name: ext.name,
        entityKinds: ext.entityKinds,
        equipmentKinds: ext.equipmentKinds,
        rackKinds: ext.rackKinds,
        componentKinds: ext.componentKinds,
        linkKinds: ext.linkKinds,
        associationKinds: ext.associationKinds,
        ...(ext.bp.viewLayer ? { viewLayer: `Layer ${index + 1}` } : {}),
        operations: [],
      }),
    ),
  ];
  return {
    declarations,
    structure: {
      entityKinds,
      equipmentKinds,
      rackKinds,
      componentKinds,
      linkKinds,
      pairKinds,
      membershipKinds,
      features,
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The arbitrary
// ---------------------------------------------------------------------------------------------

export interface PublicDeclarationsOptions {
  /** The most Extensions besides the Compute_Extension; default 3. */
  readonly maxExtensions?: number;
}

/**
 * Sets of public Extension_Declaration parts: the Compute_Extension's first, then 0 to
 * `maxExtensions` generated Extensions.
 */
export function arbPublicDeclarations(
  options: PublicDeclarationsOptions = {},
): fc.Arbitrary<PublicDeclarationSet> {
  return fc
    .array(extensionBlueprintArb, { maxLength: options.maxExtensions ?? 3 })
    .map(buildPublicDeclarations);
}

// ---------------------------------------------------------------------------------------------
// Lookups over a set
// ---------------------------------------------------------------------------------------------

/** The Equipment_Kind information of a kind name, or undefined for a kind that is none. */
export function equipmentKindInfo(
  set: PublicDeclarationSet,
  name: KindName,
): EquipmentKindInfo | undefined {
  return set.structure.equipmentKinds.find((eq) => eq.name === name);
}

/** The entity kind information of a kind name, or undefined for a kind that is none. */
export function entityKindInfo(
  set: PublicDeclarationSet,
  name: KindName,
): EntityKindInfo | undefined {
  return set.structure.entityKinds.find((ek) => ek.name === name);
}

// ---------------------------------------------------------------------------------------------
// Client parts (bugfix component-labels-and-marker-overlap, tasks.md, task 1)
// ---------------------------------------------------------------------------------------------

/** The printable characters of the glyph atlas, without the space. */
const FACE_TEXT_CHARS: readonly string[] = Array.from(ATLAS_CHARSET).filter((c) => c !== " ");

const arbFaceText = (minLength: number, maxLength: number): fc.Arbitrary<string> =>
  fc.string({ unit: fc.constantFrom(...FACE_TEXT_CHARS), minLength, maxLength });

const arbFaces: fc.Arbitrary<PanelFace[]> = fc.constantFrom<PanelFace[]>(
  ["front"],
  ["rear"],
  ["front", "rear"],
);

function arbEquipmentAppearance(id: string): fc.Arbitrary<EquipmentAppearance> {
  return fc
    .record({
      marker: fc.option(
        fc.record({
          pattern: fc.constantFrom<MarkerPattern>(
            "diagonal-hatch-band",
            "dot-grid-band",
            "port-row-band",
          ),
          weight: fc.constantFrom<"bold" | "regular">("bold", "regular"),
          text: arbFaceText(1, 4),
          faces: arbFaces,
        }),
        { nil: undefined },
      ),
      label: fc.option(
        fc.oneof(
          fc.record({ text: arbFaceText(1, 24), faces: arbFaces }),
          fc.record({ text: arbFaceText(1, 8), field: fc.constant("name"), faces: arbFaces }),
        ),
        { nil: undefined },
      ),
    })
    .map(({ marker, label }) => ({
      id,
      faceStyle: `style-${id}`,
      statusLed: true as const,
      ...(marker === undefined ? {} : { marker }),
      ...(label === undefined ? {} : { label }),
    }));
}

function arbComponentAppearance(id: string): fc.Arbitrary<ComponentAppearance> {
  return fc.boolean().map((cued) => ({
    id,
    markerStyle: `marker-${id}`,
    ...(cued
      ? { stateCue: { field: "state", symbols: { Up: "chevron-up", Down: "chevron-down" } } }
      : {}),
  }));
}

/**
 * Client parts for a random subset of the appearance identifiers that the set declares: Equipment
 * appearances with or without a face marker (1 to 4 code points) and a face label (static text of
 * 1 to 24 code points, or a field label), and Component appearances with or without a state cue.
 * The kinds left out are drawn as plain units and plain markers.
 */
export function arbClientParts(set: PublicDeclarationSet): fc.Arbitrary<ClientExtensionPart[]> {
  return fc.tuple(
    ...set.declarations.map((decl) => {
      const equipmentIds = [...new Set(decl.equipmentKinds.map((k) => k.appearanceId))].filter(
        (id) => id !== "",
      );
      const componentIds = [...new Set(decl.componentKinds.map((k) => k.appearanceId))].filter(
        (id) => id !== "",
      );
      return fc
        .record({
          equipment: fc
            .subarray(equipmentIds)
            .chain((ids) => fc.tuple(...ids.map((id) => arbEquipmentAppearance(id)))),
          component: fc
            .subarray(componentIds)
            .chain((ids) => fc.tuple(...ids.map((id) => arbComponentAppearance(id)))),
        })
        .map(
          ({ equipment, component }): ClientExtensionPart => ({
            extension: decl.name,
            appearances: { equipment, component },
          }),
        );
    }),
  );
}

/** The most code points of a static face label on a face that also shows the Power_Indicator. */
const POWER_FACE_LABEL_MAX_LENGTH = 12;

/**
 * Client parts of `arbClientParts`, kept within the face-label bound of design.md, Fix
 * Implementation, Part 1, item 6: on the VM_Server front, which also shows the Power_Indicator,
 * the face label extent stays below 0.392 m. A field label is reserved at the 16-code-point bound
 * (0.405 m and more), so it leaves that front, and a static label keeps at most 12 code points.
 * A post-map, so the random stream of `arbClientParts` (and the recorded preservation baseline)
 * is unchanged.
 */
export function arbBoundedClientParts(
  set: PublicDeclarationSet,
): fc.Arbitrary<ClientExtensionPart[]> {
  const vmServerIds = new Set(
    set.declarations.flatMap((decl) =>
      decl.equipmentKinds
        .filter((k) => k.name === COMPUTE_KINDS.vmServer)
        .map((k) => k.appearanceId),
    ),
  );
  const bounded = (appearance: EquipmentAppearance): EquipmentAppearance => {
    const label = appearance.label;
    if (!vmServerIds.has(appearance.id) || label === undefined || !label.faces.includes("front")) {
      return appearance;
    }
    if (label.field === undefined) {
      const text = Array.from(label.text).slice(0, POWER_FACE_LABEL_MAX_LENGTH).join("");
      return { ...appearance, label: { ...label, text } };
    }
    const { label: _dropped, ...rest } = appearance;
    const faces = label.faces.filter((f) => f !== "front");
    return faces.length === 0 ? rest : { ...rest, label: { ...label, faces } };
  };
  return arbClientParts(set).map((parts) =>
    parts.map((part) => ({
      ...part,
      appearances: {
        ...part.appearances,
        equipment: (part.appearances.equipment ?? []).map(bounded),
      },
    })),
  );
}
