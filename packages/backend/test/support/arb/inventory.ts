// fast-check arbitraries for raw reports and normalized Inventories (tasks.md, task 4.4).
//
// `arbRawInventory` builds `RawInventoryCase` values: for each of one or more Cloud_Connections,
// the input that `normalize` (task 4.1) takes, which is one full read (`RawInventory`), the
// Topology_Definition items in effect, the Capability_Set, the Cloud_Connection identifier, and the
// receipt time. Every kind comes from a resolved Extension_Registry: the Compute_Extension with the
// fixture Extension (`FIXTURE_REGISTRY`, the default), the Compute_Extension alone
// (`COMPUTE_REGISTRY`), no Extension (`EMPTY_REGISTRY`), or a registry built from a generated
// declaration set of task 3.6 (`registryForDeclarationSet`). `arbInventoryRegistry` draws one of
// them, so a test that wants every kind of registry chains it into `arbRawInventory`.
//
// The valid part of each report holds Regions and Availability_Zones, some of which the report's
// lists leave out (design choice 15); Hosts and VMs, where the registry declares them, with
// Cloud_Connections without Hosts, without VMs, and without either (`computeMode`); each VM's
// Hosting_Association to a Host of its Availability_Zone; Extension entities, fallback-kind
// resources, Components, and Links of the declared kinds; memberships in group entities; and pair
// Association_Kind relationships on their holders, whose other ends may lie in another Data_Hall of
// the Cloud_Connection. Provider identifiers are unique within each Cloud_Connection, apart from the
// Topology_Definition items that repeat a reported item's identifier so that the reported item
// supersedes them (`superseded`). Different Cloud_Connections may repeat each other's provider
// identifiers and Region names, as different accounts do. Each report also carries
// `incompleteReads` entries with and without a kind and a Region (design choice 17).
//
// With `inject: true`, each Cloud_Connection also carries invalid items, one labeled fault each
// (`INVENTORY_FAULT_LABELS`), and records with each fault the provider identifiers concerned and
// the problems that normalization records for it (`expectedProblems`, the recorded problems without
// their text), so that the Property 29 test (task 4.5) can check that each was skipped and recorded.
// An item of an undeclared kind is left out without a record, so its fault expects no problem and
// names the kind instead. Each fault touches only items made for it or adds one relationship to a
// valid item, so it violates one rule, and no fault changes what normalization does with another.
//
// `arbInventory` normalizes valid raw reports (without injected faults) and returns the normalized
// Inventories with the registry whose declarations they follow, for the Layout and health properties.
//
// Choices inside one Cloud_Connection are read from a generated list of numbers (`Tape`), so
// fast-check shrinks a failing case toward fewer and simpler items: an empty list makes every
// choice the first option and every count 0. The counts are small by default (a few Regions and
// Availability_Zones and dozens of items per Cloud_Connection), so 100 runs stay fast; `size`
// raises them.
import {
  type CapabilitySet,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type ConnectionId,
  type EntityKindDecl,
  type ExtensionDeclaration,
  type ExtensionModule,
  type FeatureId,
  type FieldDecl,
  type FieldScalar,
  type FieldValue,
  type FieldValues,
  type FieldValueType,
  type HealthSignalDecl,
  type HostFields,
  type IncompleteRead,
  type Inventory,
  type ItemKey,
  type KindName,
  type MembershipAssociationKindDecl,
  type PairAssociationKindDecl,
  type PowerState,
  type ProviderId,
  type ProviderOrder,
  type RawComponent,
  type RawEntity,
  type RawFallbackResource,
  type RawHealthSignal,
  type RawHost,
  type RawInventory,
  type RawLink,
  type RawVm,
  STATUS_SIGNAL,
  type TopologyEntryField,
  type TopologyItem,
  type VmFields,
} from "@rackwalk/contract";
import fc from "fast-check";
import { componentKey, entityKey, linkKey } from "../../../src/core/keys.js";
import { COMPUTE_EXTENSION_NAME, computeExtension } from "../../../src/extensions/compute.js";
import {
  buildExtensionRegistry,
  type ExtensionRegistry,
  type ExtensionRegistryResult,
  type RegistryExtensionConfig,
  type ResolvedAssociationKind,
  type ResolvedComponentKind,
  type ResolvedKind,
  type ResolvedLinkKind,
} from "../../../src/extensions/registry.js";
import {
  type NormalizeResult,
  normalize,
  type StructureProblem,
} from "../../../src/inventory/normalize.js";
import { FIXTURE_EXTENSION_NAME, fixtureExtension } from "../fixture-extension.js";
import { arbValidDeclarationSet, type DeclarationSetCase } from "./declarations.js";

// ---------------------------------------------------------------------------------------------
// Registries
// ---------------------------------------------------------------------------------------------

function registryOrThrow(result: ExtensionRegistryResult, what: string): ExtensionRegistry {
  if (!result.ok) {
    throw new Error(`${what}: ${result.faults.map((fault) => fault.message).join("; ")}`);
  }
  return result.registry;
}

/** The Compute_Extension alone, as the compiled modules give it. */
export const COMPUTE_REGISTRY: ExtensionRegistry = registryOrThrow(
  buildExtensionRegistry({}, [computeExtension]),
  "The Compute_Extension alone",
);

/** The Compute_Extension and the fixture Extension, the default registry of the arbitraries. */
export const FIXTURE_REGISTRY: ExtensionRegistry = registryOrThrow(
  buildExtensionRegistry({ extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } } }, [
    computeExtension,
    fixtureExtension,
  ]),
  "The Compute_Extension and the fixture Extension",
);

/** No Extension enabled: the Compute_Extension disabled (Req 9.36). */
export const EMPTY_REGISTRY: ExtensionRegistry = registryOrThrow(
  buildExtensionRegistry({ extensions: { [COMPUTE_EXTENSION_NAME]: { enabled: false } } }, [
    computeExtension,
  ]),
  "No Extension",
);

/** The code of a simulation definition that generates nothing, for generated declarations. */
const NO_SIMULATION = { generate: () => ({}), operationChanges: [] };

/**
 * The declaration with each of its kinds that no feature holds assigned to one more feature, so
 * that a Cloud_Adapter can report items of the kind (Req 9.9, 9.10). The generated declarations of
 * task 3.6 declare no feature.
 */
function withInventoryFeature(declaration: ExtensionDeclaration): ExtensionDeclaration {
  const assigned = new Set<KindName>(declaration.capabilityFeatures.flatMap(({ kinds }) => kinds));
  for (const association of declaration.associationKinds) {
    if (association.feature !== undefined) {
      assigned.add(association.name);
    }
  }
  const unassigned = [
    ...declaration.entityKinds,
    ...declaration.componentKinds,
    ...declaration.linkKinds,
    ...declaration.associationKinds,
  ]
    .map(({ name }) => name)
    .filter((name) => !assigned.has(name));
  if (unassigned.length === 0) {
    return declaration;
  }
  const feature = {
    id: `${declaration.name.toLowerCase()}-inventory` as FeatureId,
    kinds: unassigned,
    operations: [],
  };
  return { ...declaration, capabilityFeatures: [...declaration.capabilityFeatures, feature] };
}

/**
 * The registry of a valid declaration set of task 3.6, with every declaration enabled and the
 * configured slot counts and settings of the case. Each declaration gets a feature for its kinds
 * that no feature holds (`withInventoryFeature`). The Compute_Extension, where the set holds it,
 * is the compiled module.
 */
export function registryForDeclarationSet(c: DeclarationSetCase): ExtensionRegistry {
  const modules = c.declarations.map(
    (declaration): ExtensionModule =>
      declaration.name === COMPUTE_EXTENSION_NAME
        ? computeExtension
        : {
            declaration: withInventoryFeature(declaration),
            conditions: {},
            ...(declaration.simulation !== undefined ? { simulation: NO_SIMULATION } : {}),
            providerSupports: {},
          },
  );
  const extensions: Record<string, RegistryExtensionConfig> = {};
  for (const declaration of c.declarations) {
    extensions[declaration.name] = {
      enabled: true,
      settings: c.extensionSettings[declaration.name] ?? {},
    };
  }
  return registryOrThrow(
    buildExtensionRegistry(
      {
        extensions,
        hostSlotsPerRack: c.hostSlotsPerRack,
        vmSlotsPerRack: c.vmSlotsPerRack,
        rackKindSlots: c.rackKindSlots,
      },
      modules,
    ),
    "A generated declaration set",
  );
}

/** One of the registries above, or that of a generated declaration set. */
export const arbInventoryRegistry: fc.Arbitrary<ExtensionRegistry> = fc.oneof(
  { arbitrary: fc.constant(FIXTURE_REGISTRY), weight: 4 },
  { arbitrary: fc.constant(COMPUTE_REGISTRY), weight: 2 },
  { arbitrary: arbValidDeclarationSet.map(registryForDeclarationSet), weight: 3 },
  { arbitrary: fc.constant(EMPTY_REGISTRY), weight: 1 },
);

// ---------------------------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------------------------

/** The labels of the invalid items that `inject: true` adds, one per fault. */
export const INVENTORY_FAULT_LABELS = [
  /** A dangling reference: a Component names an entity that the report does not hold (Req 9.15). */
  "component-without-entity",
  /** A Component on an entity whose Equipment_Kind its Component_Kind does not list (Req 9.13, 9.15). */
  "component-equipment-kind-not-listed",
  /** A dangling reference: a Link names a Component that the report does not hold (Req 9.16). */
  "link-component-absent",
  /** A Link to a Component whose Component_Kind its Link_Kind does not list (Req 9.16). */
  "link-component-kind-not-listed",
  /** A Link that connects a Component to itself (Req 9.14, 9.16). */
  "link-self-connection",
  /** A Link between Components of two Data_Halls of the Cloud_Connection (Req 9.14, 9.16). */
  "link-across-data-halls",
  /** A membership whose member is not of a member kind of the Association_Kind (Req 9.24). */
  "membership-member-kind-not-allowed",
  /** A membership in a group entity that the report does not hold (Req 9.24). */
  "membership-group-entity-absent",
  /** A membership in an entity that is of no membership Association_Kind's group kind (Req 9.24). */
  "membership-group-entity-kind-mismatch",
  /** An entity, Component, Link, or pair relationship of an undeclared kind (Req 9.11). */
  "undeclared-kind",
  /** A pair relationship whose other end the report does not hold (Req 9.32). */
  "pair-other-end-absent",
  /** A pair relationship whose holder is of a kind that the Association_Kind does not allow (Req 9.32). */
  "pair-holder-kind-not-allowed",
  /** A pair relationship whose other end is of a kind that the Association_Kind does not allow (Req 9.32). */
  "pair-other-end-kind-not-allowed",
  /**
   * A holder that names two other ends of an `atMostOneOtherEnd` Association_Kind, such as a VM
   * that names two Hosts (Req 9.32; design choice 14).
   */
  "pair-more-than-one-other-end",
  /** An item whose provider identifier repeats one already in the Cloud_Connection (Req 2.7). */
  "duplicate-provider-id",
] as const;

export type InventoryFaultLabel = (typeof INVENTORY_FAULT_LABELS)[number];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/**
 * A problem that normalization records, without the Cloud_Connection identifier, which is that of
 * the Cloud_Connection case, and without the problem text.
 */
export type ExpectedProblem = DistributiveOmit<StructureProblem, "problem" | "connectionId">;

/** One invalid item or relationship that a Cloud_Connection's report or entries carry. */
export interface InjectedInventoryFault {
  readonly label: InventoryFaultLabel;
  /**
   * The provider identifiers concerned: the invalid item, the member, or the holder first, then
   * the items it names (an entity, Components, a group entity, or other ends), present or absent.
   */
  readonly providerIds: readonly ProviderId[];
  /**
   * The problems that normalization records for the fault. Empty for `undeclared-kind`: an item or
   * relationship of an undeclared kind is left out without a record.
   */
  readonly expectedProblems: readonly ExpectedProblem[];
  /** For `undeclared-kind`: the kind, of which the normalized Inventory holds no item or relationship. */
  readonly undeclaredKind?: KindName;
}

/** Which Hosts and VMs a Cloud_Connection reports, where the registry declares them. */
export const COMPUTE_MODES = ["hosts-and-vms", "no-hosts", "no-vms", "no-hosts-no-vms"] as const;

export type ComputeMode = (typeof COMPUTE_MODES)[number];

/** One Cloud_Connection: the input of `normalize` with what the arbitrary injected. */
export interface RawConnectionCase {
  readonly connectionId: ConnectionId;
  readonly raw: RawInventory;
  /** The Topology_Definition items in effect, the superseded ones among them. */
  readonly topology: readonly TopologyItem[];
  /** Every feature of the registry, so that every declared kind is reported. */
  readonly capabilitySet: CapabilitySet;
  readonly receivedAt: number;
  /**
   * Which Hosts and VMs the valid part of the report may hold. A mode that allows them still holds
   * none where every count is 0; a fault may add a Host or VM that it needs.
   */
  readonly computeMode: ComputeMode;
  /** The injected faults; empty unless `inject` is set. */
  readonly faults: readonly InjectedInventoryFault[];
  /**
   * The Topology_Definition items that repeat a reported item's provider identifier, or whose
   * member has reported memberships of the item's Association_Kind, so that normalization returns
   * them as superseded (administration Req 5.13).
   */
  readonly superseded: readonly TopologyItem[];
}

/** One or more Cloud_Connections with the registry whose declarations their kinds follow. */
export interface RawInventoryCase {
  readonly registry: ExtensionRegistry;
  readonly connections: readonly RawConnectionCase[];
}

/** The counts that bound the size of each Cloud_Connection. */
export interface InventorySize {
  readonly maxRegions: number;
  readonly maxZonesPerRegion: number;
  readonly maxHostsPerZone: number;
  readonly maxVmsPerZone: number;
  /** Per Region, of each Extension entity kind and of the fallback-kind resources. */
  readonly maxEntitiesPerKind: number;
  /** Per entity, of each Component_Kind that the entity's Equipment_Kind allows. */
  readonly maxComponentsPerOwner: number;
  /** Per Region, of each Link_Kind. */
  readonly maxLinksPerKind: number;
  readonly maxGroupsPerMember: number;
  /** Per holder, of each pair Association_Kind without `atMostOneOtherEnd`. */
  readonly maxOtherEnds: number;
  /** Per Topology_Definition entry kind, of new and of superseded items each. */
  readonly maxTopologyItems: number;
  /** Per Cloud_Connection, with `inject: true`. */
  readonly maxFaults: number;
  readonly maxIncompleteReads: number;
}

export const DEFAULT_INVENTORY_SIZE: InventorySize = {
  maxRegions: 3,
  maxZonesPerRegion: 3,
  maxHostsPerZone: 2,
  maxVmsPerZone: 3,
  maxEntitiesPerKind: 2,
  maxComponentsPerOwner: 2,
  maxLinksPerKind: 3,
  maxGroupsPerMember: 2,
  maxOtherEnds: 2,
  maxTopologyItems: 2,
  maxFaults: 4,
  maxIncompleteReads: 2,
};

export interface RawInventoryOptions {
  /** The registry whose kinds the reports hold; `FIXTURE_REGISTRY` by default. */
  readonly registry?: ExtensionRegistry;
  /** 1 by default. */
  readonly minConnections?: number;
  /** 2 by default. */
  readonly maxConnections?: number;
  /** Add invalid items, 0 to `maxFaults` per Cloud_Connection; false by default. */
  readonly inject?: boolean;
  /** Add Topology_Definition items for the kinds that the declarations' entries name; true by default. */
  readonly topology?: boolean;
  /** Add `incompleteReads` entries; true by default. */
  readonly incompleteReads?: boolean;
  /** Raise or lower the counts of `DEFAULT_INVENTORY_SIZE`. */
  readonly size?: Partial<InventorySize>;
}

export type InventoryOptions = Omit<RawInventoryOptions, "inject">;

/** One normalized Cloud_Connection with the raw case it comes from. */
export interface NormalizedConnection {
  readonly raw: RawConnectionCase;
  readonly inventory: Inventory;
}

/** Valid normalized Inventories with the registry whose declarations they follow. */
export interface InventoryCase {
  readonly registry: ExtensionRegistry;
  readonly connections: readonly NormalizedConnection[];
  /** The Inventory of each Cloud_Connection, in the order of `connections`. */
  readonly inventories: readonly Inventory[];
}

/** Normalizes one Cloud_Connection of a case with the case's registry. */
export function normalizeConnection(
  registry: ExtensionRegistry,
  connection: RawConnectionCase,
): NormalizeResult {
  return normalize({
    raw: connection.raw,
    topology: connection.topology,
    registry,
    capabilitySet: connection.capabilitySet,
    connectionId: connection.connectionId,
    receivedAt: connection.receivedAt,
  });
}

// ---------------------------------------------------------------------------------------------
// Choices
// ---------------------------------------------------------------------------------------------

/** The largest number on a tape. The Layout arbitraries (task 6.4) share the tape. */
export const TAPE_MAX = 0xffff;

/**
 * The choices of one Cloud_Connection, read in order from generated numbers. A tape shorter than
 * the choices repeats with a different mix in each round, and an empty tape gives 0 for every
 * choice: every count 0, every chance false, and every pick the first option.
 */
export class Tape {
  readonly #values: readonly number[];
  #position = 0;

  constructor(values: readonly number[]) {
    this.#values = values;
  }

  #next(): number {
    const length = this.#values.length;
    if (length === 0) {
      return 0;
    }
    const index = this.#position;
    this.#position += 1;
    const value = this.#values[index % length] ?? 0;
    const round = Math.floor(index / length);
    return round === 0 ? value : (value * 31 + round * 40_503 + index) % (TAPE_MAX + 1);
  }

  /** A whole number from 0 to `count - 1`; 0 where `count` is 1 or less. */
  below(count: number): number {
    return count <= 1 ? 0 : this.#next() % count;
  }

  between(min: number, max: number): number {
    return min + this.below(max - min + 1);
  }

  /** True `numerator` times in `denominator`; false on an empty tape. */
  chance(numerator: number, denominator: number): boolean {
    return this.below(denominator) >= denominator - numerator;
  }

  pick<T>(items: readonly T[]): T {
    const item = items[this.below(items.length)];
    if (item === undefined) {
      throw new Error("a pick from an empty list");
    }
    return item;
  }

  /** Up to `count` different elements. */
  sample<T>(items: readonly T[], count: number): T[] {
    const pool = [...items];
    const chosen: T[] = [];
    while (chosen.length < count && pool.length > 0) {
      const [item] = pool.splice(this.below(pool.length), 1);
      if (item !== undefined) {
        chosen.push(item);
      }
    }
    return chosen;
  }

  shuffle<T>(items: T[]): T[] {
    for (let index = items.length - 1; index > 0; index -= 1) {
      const other = this.below(index + 1);
      const item = items[index] as T;
      items[index] = items[other] as T;
      items[other] = item;
    }
    return items;
  }
}

// ---------------------------------------------------------------------------------------------
// The kinds of a registry
// ---------------------------------------------------------------------------------------------

type EntityRole = "host" | "vm" | "extension" | "fallback";

interface EntityKindModel {
  readonly name: KindName;
  readonly decl: EntityKindDecl;
  /** The Equipment_Kind of the kind's entities, or undefined for a kind without Equipment. */
  readonly equipmentKind: KindName | undefined;
  readonly role: EntityRole;
}

interface MembershipKindModel {
  readonly name: KindName;
  readonly decl: MembershipAssociationKindDecl;
}

interface PairKindModel {
  readonly name: KindName;
  readonly decl: PairAssociationKindDecl;
}

/**
 * A kind of which a fault can make a valid item. `endKind` is the kind under which
 * Association_Kinds name the item: the Equipment_Kind of an entity, undefined for an entity
 * without Equipment, and the kind itself for a Component or Link.
 */
type KindOption =
  | {
      readonly category: "entity";
      readonly endKind: KindName | undefined;
      readonly entity: EntityKindModel;
    }
  | {
      readonly category: "component";
      readonly endKind: KindName;
      readonly component: ResolvedComponentKind;
    }
  | { readonly category: "link"; readonly endKind: KindName; readonly link: ResolvedLinkKind };

/** A kind that a Topology_Definition entry names, with the declared fields that entries give. */
type TopologyKind =
  | {
      readonly category: "entity";
      readonly entity: EntityKindModel;
      readonly fields: readonly TopologyEntryField[];
    }
  | {
      readonly category: "component";
      readonly component: ResolvedComponentKind;
      readonly fields: readonly TopologyEntryField[];
    }
  | {
      readonly category: "link";
      readonly link: ResolvedLinkKind;
      readonly fields: readonly TopologyEntryField[];
    }
  | { readonly category: "membership"; readonly membership: MembershipKindModel };

/** What the generation reads of a registry, with the Capability_Set of every feature. */
interface KindModel {
  readonly capabilitySet: CapabilitySet;
  readonly features: ReadonlySet<FeatureId>;
  readonly host: EntityKindModel | undefined;
  readonly vm: EntityKindModel | undefined;
  /** The reported entity kinds other than Host, VM, and the fallback kind. */
  readonly extensionEntityKinds: readonly EntityKindModel[];
  /** The fallback kind, where the Capability_Set admits it. */
  readonly fallback: EntityKindModel | undefined;
  /** Host, VM, and the Extension entity kinds: the kinds that are reported as entities. */
  readonly creatableEntityKinds: readonly EntityKindModel[];
  readonly componentKinds: readonly ResolvedComponentKind[];
  readonly linkKinds: readonly ResolvedLinkKind[];
  readonly membershipKinds: readonly MembershipKindModel[];
  readonly pairKinds: readonly PairKindModel[];
  /** The entity kinds of which each Component_Kind's Components can be made. */
  readonly ownerKinds: ReadonlyMap<KindName, readonly EntityKindModel[]>;
  readonly creatableComponentKinds: readonly ResolvedComponentKind[];
  readonly creatableLinkKinds: readonly ResolvedLinkKind[];
  readonly options: readonly KindOption[];
  readonly topologyKinds: readonly TopologyKind[];
  /** The group entity kinds of the membership Association_Kinds. */
  readonly groupKinds: ReadonlySet<KindName>;
  /** The entity kinds, Component_Kinds, and Link_Kinds, for `incompleteReads`. */
  readonly itemKindNames: readonly KindName[];
  /** The Health_Signal values that the simulation definitions give for faults, by kind and name. */
  readonly signalPools: ReadonlyMap<string, readonly FieldValue[]>;
  readonly faultLabels: readonly InventoryFaultLabel[];
}

function isMembership(
  kind: ResolvedAssociationKind,
): kind is ResolvedAssociationKind & { decl: MembershipAssociationKindDecl } {
  return kind.decl.membershipGroupEntityKind !== undefined;
}

function isPair(
  kind: ResolvedAssociationKind,
): kind is ResolvedAssociationKind & { decl: PairAssociationKindDecl } {
  return kind.decl.membershipGroupEntityKind === undefined;
}

function lists(kinds: readonly KindName[], kind: KindName | undefined): boolean {
  return kind !== undefined && kinds.includes(kind);
}

function poolKey(kind: KindName, signal: string): string {
  return `${kind}\u0000${signal}`;
}

const modelCache = new WeakMap<ExtensionRegistry, KindModel>();

function kindModelOf(registry: ExtensionRegistry): KindModel {
  const cached = modelCache.get(registry);
  if (cached !== undefined) {
    return cached;
  }
  const capabilitySet: CapabilitySet = registry.features.map(({ id }) => id);
  const features = new Set<FeatureId>(capabilitySet);
  const admitted = (kind: ResolvedKind): boolean =>
    kind.features.some((feature) => features.has(feature));
  const fallbackName = registry.fallbackKind();

  const entityModels = new Map<KindName, EntityKindModel>();
  const admittedEntities: EntityKindModel[] = [];
  const componentKinds: ResolvedComponentKind[] = [];
  const linkKinds: ResolvedLinkKind[] = [];
  const membershipKinds: MembershipKindModel[] = [];
  const pairKinds: PairKindModel[] = [];
  const itemKindNames: KindName[] = [];
  const signalPools = new Map<string, FieldValue[]>();

  for (const declaration of registry.declarations) {
    for (const kind of declaration.entityKinds) {
      const role: EntityRole =
        kind.name === COMPUTE_KINDS.host
          ? "host"
          : kind.name === COMPUTE_KINDS.vm
            ? "vm"
            : kind.name === fallbackName
              ? "fallback"
              : "extension";
      const model: EntityKindModel = {
        name: kind.name,
        decl: kind.decl,
        equipmentKind: kind.equipmentKind,
        role,
      };
      entityModels.set(kind.name, model);
      itemKindNames.push(kind.name);
      if (admitted(kind)) {
        admittedEntities.push(model);
      }
    }
    for (const kind of declaration.componentKinds) {
      itemKindNames.push(kind.name);
      if (admitted(kind)) {
        componentKinds.push(kind);
      }
    }
    for (const kind of declaration.linkKinds) {
      itemKindNames.push(kind.name);
      if (admitted(kind)) {
        linkKinds.push(kind);
      }
    }
    for (const kind of declaration.associationKinds) {
      if (!admitted(kind)) {
        continue;
      }
      if (isMembership(kind)) {
        membershipKinds.push({ name: kind.name, decl: kind.decl });
      } else if (isPair(kind)) {
        pairKinds.push({ name: kind.name, decl: kind.decl });
      }
    }
    for (const fault of declaration.declaration.simulation?.faults ?? []) {
      for (const values of [fault.degraded, fault.critical]) {
        for (const [signal, value] of Object.entries(values ?? {})) {
          const key = poolKey(fault.kind, signal);
          signalPools.set(key, [...(signalPools.get(key) ?? []), value]);
        }
      }
    }
  }

  const creatableEntityKinds = admittedEntities.filter(({ role }) => role !== "fallback");
  const ownerKinds = new Map<KindName, EntityKindModel[]>();
  for (const kind of componentKinds) {
    ownerKinds.set(
      kind.name,
      creatableEntityKinds.filter(({ equipmentKind }) =>
        lists(kind.decl.equipmentKinds, equipmentKind),
      ),
    );
  }
  const creatableComponentKinds = componentKinds.filter(
    ({ name }) => (ownerKinds.get(name) ?? []).length > 0,
  );
  const creatableLinkKinds = linkKinds.filter((link) =>
    creatableComponentKinds.some(({ name }) => link.decl.componentKinds.includes(name)),
  );
  const options: KindOption[] = [
    ...creatableEntityKinds.map(
      (entity): KindOption => ({ category: "entity", endKind: entity.equipmentKind, entity }),
    ),
    ...creatableComponentKinds.map(
      (component): KindOption => ({ category: "component", endKind: component.name, component }),
    ),
    ...creatableLinkKinds.map(
      (link): KindOption => ({ category: "link", endKind: link.name, link }),
    ),
  ];

  // Topology_Definition items need no feature (Req 9.10), so their kinds need not be admitted.
  const topologyKinds: TopologyKind[] = [];
  for (const declaration of registry.declarations) {
    for (const entry of declaration.declaration.topologyEntries) {
      const kind = registry.kind(entry.kind);
      const entity = entityModels.get(entry.kind);
      if (kind?.category === "entity" && entity !== undefined) {
        topologyKinds.push({ category: "entity", entity, fields: entry.fields });
      } else if (kind?.category === "component") {
        topologyKinds.push({ category: "component", component: kind, fields: entry.fields });
      } else if (kind?.category === "link") {
        topologyKinds.push({ category: "link", link: kind, fields: entry.fields });
      } else if (kind?.category === "association" && isMembership(kind)) {
        topologyKinds.push({
          category: "membership",
          membership: { name: kind.name, decl: kind.decl },
        });
      }
    }
  }

  const partial = {
    capabilitySet,
    features,
    host: admittedEntities.find(({ role }) => role === "host"),
    vm: admittedEntities.find(({ role }) => role === "vm"),
    extensionEntityKinds: admittedEntities.filter(({ role }) => role === "extension"),
    fallback: admittedEntities.find(({ role }) => role === "fallback"),
    creatableEntityKinds,
    componentKinds,
    linkKinds,
    membershipKinds,
    pairKinds,
    ownerKinds,
    creatableComponentKinds,
    creatableLinkKinds,
    options,
    topologyKinds,
    groupKinds: new Set(membershipKinds.map(({ decl }) => decl.membershipGroupEntityKind)),
    itemKindNames,
    signalPools,
  };
  const model: KindModel = { ...partial, faultLabels: faultLabelsOf(partial) };
  modelCache.set(registry, model);
  return model;
}

// ---------------------------------------------------------------------------------------------
// Which faults a registry allows
// ---------------------------------------------------------------------------------------------

/** The member kinds of the membership Association_Kinds whose group entity kind is `groupKind`. */
function memberKindsOf(model: Omit<KindModel, "faultLabels">, groupKind: KindName): Set<KindName> {
  return new Set(
    model.membershipKinds
      .filter(({ decl }) => decl.membershipGroupEntityKind === groupKind)
      .flatMap(({ decl }) => decl.memberKinds),
  );
}

function holderOptions(model: Omit<KindModel, "faultLabels">, pair: PairKindModel): KindOption[] {
  return model.options.filter(
    (option) => option.category !== "link" && lists(pair.decl.holderKinds, option.endKind),
  );
}

function wrongHolderOptions(
  model: Omit<KindModel, "faultLabels">,
  pair: PairKindModel,
): KindOption[] {
  return model.options.filter(
    (option) => option.category !== "link" && !lists(pair.decl.holderKinds, option.endKind),
  );
}

function otherEndOptions(model: Omit<KindModel, "faultLabels">, pair: PairKindModel): KindOption[] {
  return model.options.filter((option) => lists(pair.decl.otherEndKinds, option.endKind));
}

function wrongOtherEndOptions(
  model: Omit<KindModel, "faultLabels">,
  pair: PairKindModel,
): KindOption[] {
  return model.options.filter((option) => !lists(pair.decl.otherEndKinds, option.endKind));
}

function groupKindModel(
  model: Omit<KindModel, "faultLabels">,
  membership: MembershipKindModel,
): EntityKindModel | undefined {
  return model.creatableEntityKinds.find(
    ({ name }) => name === membership.decl.membershipGroupEntityKind,
  );
}

/** The faults that the kinds of a registry allow a Cloud_Connection to carry. */
function faultLabelsOf(model: Omit<KindModel, "faultLabels">): InventoryFaultLabel[] {
  const labels: InventoryFaultLabel[] = [];
  const entityOptions = model.options.filter((option) => option.category === "entity");
  const add = (label: InventoryFaultLabel, applies: boolean): void => {
    if (applies) {
      labels.push(label);
    }
  };
  add("component-without-entity", model.componentKinds.length > 0);
  add(
    "component-equipment-kind-not-listed",
    model.componentKinds.some((kind) =>
      entityOptions.some((option) => !lists(kind.decl.equipmentKinds, option.endKind)),
    ),
  );
  const linkable = model.creatableLinkKinds.length > 0;
  add("link-component-absent", linkable);
  add(
    "link-component-kind-not-listed",
    model.creatableLinkKinds.some((link) =>
      model.creatableComponentKinds.some(({ name }) => !link.decl.componentKinds.includes(name)),
    ),
  );
  add("link-self-connection", linkable);
  add("link-across-data-halls", linkable);
  add(
    "membership-member-kind-not-allowed",
    model.membershipKinds.some((membership) => {
      const allowed = memberKindsOf(model, membership.decl.membershipGroupEntityKind);
      return (
        groupKindModel(model, membership) !== undefined &&
        model.options.some(({ endKind }) => endKind === undefined || !allowed.has(endKind))
      );
    }),
  );
  const members = model.membershipKinds.length > 0 && model.options.length > 0;
  add("membership-group-entity-absent", members);
  add(
    "membership-group-entity-kind-mismatch",
    members &&
      (model.fallback !== undefined ||
        model.creatableEntityKinds.some(({ name }) => !model.groupKinds.has(name))),
  );
  add("undeclared-kind", true);
  for (const label of PAIR_FAULT_LABELS) {
    add(
      label,
      model.pairKinds.some((pair) => pairFaultApplies(model, label, pair)),
    );
  }
  add("duplicate-provider-id", model.options.length > 0);
  return labels;
}

const PAIR_FAULT_LABELS = [
  "pair-other-end-absent",
  "pair-holder-kind-not-allowed",
  "pair-other-end-kind-not-allowed",
  "pair-more-than-one-other-end",
] as const satisfies readonly InventoryFaultLabel[];

type PairFaultLabel = (typeof PAIR_FAULT_LABELS)[number];

/** Whether a fault of the label can be made with relationships of the pair Association_Kind. */
function pairFaultApplies(
  model: Omit<KindModel, "faultLabels">,
  label: PairFaultLabel,
  pair: PairKindModel,
): boolean {
  if (label === "pair-holder-kind-not-allowed") {
    return wrongHolderOptions(model, pair).length > 0;
  }
  const holders = holderOptions(model, pair).length > 0;
  if (label === "pair-other-end-kind-not-allowed") {
    return holders && wrongOtherEndOptions(model, pair).length > 0;
  }
  if (label === "pair-more-than-one-other-end") {
    return holders && pair.decl.atMostOneOtherEnd === true;
  }
  return holders;
}

/** The fault labels that `inject: true` draws from for the registry's kinds. */
export function applicableFaultLabels(registry: ExtensionRegistry): readonly InventoryFaultLabel[] {
  return kindModelOf(registry).faultLabels;
}

// ---------------------------------------------------------------------------------------------
// Values
// ---------------------------------------------------------------------------------------------

const HEALTH_STATUSES = ["ok", "warning", "fault"] as const;
const POWER_STATES: readonly PowerState[] = [
  "Running",
  "Stopped",
  "Suspended",
  "Pending",
  "Unknown",
];
const GIB = 1_073_741_824;

/** The Region names of each Cloud_Connection; Cloud_Connections share them, as accounts do. */
const REGION_NAMES = [
  "eu-west-1",
  "us-east-1",
  "ap-southeast-2",
  "sa-east-1",
  "ca-central-1",
  "me-south-1",
] as const;
const ZONE_LETTERS = "abcdefghijklmnopqrstuvwxyz";

/** The forms of the provider identifiers of one Cloud_Connection; a provider identifier may hold `:`. */
const PROVIDER_ID_STYLES = ["", "arn:rw:", "rw/"] as const;

/** Decorations of Cloud_Connection identifiers that the key encoding must handle (Req 2.7). */
const CONNECTION_ID_DECORATIONS = ["", ":x", "%y", "%3A"] as const;

/** The provider types of the generated fallback-kind resources. */
const PROVIDER_TYPES = ["rw::disk", "rw::database", "rw::load-balancer", "rw::bucket"] as const;

function scalarPool(type: FieldValueType): readonly FieldScalar[] {
  switch (type) {
    case "string":
    case "string-list":
      return ["ok", "up"];
    case "number":
    case "number-list":
      return [0, 0.5, 1, 2];
    case "boolean":
    case "boolean-list":
      return [true, false];
  }
}

function isList(type: FieldValueType): boolean {
  return type === "string-list" || type === "number-list" || type === "boolean-list";
}

// ---------------------------------------------------------------------------------------------
// One Cloud_Connection
// ---------------------------------------------------------------------------------------------

interface ZonePlan {
  readonly name: string;
  /** Whether the report's `availabilityZones` lists the Availability_Zone. */
  readonly listed: boolean;
}

interface RegionPlan {
  readonly name: string;
  /** Whether the report's `regions` lists the Region. */
  readonly listed: boolean;
  readonly zones: ZonePlan[];
}

/** What can carry memberships and pair relationships: a reported entity, Component, or Link. */
interface Relatable {
  groupEntities?: ProviderId[];
  pairAssociations?: Record<KindName, ProviderId[]>;
}

/** One valid item of the Cloud_Connection, which relationships and faults may name. */
interface ItemRef {
  readonly providerId: ProviderId;
  readonly category: "entity" | "component" | "link";
  /** The entity kind, Component_Kind, or Link_Kind. */
  readonly kind: KindName;
  /** The kind under which Association_Kinds name the item (see `KindOption`). */
  readonly endKind: KindName | undefined;
  /** The Region of the entity, or of the entity of the Component or of the Link's first Component. */
  readonly region: string;
  /** An entity's Availability_Zone or "none"; undefined otherwise. */
  readonly zone: string | undefined;
  readonly source: "reported" | "topology";
  readonly fallback: boolean;
  /** Where relationships are added; undefined for a fallback-kind resource and a Topology_Definition item. */
  readonly relatable: Relatable | undefined;
  /** The raw item, for duplicates and superseded copies. */
  readonly raw: RawEntity | RawFallbackResource | RawComponent | RawLink;
}

interface ConnectionBlueprint {
  readonly regionCount: number;
  readonly zoneCounts: readonly number[];
  readonly computeMode: ComputeMode;
  readonly idDecoration: string;
  readonly providerIdStyle: string;
  readonly receivedAt: number;
  readonly orderBasis: ProviderOrder["basis"];
  readonly faults: readonly InventoryFaultLabel[];
  readonly tape: readonly number[];
}

interface BuildSettings {
  readonly size: InventorySize;
  readonly topology: boolean;
  readonly incompleteReads: boolean;
}

const NO_ZONE = "none";

class ConnectionBuilder {
  readonly #model: KindModel;
  readonly #size: InventorySize;
  readonly #tape: Tape;
  readonly #connectionId: ConnectionId;
  readonly #receivedAt: number;
  readonly #idStyle: string;
  #counter = 0;

  readonly regions: RegionPlan[] = [];
  readonly entities: RawEntity[] = [];
  readonly fallbackResources: RawFallbackResource[] = [];
  readonly components: RawComponent[] = [];
  readonly links: RawLink[] = [];
  readonly topology: TopologyItem[] = [];
  readonly superseded: TopologyItem[] = [];
  readonly faults: InjectedInventoryFault[] = [];
  /** Every valid item, in the order of creation. */
  readonly items: ItemRef[] = [];
  /** The membership Association_Kinds of each reported member's memberships. */
  readonly #reportedMembershipKinds = new Map<ProviderId, Set<KindName>>();
  /** The provider identifiers that duplicate faults repeat, so that each is repeated once. */
  readonly #repeated = new Set<ProviderId>();

  constructor(
    model: KindModel,
    size: InventorySize,
    tape: Tape,
    connectionId: ConnectionId,
    receivedAt: number,
    idStyle: string,
  ) {
    this.#model = model;
    this.#size = size;
    this.#tape = tape;
    this.#connectionId = connectionId;
    this.#receivedAt = receivedAt;
    this.#idStyle = idStyle;
  }

  // --- identifiers and keys -----------------------------------------------------------------

  /**
   * A provider identifier that nothing in the Cloud_Connection holds yet. Each ends in `-` and a
   * number that no other identifier of the Cloud_Connection ends in, so all differ.
   */
  freshId(stem: string): ProviderId {
    const id = `${this.#idStyle}${stem}-${this.#counter}`;
    this.#counter += 1;
    return id;
  }

  key(id: ProviderId): ItemKey {
    return entityKey(this.#connectionId, id);
  }

  // --- values ---------------------------------------------------------------------------------

  #stem(kind: KindName): string {
    return kind.toLowerCase().replace(/[^a-z0-9_]/g, "_");
  }

  #name(kind: KindName): string {
    return `${this.#stem(kind)}-${this.#tape.below(100)}`;
  }

  #scalar(type: FieldValueType, extra: readonly FieldValue[]): FieldValue {
    const pool: FieldValue[] = [...scalarPool(type), ...extra];
    return this.#tape.pick(pool);
  }

  fieldValue(decl: FieldDecl): FieldValue {
    const tape = this.#tape;
    const scalar = (): FieldScalar => {
      switch (decl.valueType) {
        case "string":
        case "string-list":
          return `${decl.name}-${tape.below(16)}`;
        case "number":
        case "number-list":
          return tape.pick([0, 1, 2, 10, 100]);
        case "boolean":
        case "boolean-list":
          return tape.chance(1, 2);
      }
    };
    if (!isList(decl.valueType)) {
      return scalar();
    }
    const first = scalar();
    const second = scalar();
    return tape.below(3) === 0 ? [] : tape.chance(1, 2) ? [first, second] : [first];
  }

  #fields(decls: readonly FieldDecl[]): FieldValues {
    const fields: FieldValues = {};
    for (const decl of decls) {
      fields[decl.name] = this.fieldValue(decl);
    }
    return fields;
  }

  /** The fields that a Topology_Definition entry gives: the required ones and some others. */
  #entryFields(decls: readonly FieldDecl[], entry: readonly TopologyEntryField[]): FieldValues {
    const fields: FieldValues = {};
    for (const field of entry) {
      const decl = decls.find(({ name }) => name === field.name);
      if (decl !== undefined && (field.required === true || !this.#tape.chance(1, 3))) {
        fields[field.name] = this.fieldValue(decl);
      }
    }
    return fields;
  }

  /**
   * The Health_Signals that the kind declares, with values that its default Health_Rules read: the
   * values of its simulation faults and ordinary values. A Host or VM always reports `status`
   * (Req 2.9); another item leaves a Health_Signal out now and then.
   */
  #signals(kind: KindName, decls: readonly HealthSignalDecl[], always: boolean): RawHealthSignal[] {
    const signals: RawHealthSignal[] = [];
    for (const decl of decls) {
      if (!always && this.#tape.chance(1, 6)) {
        continue;
      }
      const extra = this.#model.signalPools.get(poolKey(kind, decl.name)) ?? [];
      const value =
        decl.name === STATUS_SIGNAL && decl.valueType === "string"
          ? this.#tape.pick([...HEALTH_STATUSES, ...extra])
          : isList(decl.valueType)
            ? [this.#scalar(decl.valueType, []) as FieldScalar]
            : this.#scalar(decl.valueType, extra);
      signals.push({ name: decl.name, value });
    }
    return signals;
  }

  #vmFields(): VmFields {
    const tape = this.#tape;
    return {
      powerState: tape.pick(POWER_STATES),
      vcpuCount: tape.pick([1, 2, 4, 8, 16]),
      memoryBytes: tape.pick([1, 2, 4, 8, 16]) * GIB,
      ipAddresses: Array.from(
        { length: tape.below(3) },
        (_, index) => `10.${tape.below(256)}.${tape.below(256)}.${index + 1}`,
      ),
      lastPowerChange: this.#receivedAt - tape.below(86_400) * 1_000,
      ...(this.#model.features.has(COMPUTE_FEATURES.suspend)
        ? { canSuspend: tape.chance(1, 2) }
        : {}),
    };
  }

  #hostFields(): HostFields {
    const tape = this.#tape;
    return {
      ...(this.#model.features.has(COMPUTE_FEATURES.hostMaintenance)
        ? { maintenanceMode: tape.chance(1, 4) }
        : {}),
      ...(tape.chance(2, 3)
        ? { cpuUtilization: tape.below(101), memoryUtilization: tape.below(101) }
        : {}),
    };
  }

  // --- Regions and Availability_Zones ---------------------------------------------------------

  planRegions(regionCount: number, zoneCounts: readonly number[]): void {
    const offset = this.#tape.below(REGION_NAMES.length);
    for (let index = 0; index < regionCount; index += 1) {
      const name =
        index < REGION_NAMES.length
          ? (REGION_NAMES[(offset + index) % REGION_NAMES.length] as string)
          : `region-${index}`;
      const zones = Array.from(
        { length: zoneCounts[index] ?? 0 },
        (_, zone): ZonePlan => ({
          name: `${name}${ZONE_LETTERS.charAt(zone) || `-z${zone}`}`,
          // Design choice 15: some entities lie in a Region or Availability_Zone that the lists
          // leave out.
          listed: !this.#tape.chance(1, 4),
        }),
      );
      this.regions.push({ name, listed: !this.#tape.chance(1, 4), zones });
    }
  }

  /** An existing Region now and then, else a new Region that the report does not list. */
  #anyRegion(): RegionPlan {
    if (this.regions.length > 0 && !this.#tape.chance(1, 8)) {
      return this.#tape.pick(this.regions);
    }
    return this.#newRegion();
  }

  #newRegion(): RegionPlan {
    const region: RegionPlan = { name: `extra-region-${this.#counter}`, listed: false, zones: [] };
    this.#counter += 1;
    this.regions.push(region);
    return region;
  }

  /** A Region other than `name`: an existing one, else a new one. */
  #otherRegion(name: string): RegionPlan {
    const others = this.regions.filter((region) => region.name !== name);
    return others.length > 0 ? this.#tape.pick(others) : this.#newRegion();
  }

  /** An Availability_Zone of the Region; a new one that the report does not list where it has none. */
  #zoneOf(region: RegionPlan): string {
    if (region.zones.length > 0) {
      return this.#tape.pick(region.zones).name;
    }
    const zone: ZonePlan = { name: `${region.name}-x${this.#counter}`, listed: false };
    this.#counter += 1;
    region.zones.push(zone);
    return zone.name;
  }

  /** The Availability_Zone of an Extension entity with Equipment: one of the Region's, or "none". */
  #equipmentZone(region: RegionPlan): string {
    return region.zones.length > 0 && !this.#tape.chance(1, 4)
      ? this.#tape.pick(region.zones).name
      : NO_ZONE;
  }

  // --- valid items ----------------------------------------------------------------------------

  #register(ref: ItemRef): ItemRef {
    this.items.push(ref);
    return ref;
  }

  /** A reported Host, VM, or Extension entity in the Region, in the zone where one is given. */
  addEntity(kind: EntityKindModel, region: RegionPlan, zone?: string): ItemRef {
    const providerId = this.freshId(this.#stem(kind.name));
    const name = this.#name(kind.name);
    let entity: RawEntity;
    if (kind.role === "host") {
      const host: RawHost = {
        providerId,
        kind: COMPUTE_KINDS.host,
        name,
        region: region.name,
        availabilityZone: zone ?? this.#zoneOf(region),
        healthSignals: this.#signals(kind.name, kind.decl.healthSignals, true),
        fields: this.#hostFields(),
      };
      entity = host;
    } else if (kind.role === "vm") {
      const vm: RawVm = {
        providerId,
        kind: COMPUTE_KINDS.vm,
        name,
        region: region.name,
        availabilityZone: zone ?? this.#zoneOf(region),
        healthSignals: this.#signals(kind.name, kind.decl.healthSignals, true),
        fields: this.#vmFields(),
      };
      entity = vm;
    } else {
      entity = {
        providerId,
        kind: kind.name,
        name,
        region: region.name,
        ...(kind.equipmentKind !== undefined
          ? { availabilityZone: zone ?? this.#equipmentZone(region) }
          : {}),
        healthSignals: this.#signals(kind.name, kind.decl.healthSignals, false),
        fields: this.#fields(kind.decl.fields),
      };
    }
    this.entities.push(entity);
    return this.#register({
      providerId,
      category: "entity",
      kind: kind.name,
      endKind: kind.equipmentKind,
      region: region.name,
      zone: entity.availabilityZone,
      source: "reported",
      fallback: false,
      relatable: entity,
      raw: entity,
    });
  }

  addFallbackResource(kind: EntityKindModel, region: RegionPlan): ItemRef {
    const providerType = this.#tape.pick(PROVIDER_TYPES);
    const fields = this.#fields(kind.decl.fields);
    if (kind.decl.fields.some(({ name }) => name === "resourceType")) {
      fields.resourceType = providerType;
    }
    const resource: RawFallbackResource = {
      providerId: this.freshId("resource"),
      providerType,
      name: this.#name(kind.name),
      region: region.name,
      ...(kind.equipmentKind !== undefined
        ? { availabilityZone: this.#equipmentZone(region) }
        : {}),
      healthSignals: this.#signals(kind.name, kind.decl.healthSignals, false),
      fields,
    };
    this.fallbackResources.push(resource);
    return this.#register({
      providerId: resource.providerId,
      category: "entity",
      kind: kind.name,
      endKind: kind.equipmentKind,
      region: region.name,
      zone: resource.availabilityZone,
      source: "reported",
      fallback: true,
      relatable: undefined,
      raw: resource,
    });
  }

  addComponent(kind: ResolvedComponentKind, owner: ItemRef): ItemRef {
    const component: RawComponent = {
      providerId: this.freshId(this.#stem(kind.name)),
      kind: kind.name,
      name: this.#name(kind.name),
      entityProviderId: owner.providerId,
      healthSignals: this.#signals(kind.name, kind.decl.healthSignals, false),
      fields: this.#fields(kind.decl.fields),
    };
    this.components.push(component);
    return this.#register({
      providerId: component.providerId,
      category: "component",
      kind: kind.name,
      endKind: kind.name,
      region: owner.region,
      zone: undefined,
      source: "reported",
      fallback: false,
      relatable: component,
      raw: component,
    });
  }

  addLink(kind: ResolvedLinkKind, first: ItemRef, second: ItemRef): ItemRef {
    const link: RawLink = {
      providerId: this.freshId(this.#stem(kind.name)),
      kind: kind.name,
      endpoints: [first.providerId, second.providerId],
      healthSignals: this.#signals(kind.name, kind.decl.healthSignals, false),
      fields: this.#fields(kind.decl.fields),
    };
    this.links.push(link);
    return this.#register({
      providerId: link.providerId,
      category: "link",
      kind: kind.name,
      endKind: kind.name,
      region: first.region,
      zone: undefined,
      source: "reported",
      fallback: false,
      relatable: link,
      raw: link,
    });
  }

  #addGroups(ref: ItemRef, groups: readonly ProviderId[]): void {
    const target = ref.relatable;
    if (target === undefined) {
      throw new Error(`${ref.providerId} carries no memberships`);
    }
    target.groupEntities = [...(target.groupEntities ?? []), ...groups];
  }

  #addPairs(ref: ItemRef, kind: KindName, others: readonly ProviderId[]): void {
    const target = ref.relatable;
    if (target === undefined || ref.category === "link") {
      throw new Error(`${ref.providerId} holds no pair relationships`);
    }
    const pairs = target.pairAssociations ?? {};
    pairs[kind] = [...(pairs[kind] ?? []), ...others];
    target.pairAssociations = pairs;
  }

  /** The reported Hosts and VMs of each Availability_Zone of each Region, as `mode` allows. */
  generateCompute(mode: ComputeMode): void {
    const { host, vm } = this.#model;
    const size = this.#size;
    const allowsHosts = mode === "hosts-and-vms" || mode === "no-vms";
    const allowsVms = mode === "hosts-and-vms" || mode === "no-hosts";
    for (const region of this.regions) {
      for (const zone of region.zones) {
        if (host !== undefined && allowsHosts) {
          const count = this.#tape.between(0, size.maxHostsPerZone);
          for (let index = 0; index < count; index += 1) {
            this.addEntity(host, region, zone.name);
          }
        }
        if (vm !== undefined && allowsVms) {
          const count = this.#tape.between(0, size.maxVmsPerZone);
          for (let index = 0; index < count; index += 1) {
            this.addEntity(vm, region, zone.name);
          }
        }
      }
    }
  }

  /** The reported Extension entities and fallback-kind resources of each Region. */
  generateExtensionEntities(): void {
    const max = this.#size.maxEntitiesPerKind;
    for (const region of [...this.regions]) {
      for (const kind of this.#model.extensionEntityKinds) {
        const count = this.#tape.between(0, max);
        for (let index = 0; index < count; index += 1) {
          this.addEntity(kind, region);
        }
      }
      const fallback = this.#model.fallback;
      if (fallback !== undefined) {
        const count = this.#tape.between(0, max);
        for (let index = 0; index < count; index += 1) {
          this.addFallbackResource(fallback, region);
        }
      }
    }
  }

  /** The reported Components of each reported entity whose Equipment_Kind their kind lists. */
  generateComponents(): void {
    const owners = this.items.filter(
      (ref) => ref.category === "entity" && ref.source === "reported",
    );
    for (const kind of this.#model.componentKinds) {
      for (const owner of owners) {
        if (!lists(kind.decl.equipmentKinds, owner.endKind)) {
          continue;
        }
        const count = this.#tape.between(0, this.#size.maxComponentsPerOwner);
        for (let index = 0; index < count; index += 1) {
          this.addComponent(kind, owner);
        }
      }
    }
  }

  /** The reported Links of each Region, each between two reported Components of that Region. */
  generateLinks(): void {
    for (const kind of this.#model.linkKinds) {
      for (const region of this.regions) {
        const ends = this.items.filter(
          (ref) =>
            ref.category === "component" &&
            ref.source === "reported" &&
            ref.region === region.name &&
            kind.decl.componentKinds.includes(ref.kind),
        );
        if (ends.length < 2) {
          continue;
        }
        const count = this.#tape.between(0, this.#size.maxLinksPerKind);
        for (let index = 0; index < count; index += 1) {
          const [first, second] = this.#tape.sample(ends, 2);
          if (first !== undefined && second !== undefined) {
            this.addLink(kind, first, second);
          }
        }
      }
    }
  }

  /** The membership Association_Kinds through which `ref` may be a member of `group`. */
  #membershipKindsFor(ref: ItemRef, groupKind: KindName): MembershipKindModel[] {
    return this.#model.membershipKinds.filter(
      ({ decl }) =>
        decl.membershipGroupEntityKind === groupKind && lists(decl.memberKinds, ref.endKind),
    );
  }

  /** Memberships of reported items in group entities of the Cloud_Connection (Req 9.21). */
  generateMemberships(): void {
    if (this.#model.membershipKinds.length === 0) {
      return;
    }
    const groups = this.items.filter(
      (ref) => ref.category === "entity" && this.#model.groupKinds.has(ref.kind),
    );
    for (const member of [...this.items]) {
      if (member.relatable === undefined || member.endKind === undefined) {
        continue;
      }
      const candidates = groups.filter(
        (group) =>
          group.providerId !== member.providerId &&
          this.#membershipKindsFor(member, group.kind).length > 0,
      );
      const chosen = this.#tape.sample(
        candidates,
        this.#tape.between(0, this.#size.maxGroupsPerMember),
      );
      if (chosen.length === 0) {
        continue;
      }
      this.#addGroups(
        member,
        chosen.map(({ providerId }) => providerId),
      );
      const kinds = this.#reportedMembershipKinds.get(member.providerId) ?? new Set<KindName>();
      for (const group of chosen) {
        for (const { name } of this.#membershipKindsFor(member, group.kind)) {
          kinds.add(name);
        }
      }
      this.#reportedMembershipKinds.set(member.providerId, kinds);
    }
  }

  /**
   * Pair relationships on reported holders (Req 9.32). A VM's Hosting_Association names a Host of
   * its Availability_Zone, where one exists; the other ends of every other pair Association_Kind
   * may lie in any Data_Hall of the Cloud_Connection.
   */
  generatePairs(): void {
    for (const pair of this.#model.pairKinds) {
      const holders = this.items.filter(
        (ref) =>
          ref.relatable !== undefined &&
          ref.category !== "link" &&
          lists(pair.decl.holderKinds, ref.endKind),
      );
      for (const holder of holders) {
        const candidates = this.items.filter(
          (ref) =>
            ref.providerId !== holder.providerId &&
            lists(pair.decl.otherEndKinds, ref.endKind) &&
            (pair.name !== COMPUTE_KINDS.hostingAssociation ||
              (ref.region === holder.region && ref.zone === holder.zone)),
        );
        const count =
          pair.decl.atMostOneOtherEnd === true
            ? this.#tape.chance(3, 4)
              ? 1
              : 0
            : this.#tape.between(0, this.#size.maxOtherEnds);
        const chosen = this.#tape.sample(candidates, count);
        if (chosen.length > 0) {
          this.#addPairs(
            holder,
            pair.name,
            chosen.map(({ providerId }) => providerId),
          );
        }
      }
    }
  }

  // --- Topology_Definition items --------------------------------------------------------------

  #topologyRef(
    category: ItemRef["category"],
    kind: KindName,
    endKind: KindName | undefined,
    region: string,
    zone: string | undefined,
    raw: RawEntity | RawComponent | RawLink,
  ): ItemRef {
    return this.#register({
      providerId: raw.providerId,
      category,
      kind,
      endKind,
      region,
      zone,
      source: "topology",
      fallback: false,
      relatable: undefined,
      raw,
    });
  }

  /** New Topology_Definition entities, Components, and Links of the kinds that entries name. */
  generateTopologyItems(): void {
    const max = this.#size.maxTopologyItems;
    const kinds = this.#model.topologyKinds;
    for (const kind of kinds) {
      if (kind.category !== "entity") {
        continue;
      }
      const count = this.#tape.between(0, max);
      for (let index = 0; index < count; index += 1) {
        const region = this.#anyRegion();
        const zone =
          kind.entity.role === "host" || kind.entity.role === "vm"
            ? this.#zoneOf(region)
            : kind.entity.equipmentKind !== undefined
              ? this.#equipmentZone(region)
              : undefined;
        const entity: RawEntity = {
          providerId: this.freshId(this.#stem(kind.entity.name)),
          kind: kind.entity.name,
          name: this.#name(kind.entity.name),
          region: region.name,
          ...(zone !== undefined ? { availabilityZone: zone } : {}),
          healthSignals: [],
          fields: this.#entryFields(kind.entity.decl.fields, kind.fields),
        };
        this.topology.push({ category: "entity", ...entity });
        this.#topologyRef(
          "entity",
          entity.kind,
          kind.entity.equipmentKind,
          region.name,
          zone,
          entity,
        );
      }
    }
    for (const kind of kinds) {
      if (kind.category !== "component") {
        continue;
      }
      const owners = this.items.filter(
        (ref) =>
          ref.category === "entity" && lists(kind.component.decl.equipmentKinds, ref.endKind),
      );
      const count = owners.length > 0 ? this.#tape.between(0, max) : 0;
      for (let index = 0; index < count; index += 1) {
        const owner = this.#tape.pick(owners);
        const component: RawComponent = {
          providerId: this.freshId(this.#stem(kind.component.name)),
          kind: kind.component.name,
          name: this.#name(kind.component.name),
          entityProviderId: owner.providerId,
          healthSignals: [],
          fields: this.#entryFields(kind.component.decl.fields, kind.fields),
        };
        this.topology.push({ category: "component", ...component });
        this.#topologyRef(
          "component",
          component.kind,
          component.kind,
          owner.region,
          undefined,
          component,
        );
      }
    }
    for (const kind of kinds) {
      if (kind.category !== "link") {
        continue;
      }
      for (const region of this.regions) {
        const ends = this.items.filter(
          (ref) =>
            ref.category === "component" &&
            ref.region === region.name &&
            kind.link.decl.componentKinds.includes(ref.kind),
        );
        const count = ends.length >= 2 ? this.#tape.between(0, max) : 0;
        for (let index = 0; index < count; index += 1) {
          const [first, second] = this.#tape.sample(ends, 2);
          if (first === undefined || second === undefined) {
            continue;
          }
          const link: RawLink = {
            providerId: this.freshId(this.#stem(kind.link.name)),
            kind: kind.link.name,
            endpoints: [first.providerId, second.providerId],
            healthSignals: [],
            fields: this.#entryFields(kind.link.decl.fields, kind.fields),
          };
          this.topology.push({ category: "link", ...link });
          this.#topologyRef("link", link.kind, link.kind, region.name, undefined, link);
        }
      }
    }
  }

  /**
   * Topology_Definition memberships: kept ones for members without reported memberships of the
   * Association_Kind, and superseded ones for members with them (administration Req 5.13).
   */
  generateTopologyMemberships(): void {
    const max = this.#size.maxTopologyItems;
    for (const kind of this.#model.topologyKinds) {
      if (kind.category !== "membership") {
        continue;
      }
      const { name, decl } = kind.membership;
      const groups = this.items.filter(
        (ref) => ref.category === "entity" && ref.kind === decl.membershipGroupEntityKind,
      );
      if (groups.length === 0) {
        continue;
      }
      const members = this.items.filter((ref) => lists(decl.memberKinds, ref.endKind));
      const holdsReported = (ref: ItemRef): boolean =>
        this.#reportedMembershipKinds.get(ref.providerId)?.has(name) === true;
      const used = new Set<string>();
      const add = (member: ItemRef, superseded: boolean): void => {
        const group = this.#tape.pick(groups);
        const id = JSON.stringify([member.providerId, group.providerId]);
        if (group.providerId === member.providerId || used.has(id)) {
          return;
        }
        used.add(id);
        const item: TopologyItem = {
          category: "membership",
          associationKind: name,
          memberProviderId: member.providerId,
          groupEntityProviderId: group.providerId,
        };
        this.topology.push(item);
        if (superseded) {
          this.superseded.push(item);
        }
      };
      for (const member of this.#tape.sample(
        members.filter((ref) => !holdsReported(ref)),
        this.#tape.between(0, max),
      )) {
        add(member, false);
      }
      for (const member of this.#tape.sample(
        members.filter(holdsReported),
        this.#tape.between(0, max),
      )) {
        add(member, true);
      }
    }
  }

  /** Topology_Definition copies of reported items, which the reported items supersede. */
  generateSupersededItems(): void {
    for (const kind of this.#model.topologyKinds) {
      if (kind.category === "membership") {
        continue;
      }
      const name =
        kind.category === "entity"
          ? kind.entity.name
          : kind.category === "component"
            ? kind.component.name
            : kind.link.name;
      const reported = this.items.filter(
        (ref) => ref.source === "reported" && !ref.fallback && ref.kind === name,
      );
      for (const ref of this.#tape.sample(
        reported,
        this.#tape.between(0, this.#size.maxTopologyItems),
      )) {
        const item = this.#topologyCopy(ref);
        this.topology.push(item);
        this.superseded.push(item);
      }
    }
  }

  /**
   * A Topology_Definition item with the provider identifier, kind, and placement of a reported item
   * that is no fallback-kind resource, with another name and without relationships.
   */
  #topologyCopy(ref: ItemRef): TopologyItem {
    switch (ref.category) {
      case "entity": {
        const entity = ref.raw as RawEntity;
        return {
          category: "entity",
          providerId: entity.providerId,
          kind: entity.kind,
          name: `${entity.name} (topology)`,
          region: entity.region,
          ...(entity.availabilityZone !== undefined
            ? { availabilityZone: entity.availabilityZone }
            : {}),
          healthSignals: [],
          fields: structuredClone(entity.fields),
        };
      }
      case "component": {
        const component = ref.raw as RawComponent;
        return {
          category: "component",
          providerId: component.providerId,
          kind: component.kind,
          name: `${component.name} (topology)`,
          entityProviderId: component.entityProviderId,
          healthSignals: [],
          fields: structuredClone(component.fields),
        };
      }
      case "link": {
        const link = ref.raw as RawLink;
        return {
          category: "link",
          providerId: link.providerId,
          kind: link.kind,
          endpoints: [...link.endpoints],
          healthSignals: [],
          fields: structuredClone(link.fields),
        };
      }
    }
  }

  // --- faults ---------------------------------------------------------------------------------

  /** An existing valid item that `predicate` accepts, else a new one of the options, else none. */
  #existingOr(
    predicate: (ref: ItemRef) => boolean,
    options: readonly KindOption[],
  ): ItemRef | undefined {
    const existing = this.items.filter(predicate);
    if (existing.length > 0 && (options.length === 0 || !this.#tape.chance(1, 3))) {
      return this.#tape.pick(existing);
    }
    return options.length > 0 ? this.#create(this.#tape.pick(options)) : undefined;
  }

  /** A new valid item of the option, in the Region where one is given. */
  #create(option: KindOption, region?: RegionPlan): ItemRef {
    switch (option.category) {
      case "entity":
        return this.addEntity(option.entity, region ?? this.#anyRegion());
      case "component":
        return this.#createComponent([option.component], region);
      case "link": {
        const plan = region ?? this.#anyRegion();
        const ends = this.#model.creatableComponentKinds.filter(({ name }) =>
          option.link.decl.componentKinds.includes(name),
        );
        const first = this.#createComponent(ends, plan);
        const second = this.#createComponent(ends, plan);
        return this.addLink(option.link, first, second);
      }
    }
  }

  /** A new valid Component of one of the kinds, on an existing or a new entity in the Region. */
  #createComponent(kinds: readonly ResolvedComponentKind[], region?: RegionPlan): ItemRef {
    const kind = this.#tape.pick(
      kinds.filter(({ name }) => (this.#model.ownerKinds.get(name) ?? []).length > 0),
    );
    const owners = this.items.filter(
      (ref) =>
        ref.category === "entity" &&
        ref.source === "reported" &&
        lists(kind.decl.equipmentKinds, ref.endKind) &&
        (region === undefined || ref.region === region.name),
    );
    const owner =
      owners.length > 0 && !this.#tape.chance(1, 3)
        ? this.#tape.pick(owners)
        : this.addEntity(
            this.#tape.pick(this.#model.ownerKinds.get(kind.name) ?? []),
            region ?? this.#anyRegion(),
          );
    return this.addComponent(kind, owner);
  }

  /** An existing or a new valid Component whose kind `accepts` allows. */
  #anyComponent(accepts: (kind: KindName) => boolean): ItemRef {
    const kinds = this.#model.creatableComponentKinds.filter(({ name }) => accepts(name));
    const existing = this.items.filter((ref) => ref.category === "component" && accepts(ref.kind));
    if (existing.length > 0 && (kinds.length === 0 || !this.#tape.chance(1, 3))) {
      return this.#tape.pick(existing);
    }
    return this.#createComponent(kinds);
  }

  /** A reported item that can carry memberships, existing or new. */
  #anyMember(): ItemRef {
    const member = this.#existingOr((ref) => ref.relatable !== undefined, this.#model.options);
    if (member === undefined) {
      throw new Error("no member can be made");
    }
    return member;
  }

  #fault(
    label: InventoryFaultLabel,
    providerIds: readonly ProviderId[],
    expectedProblems: readonly ExpectedProblem[],
    undeclaredKind?: KindName,
  ): InjectedInventoryFault {
    const fault: InjectedInventoryFault = {
      label,
      providerIds,
      expectedProblems,
      ...(undeclaredKind !== undefined ? { undeclaredKind } : {}),
    };
    this.faults.push(fault);
    return fault;
  }

  /** Adds the invalid item or relationship of one fault label. */
  inject(label: InventoryFaultLabel): void {
    switch (label) {
      case "component-without-entity":
        this.#componentWithoutEntity();
        break;
      case "component-equipment-kind-not-listed":
        this.#componentOnWrongEntity();
        break;
      case "link-component-absent":
      case "link-component-kind-not-listed":
      case "link-self-connection":
      case "link-across-data-halls":
        this.#invalidLink(label);
        break;
      case "membership-member-kind-not-allowed":
        this.#memberOfWrongKind();
        break;
      case "membership-group-entity-absent":
        this.#membershipInAbsentGroup();
        break;
      case "membership-group-entity-kind-mismatch":
        this.#membershipInWrongKindGroup();
        break;
      case "undeclared-kind":
        this.#undeclaredKind();
        break;
      case "pair-other-end-absent":
      case "pair-holder-kind-not-allowed":
      case "pair-other-end-kind-not-allowed":
      case "pair-more-than-one-other-end":
        this.#invalidPair(label);
        break;
      case "duplicate-provider-id":
        this.#duplicate();
        break;
    }
  }

  #rawComponent(kind: ResolvedComponentKind, entityProviderId: ProviderId): RawComponent {
    return {
      providerId: this.freshId(this.#stem(kind.name)),
      kind: kind.name,
      name: this.#name(kind.name),
      entityProviderId,
      healthSignals: this.#signals(kind.name, kind.decl.healthSignals, false),
      fields: this.#fields(kind.decl.fields),
    };
  }

  #componentWithoutEntity(): void {
    const kind = this.#tape.pick(this.#model.componentKinds);
    const missing = this.freshId("missing");
    const component = this.#rawComponent(kind, missing);
    this.components.push(component);
    this.#fault(
      "component-without-entity",
      [component.providerId, missing],
      [
        {
          kind: "component-skipped",
          componentKey: componentKey(this.#connectionId, component.providerId),
          componentKind: kind.name,
          entityKeys: [entityKey(this.#connectionId, missing)],
          reason: "no-entity",
        },
      ],
    );
  }

  #componentOnWrongEntity(): void {
    const entityOptions = this.#model.options.filter((option) => option.category === "entity");
    const kind = this.#tape.pick(
      this.#model.componentKinds.filter((candidate) =>
        entityOptions.some(({ endKind }) => !lists(candidate.decl.equipmentKinds, endKind)),
      ),
    );
    const owner = this.#existingOr(
      (ref) => ref.category === "entity" && !lists(kind.decl.equipmentKinds, ref.endKind),
      entityOptions.filter(({ endKind }) => !lists(kind.decl.equipmentKinds, endKind)),
    );
    if (owner === undefined) {
      return;
    }
    const component = this.#rawComponent(kind, owner.providerId);
    this.components.push(component);
    this.#fault(
      "component-equipment-kind-not-listed",
      [component.providerId, owner.providerId],
      [
        {
          kind: "component-skipped",
          componentKey: componentKey(this.#connectionId, component.providerId),
          componentKind: kind.name,
          entityKeys: [entityKey(this.#connectionId, owner.providerId)],
          reason: "equipment-kind-not-listed",
        },
      ],
    );
  }

  #invalidLink(
    label:
      | "link-component-absent"
      | "link-component-kind-not-listed"
      | "link-self-connection"
      | "link-across-data-halls",
  ): void {
    const creatable = this.#model.creatableComponentKinds;
    const kinds =
      label === "link-component-kind-not-listed"
        ? this.#model.creatableLinkKinds.filter((link) =>
            creatable.some(({ name }) => !link.decl.componentKinds.includes(name)),
          )
        : this.#model.creatableLinkKinds;
    const kind = this.#tape.pick(kinds);
    const listed = (name: KindName): boolean => kind.decl.componentKinds.includes(name);
    let endpoints: [ProviderId, ProviderId];
    let reason:
      | "component-absent"
      | "component-kind-not-listed"
      | "self-connection"
      | "different-data-halls";
    switch (label) {
      case "link-component-absent": {
        const present = this.#anyComponent(listed).providerId;
        const missing = this.freshId("missing");
        endpoints = this.#tape.chance(1, 2) ? [missing, present] : [present, missing];
        reason = "component-absent";
        break;
      }
      case "link-component-kind-not-listed": {
        const good = this.#anyComponent(listed).providerId;
        const bad = this.#anyComponent((name) => !listed(name)).providerId;
        endpoints = this.#tape.chance(1, 2) ? [bad, good] : [good, bad];
        reason = "component-kind-not-listed";
        break;
      }
      case "link-self-connection": {
        const only = this.#anyComponent(listed).providerId;
        endpoints = [only, only];
        reason = "self-connection";
        break;
      }
      case "link-across-data-halls": {
        const first = this.#anyComponent(listed);
        const ends = creatable.filter(({ name }) => listed(name));
        const elsewhere = this.items.filter(
          (ref) => ref.category === "component" && listed(ref.kind) && ref.region !== first.region,
        );
        const second =
          elsewhere.length > 0 && !this.#tape.chance(1, 3)
            ? this.#tape.pick(elsewhere)
            : this.#createComponent(ends, this.#otherRegion(first.region));
        endpoints = [first.providerId, second.providerId];
        reason = "different-data-halls";
        break;
      }
    }
    const link: RawLink = {
      providerId: this.freshId(this.#stem(kind.name)),
      kind: kind.name,
      endpoints,
      healthSignals: this.#signals(kind.name, kind.decl.healthSignals, false),
      fields: this.#fields(kind.decl.fields),
    };
    this.links.push(link);
    this.#fault(
      label,
      [link.providerId, ...endpoints],
      [
        {
          kind: "link-skipped",
          linkKey: linkKey(this.#connectionId, link.providerId),
          linkKind: kind.name,
          endpoints: [
            componentKey(this.#connectionId, endpoints[0]),
            componentKey(this.#connectionId, endpoints[1]),
          ],
          reason,
        },
      ],
    );
  }

  #membershipFault(
    label: InventoryFaultLabel,
    member: ItemRef,
    group: ProviderId,
    reason: "member-kind-not-allowed" | "group-entity-absent" | "group-entity-kind-mismatch",
  ): void {
    this.#addGroups(member, [group]);
    this.#fault(
      label,
      [member.providerId, group],
      [
        {
          kind: "membership-skipped",
          memberKey: this.key(member.providerId),
          groupEntityKey: entityKey(this.#connectionId, group),
          reason,
        },
      ],
    );
  }

  #memberOfWrongKind(): void {
    const model = this.#model;
    const candidates = model.membershipKinds.filter((membership) => {
      const allowed = memberKindsOf(model, membership.decl.membershipGroupEntityKind);
      return (
        groupKindModel(model, membership) !== undefined &&
        model.options.some(({ endKind }) => endKind === undefined || !allowed.has(endKind))
      );
    });
    const membership = this.#tape.pick(candidates);
    const groupKind = membership.decl.membershipGroupEntityKind;
    const allowed = memberKindsOf(model, groupKind);
    const groupModel = groupKindModel(model, membership);
    const groupOptions: KindOption[] =
      groupModel !== undefined
        ? [{ category: "entity", endKind: groupModel.equipmentKind, entity: groupModel }]
        : [];
    const group = this.#existingOr(
      (ref) => ref.category === "entity" && ref.kind === groupKind,
      groupOptions,
    );
    if (group === undefined) {
      return;
    }
    // A new member, so that it carries no other membership.
    const member = this.#create(
      this.#tape.pick(
        model.options.filter(({ endKind }) => endKind === undefined || !allowed.has(endKind)),
      ),
    );
    this.#membershipFault(
      "membership-member-kind-not-allowed",
      member,
      group.providerId,
      "member-kind-not-allowed",
    );
  }

  #membershipInAbsentGroup(): void {
    const member = this.#anyMember();
    this.#membershipFault(
      "membership-group-entity-absent",
      member,
      this.freshId("missing"),
      "group-entity-absent",
    );
  }

  #membershipInWrongKindGroup(): void {
    const model = this.#model;
    const member = this.#anyMember();
    const named = new Set(member.relatable?.groupEntities ?? []);
    const group = this.#existingOr(
      (ref) =>
        ref.category === "entity" &&
        !model.groupKinds.has(ref.kind) &&
        ref.providerId !== member.providerId &&
        !named.has(ref.providerId),
      model.options.filter(
        (option) => option.category === "entity" && !model.groupKinds.has(option.entity.name),
      ),
    );
    if (group === undefined) {
      // Only the fallback kind is of no group entity kind, and no fallback-kind resource exists.
      const fallback = model.fallback;
      if (fallback === undefined) {
        return;
      }
      const resource = this.addFallbackResource(fallback, this.#anyRegion());
      this.#membershipFault(
        "membership-group-entity-kind-mismatch",
        member,
        resource.providerId,
        "group-entity-kind-mismatch",
      );
      return;
    }
    this.#membershipFault(
      "membership-group-entity-kind-mismatch",
      member,
      group.providerId,
      "group-entity-kind-mismatch",
    );
  }

  #undeclaredKind(): void {
    const category = this.#tape.pick(["entity", "component", "link", "pair"] as const);
    const kind = `Rw_Undeclared_${category}_${this.#counter}` as KindName;
    this.#counter += 1;
    const entities = this.items.filter((ref) => ref.category === "entity");
    const components = this.items.filter((ref) => ref.category === "component");
    const holders = this.items.filter(
      (ref) => ref.relatable !== undefined && ref.category !== "link",
    );
    if (category === "component" && entities.length > 0) {
      const owner = this.#tape.pick(entities);
      const component: RawComponent = {
        providerId: this.freshId("undeclared"),
        kind,
        name: this.#name(kind),
        entityProviderId: owner.providerId,
        healthSignals: [],
        fields: {},
      };
      this.components.push(component);
      this.#fault("undeclared-kind", [component.providerId, owner.providerId], [], kind);
      return;
    }
    if (category === "link" && components.length > 0) {
      const [first, second] = this.#tape.sample(components, 2);
      const endpoints: [ProviderId, ProviderId] = [
        first?.providerId ?? this.freshId("missing"),
        second?.providerId ?? this.freshId("missing"),
      ];
      const link: RawLink = {
        providerId: this.freshId("undeclared"),
        kind,
        endpoints,
        healthSignals: [],
        fields: {},
      };
      this.links.push(link);
      this.#fault("undeclared-kind", [link.providerId, ...endpoints], [], kind);
      return;
    }
    if (category === "pair" && holders.length > 0) {
      const holder = this.#tape.pick(holders);
      const other = this.#tape.pick(this.items).providerId;
      this.#addPairs(holder, kind, [other]);
      this.#fault("undeclared-kind", [holder.providerId, other], [], kind);
      return;
    }
    const region = this.#anyRegion();
    const entity: RawEntity = {
      providerId: this.freshId("undeclared"),
      kind,
      name: this.#name(kind),
      region: region.name,
      availabilityZone: this.#equipmentZone(region),
      healthSignals: [],
      fields: {},
    };
    this.entities.push(entity);
    this.#fault("undeclared-kind", [entity.providerId], [], kind);
  }

  #pairRecord(
    pair: PairKindModel,
    holder: ProviderId,
    other: ProviderId,
    reason:
      | "other-end-absent"
      | "holder-kind-not-allowed"
      | "other-end-kind-not-allowed"
      | "more-than-one-other-end",
  ): ExpectedProblem {
    return {
      kind: "pair-association-skipped",
      associationKind: pair.name,
      keys: [this.key(holder), this.key(other)],
      reason,
    };
  }

  #invalidPair(label: PairFaultLabel): void {
    const model = this.#model;
    const pair = this.#tape.pick(
      model.pairKinds.filter((candidate) => pairFaultApplies(model, label, candidate)),
    );
    // A new holder, so that it holds no other relationship of the Association_Kind.
    const holder = this.#create(
      this.#tape.pick(
        label === "pair-holder-kind-not-allowed"
          ? wrongHolderOptions(model, pair)
          : holderOptions(model, pair),
      ),
    );
    const allowedOther = (ref: ItemRef): boolean =>
      ref.providerId !== holder.providerId && lists(pair.decl.otherEndKinds, ref.endKind);
    let others: ProviderId[];
    let reason:
      | "other-end-absent"
      | "holder-kind-not-allowed"
      | "other-end-kind-not-allowed"
      | "more-than-one-other-end";
    switch (label) {
      case "pair-other-end-absent":
        others = [this.freshId("missing")];
        reason = "other-end-absent";
        break;
      case "pair-holder-kind-not-allowed": {
        const other = this.#existingOr(allowedOther, otherEndOptions(model, pair));
        others = [other?.providerId ?? this.freshId("missing")];
        reason = "holder-kind-not-allowed";
        break;
      }
      case "pair-other-end-kind-not-allowed": {
        const other = this.#existingOr(
          (ref) =>
            ref.providerId !== holder.providerId && !lists(pair.decl.otherEndKinds, ref.endKind),
          wrongOtherEndOptions(model, pair),
        );
        if (other === undefined) {
          return;
        }
        others = [other.providerId];
        reason = "other-end-kind-not-allowed";
        break;
      }
      case "pair-more-than-one-other-end": {
        others = this.#tape
          .sample(this.items.filter(allowedOther), 2)
          .map(({ providerId }) => providerId);
        while (others.length < 2) {
          others.push(this.freshId("missing"));
        }
        reason = "more-than-one-other-end";
        break;
      }
    }
    this.#addPairs(holder, pair.name, others);
    this.#fault(
      label,
      [holder.providerId, ...others],
      others.map((other) => this.#pairRecord(pair, holder.providerId, other, reason)),
    );
  }

  /**
   * An item that repeats the provider identifier of a reported item. Normalization keeps one item
   * per key and prefers an entity to a fallback-kind resource, a Component, and a Link, so the
   * repeat is either an exact copy, which leaves the same item whichever copy it keeps, or an item
   * of a later category, which it skips.
   */
  #duplicate(): void {
    const model = this.#model;
    let targets = this.items.filter(
      (ref) => ref.source === "reported" && !this.#repeated.has(ref.providerId),
    );
    if (targets.length === 0) {
      targets = [this.#create(this.#tape.pick(model.options))];
    }
    const target = this.#tape.pick(targets);
    this.#repeated.add(target.providerId);
    type Form = "copy" | "component" | "link" | "fallback";
    const forms: Form[] = ["copy"];
    if (target.category === "entity" && model.componentKinds.length > 0) {
      forms.push("component");
    }
    if (target.category !== "link" && model.linkKinds.length > 0) {
      forms.push("link");
    }
    if (target.category === "entity" && !target.fallback && model.fallback !== undefined) {
      forms.push("fallback");
    }
    const id = target.providerId;
    let itemKind: KindName;
    switch (this.#tape.pick(forms)) {
      case "copy": {
        itemKind = target.kind;
        const copy = structuredClone(target.raw);
        if (target.fallback) {
          this.fallbackResources.push(copy as RawFallbackResource);
        } else if (target.category === "entity") {
          this.entities.push(copy as RawEntity);
        } else if (target.category === "component") {
          this.components.push(copy as RawComponent);
        } else {
          this.links.push(copy as RawLink);
        }
        break;
      }
      case "component": {
        const kind = this.#tape.pick(model.componentKinds);
        itemKind = kind.name;
        this.components.push({ ...this.#rawComponent(kind, id), providerId: id });
        break;
      }
      case "link": {
        const kind = this.#tape.pick(model.linkKinds);
        itemKind = kind.name;
        const ends = this.items.filter((ref) => ref.category === "component");
        const [first, second] = this.#tape.sample(ends, 2);
        this.links.push({
          providerId: id,
          kind: kind.name,
          endpoints: [
            first?.providerId ?? this.freshId("missing"),
            second?.providerId ?? this.freshId("missing"),
          ],
          healthSignals: [],
          fields: {},
        });
        break;
      }
      case "fallback": {
        const fallback = model.fallback as EntityKindModel;
        itemKind = fallback.name;
        this.fallbackResources.push({
          providerId: id,
          providerType: this.#tape.pick(PROVIDER_TYPES),
          name: this.#name(fallback.name),
          region: target.region,
          healthSignals: [],
          fields: {},
        });
        break;
      }
    }
    this.#fault(
      "duplicate-provider-id",
      [id],
      [{ kind: "duplicate-provider-id-skipped", key: this.key(id), providerId: id, itemKind }],
    );
  }

  // --- the report -----------------------------------------------------------------------------

  #incompleteReads(): IncompleteRead[] {
    const count = this.#tape.between(0, this.#size.maxIncompleteReads);
    return Array.from({ length: count }, (_, index): IncompleteRead => {
      const kind = this.#tape.chance(1, 2)
        ? this.#model.itemKindNames[this.#tape.below(this.#model.itemKindNames.length)]
        : undefined;
      const region = this.#tape.chance(1, 2)
        ? this.regions[this.#tape.below(this.regions.length)]?.name
        : undefined;
      return {
        ...(kind !== undefined ? { kind } : {}),
        ...(region !== undefined ? { region } : {}),
        problem:
          `Record ${index}: the read of ${kind ?? "the resources"} in ` +
          `${region ?? "every Region"} may be incomplete, because the provider refused a list request.`,
      };
    });
  }

  build(
    blueprint: ConnectionBlueprint,
    settings: BuildSettings,
  ): Omit<RawConnectionCase, "connectionId" | "capabilitySet" | "receivedAt" | "computeMode"> {
    const tape = this.#tape;
    const order: ProviderOrder =
      blueprint.orderBasis === "timestamp"
        ? { basis: "timestamp", value: this.#receivedAt - tape.below(5_000) }
        : { basis: "sequence", value: tape.below(1_000_000) };
    const listedRegions = this.regions.filter(({ listed }) => listed);
    const raw: RawInventory = {
      order,
      regions: listedRegions.map(({ name }) => ({ name })),
      availabilityZones: listedRegions.flatMap((region) =>
        region.zones
          .filter(({ listed }) => listed)
          .map(({ name }) => ({ name, region: region.name })),
      ),
      entities: tape.shuffle([...this.entities]),
      components: tape.shuffle([...this.components]),
      links: tape.shuffle([...this.links]),
      fallbackResources: tape.shuffle([...this.fallbackResources]),
      incompleteReads: settings.incompleteReads ? this.#incompleteReads() : [],
    };
    return {
      raw,
      topology: tape.shuffle([...this.topology]),
      faults: this.faults,
      superseded: this.superseded,
    };
  }
}

function buildConnection(
  model: KindModel,
  settings: BuildSettings,
  blueprint: ConnectionBlueprint,
  index: number,
): RawConnectionCase {
  const connectionId = `c${index}${blueprint.idDecoration}` as ConnectionId;
  const builder = new ConnectionBuilder(
    model,
    settings.size,
    new Tape(blueprint.tape),
    connectionId,
    blueprint.receivedAt,
    blueprint.providerIdStyle,
  );
  builder.planRegions(blueprint.regionCount, blueprint.zoneCounts);
  builder.generateCompute(blueprint.computeMode);
  builder.generateExtensionEntities();
  if (settings.topology) {
    builder.generateTopologyItems();
  }
  builder.generateComponents();
  builder.generateLinks();
  builder.generateMemberships();
  builder.generatePairs();
  if (settings.topology) {
    builder.generateTopologyMemberships();
    builder.generateSupersededItems();
  }
  // Duplicates come last, so that an exact copy repeats the relationships that other faults add.
  const faults = blueprint.faults;
  for (const label of faults.filter((label) => label !== "duplicate-provider-id")) {
    builder.inject(label);
  }
  for (const label of faults.filter((label) => label === "duplicate-provider-id")) {
    builder.inject(label);
  }
  return {
    connectionId,
    capabilitySet: model.capabilitySet,
    receivedAt: blueprint.receivedAt,
    computeMode: blueprint.computeMode,
    ...builder.build(blueprint, settings),
  };
}

// ---------------------------------------------------------------------------------------------
// Arbitraries
// ---------------------------------------------------------------------------------------------

/** Epoch ms between 2023-11 and 2030-03. */
const RECEIVED_AT_RANGE = { min: 1_700_000_000_000, max: 1_900_000_000_000 };

function connectionBlueprintArb(
  model: KindModel,
  size: InventorySize,
  inject: boolean,
): fc.Arbitrary<ConnectionBlueprint> {
  const faults: fc.Arbitrary<readonly InventoryFaultLabel[]> =
    inject && model.faultLabels.length > 0
      ? fc.array(fc.constantFrom(...model.faultLabels), { maxLength: size.maxFaults, size: "max" })
      : fc.constant([]);
  const orderBasis: fc.Arbitrary<ProviderOrder["basis"]> = fc.constantFrom("timestamp", "sequence");
  return fc.record({
    regionCount: fc.oneof(
      { arbitrary: fc.integer({ min: 1, max: Math.max(1, size.maxRegions) }), weight: 6 },
      { arbitrary: fc.constant(0), weight: 1 },
    ),
    zoneCounts: fc.array(fc.integer({ min: 0, max: size.maxZonesPerRegion }), {
      minLength: size.maxRegions,
      maxLength: size.maxRegions,
    }),
    computeMode: fc.constantFrom(...COMPUTE_MODES),
    idDecoration: fc.constantFrom(...CONNECTION_ID_DECORATIONS),
    providerIdStyle: fc.constantFrom(...PROVIDER_ID_STYLES),
    receivedAt: fc.integer(RECEIVED_AT_RANGE),
    orderBasis,
    faults,
    tape: fc.array(fc.nat({ max: TAPE_MAX }), { maxLength: 256, size: "max" }),
  });
}

/**
 * Raw reports of one or more Cloud_Connections with the registry whose kinds they hold, valid
 * unless `inject` is set. The file header describes what they hold.
 */
export function arbRawInventory(options: RawInventoryOptions = {}): fc.Arbitrary<RawInventoryCase> {
  const registry = options.registry ?? FIXTURE_REGISTRY;
  const model = kindModelOf(registry);
  const settings: BuildSettings = {
    size: { ...DEFAULT_INVENTORY_SIZE, ...options.size },
    topology: options.topology ?? true,
    incompleteReads: options.incompleteReads ?? true,
  };
  return fc
    .array(connectionBlueprintArb(model, settings.size, options.inject ?? false), {
      minLength: options.minConnections ?? 1,
      maxLength: options.maxConnections ?? 2,
      size: "max",
    })
    .map(
      (blueprints): RawInventoryCase => ({
        registry,
        connections: blueprints.map((blueprint, index) =>
          buildConnection(model, settings, blueprint, index),
        ),
      }),
    );
}

/**
 * Valid normalized Inventories of one or more Cloud_Connections (3 at most by default), with pair
 * relationships, some across Data_Halls, and some Cloud_Connections without Hosts or VMs, together
 * with the registry whose declarations they follow.
 */
export function arbInventory(options: InventoryOptions = {}): fc.Arbitrary<InventoryCase> {
  return arbRawInventory({
    maxConnections: 3,
    ...options,
    inject: false,
  }).map(({ registry, connections }): InventoryCase => {
    const normalized = connections.map(
      (raw): NormalizedConnection => ({
        raw,
        inventory: normalizeConnection(registry, raw).inventory,
      }),
    );
    return {
      registry,
      connections: normalized,
      inventories: normalized.map(({ inventory }) => inventory),
    };
  });
}
