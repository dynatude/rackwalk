// The seeded world generator of the Simulated_Adapter (design.md, "Simulated_Adapter", design
// choices 14 to 16; Req 1.5, 1.6, 1.14, 1.26, 2.2 to 2.6, 2.9, 9.9, 9.12, 9.20, 9.29, 9.31, 9.34).
// Pure: no I/O, no `Math.random`, no clock. The caller passes the seed and the start time.
//
// `generateWorld` builds the `SimWorld` of one simulated Cloud_Connection, which the event schedule
// (task 10.2) advances and the `SimulatedAdapter` (task 10.4) reports:
// 1. The configured Regions and Availability_Zones, which every Cloud_Connection gets, also while
//    the Compute_Extension is disabled (Req 1.5).
// 2. While the Compute_Extension is enabled, the configured Hosts and VMs of each Availability_Zone
//    as `RawHost` and `RawVm` entities with every value of Req 2.2 to 2.6 and 2.9. Each VM runs on a
//    Host of its own Availability_Zone, where that zone has one; a VM of a zone without Hosts has no
//    Hosting_Association (design choice 15). Every count may be 0.
// 3. The items of each enabled Extension with a simulation definition, from its generator, with
//    the counts that the settings configure for it or the declared defaults (Req 1.26). Each
//    generator receives the reported Hosts and VMs as `compute` items, its own random source, and
//    the Cloud_Connection's Left_Out_Check (generic-resources Req 10.10).
// 4. The fallback-kind resources through the fallback-kind classifier, with the Cloud_Connection's
//    excluded resource types (Req 9.29, 9.31).
// 5. The `computeRelationships` that the generators report for Hosts and VMs, folded into those
//    Hosts and VMs (design choice 14).
//
// Random sub-streams (Req 1.6): the root source of the seed forks `compute`, which forks one source
// per Region and, in it, one per Availability_Zone, which forks `hosts`, `vms`, and `placement` (the
// choice of each VM's Host). Each Extension's generator gets the root's fork `extension:<name>`.
// Forks do not depend on the draws of other forks, so a change of one count, of the hide-Hosts
// setting, or of the enabled Extensions leaves the numbers of every other sub-stream unchanged.
// The tags of Hosts and VMs (hall-polish Req 25.5, 25.6) come from the root's fork `tags`, which
// forks per Region, per Availability_Zone, and `hosts` and `vms` as `compute` does, so the tags
// leave the draws of every other sub-stream, and so of every earlier seed-pinned world, as they were.
// The Activity_Values (hall-polish Req 26.8) draw from the root's fork `activity` in
// `schedule.ts`, so they too leave every other sub-stream as it was; `simulatedActivityItems` here
// names the items and fields that have them.
//
// Rules where the requirements leave a choice open:
// - Hosts are generated exactly where the Capability_Set includes `hosts` and the hide-Hosts
//   setting is off; VMs exactly where it includes `virtual-machines`; both only while the
//   Compute_Extension is enabled (Req 1.14, 9.34; design choice 16). The `compute` items that the
//   generators receive are those Hosts and VMs, so with hidden Hosts no Component of a Host and no
//   Link to one arises (Req 1.14).
// - The world holds what the Cloud_Adapter reports (Req 9.9): an Extension entity, Component, or
//   Link is kept where the Capability_Set includes a feature that its kind is assigned to, a
//   Component only where its entity is kept, and a Link only where both of its Components are. A
//   pair relationship is kept where its Association_Kind is exposed so, and a membership where an
//   exposed membership Association_Kind has the group entity's kind. References to items that this
//   filter or the classifier leaves out are removed with them, so the world refers to no item that
//   it does not hold. References to items that no generator generated are kept, for normalization
//   to record (Req 9.15, 9.16, 9.24, 9.32).
// - Fallback-kind resources are reported only where the Capability_Set includes a feature that
//   holds the fallback kind (Req 9.29).
// - A `computeRelationships` entry for a provider identifier that is no Host or VM of the world,
//   such as a hidden Host, is dropped. Folding appends the entry's group entities and the other
//   ends of each of its pair Association_Kinds to those the Host or VM already holds, each once.
// - Every Host and VM starts with the Health_Signal `status` ok; faults come from the schedule.
//   A VM is Running, Stopped, or, where Suspend is in the Capability_Set, Suspended; `canSuspend` is
//   then true for every VM (Req 2.2). Each Host reports CPU and memory utilization in whole percent
//   (Req 2.6) and, where Host maintenance is in the Capability_Set, `maintenanceMode` false
//   (Req 2.5). A VM's last Power_State change lies up to 30 days before the start time.
// - Each Host and VM carries `tags`: zero to three distinct names of `SIMULATED_TAGS`, each with one
//   of its values, as `name=value` entries in name order through `tagEntries`, as the Production
//   Cloud_Adapters report them (hall-polish Req 25.2, 25.5). An entity without tags reports `[]`.
import {
  ACTIVITY_FEATURES,
  ACTIVITY_VALUE_FIELDS,
  type ActivityFeatureId,
  type ActivityValueField,
  type AvailabilityZone,
  type CapabilitySet,
  COMPUTE_FEATURES,
  COMPUTE_KINDS,
  type FeatureId,
  type HostFields,
  type KindName,
  type PowerState,
  type ProviderId,
  type RandomSource,
  type RawComponent,
  type RawComputeRelationships,
  type RawEntity,
  type RawFallbackResource,
  type RawHealthSignal,
  type RawHost,
  type RawLink,
  type RawVm,
  type Region,
  type SimSettings,
  STATUS_SIGNAL,
  tagEntries,
  type VmFields,
} from "@rackwalk/contract";
import { COMPUTE_EXTENSION_NAME } from "../../extensions/compute.js";
import type { ResolvedDeclaration } from "../../extensions/registry.js";
import { classifyFallbackResources } from "../fallback-classifier.js";
import { buildLeftOutCheck } from "../left-out-check.js";
import { createRandomSource } from "./random.js";

// ---------------------------------------------------------------------------------------------
// Inputs and the world
// ---------------------------------------------------------------------------------------------

/**
 * One enabled Extension as the generator reads it: the registry's `ResolvedDeclaration` fits. An
 * Extension without a simulation definition generates nothing (decisions.md item 42).
 */
export type SimulationExtension = Pick<ResolvedDeclaration, "name" | "declaration" | "module">;

/** The parts of the Cloud_Connection beside its Simulated_Adapter settings that generation reads. */
export interface WorldContext {
  /** The Simulated_Adapter's Capability_Set for the Cloud_Connection (task 10.3). */
  readonly capabilitySet: CapabilitySet;
  /** The Cloud_Connection's excluded resource types (Req 9.31). */
  readonly excludedResourceTypes: readonly string[];
  /** Epoch ms at which the Cloud_Connection is loaded; the time of the generated state. */
  readonly startTime: number;
}

/**
 * The generated state of one simulated Cloud_Connection: what a full read reports, before the
 * schedule changes it. The lists hold no item twice and keep their generation order.
 */
export interface SimWorld {
  /** The seed that generated the world; the schedule forks its sub-streams from it. */
  readonly seed: number;
  /** Epoch ms of the generated state. */
  readonly startTime: number;
  /** Every configured Region, also those without entities. */
  readonly regions: readonly Region[];
  /** Every configured Availability_Zone, in Region order. */
  readonly availabilityZones: readonly AvailabilityZone[];
  /** The Hosts; none while hidden or while the Compute_Extension is disabled. */
  readonly hosts: readonly RawHost[];
  /** The VMs, each with its Hosting_Association and the relationships that Extensions fold in. */
  readonly vms: readonly RawVm[];
  /** The Extension entities of every enabled Extension, Hosts and VMs excluded. */
  readonly entities: readonly RawEntity[];
  readonly components: readonly RawComponent[];
  readonly links: readonly RawLink[];
  /** What the fallback-kind classifier keeps (Req 9.29, 9.31). */
  readonly fallbackResources: readonly RawFallbackResource[];
}

// ---------------------------------------------------------------------------------------------
// Regions and Availability_Zones
// ---------------------------------------------------------------------------------------------

/** The name of the Region at the 0-based position. */
export function simulatedRegionName(index: number): string {
  return `sim-region-${index + 1}`;
}

/** The name of the Availability_Zone at the 0-based position in its Region. */
export function simulatedZoneName(region: string, index: number): string {
  return `${region}-az${index + 1}`;
}

function wholeCount(name: string, value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`${name} must be a whole number from 0, not ${value}`);
  }
  return value;
}

// ---------------------------------------------------------------------------------------------
// Hosts and VMs
// ---------------------------------------------------------------------------------------------

const OK_STATUS: RawHealthSignal = { name: STATUS_SIGNAL, value: "ok" };
const GIB = 1024 ** 3;
const VCPU_COUNTS = [1, 2, 4, 8, 16] as const;
const MEMORY_GIB_PER_VCPU = [2, 4, 8] as const;
const MAX_POWER_AGE_SECONDS = 30 * 86_400;

/** What decides which compute values the world holds. */
interface ComputeFlags {
  readonly hosts: boolean;
  readonly vms: boolean;
  readonly suspend: boolean;
  readonly hostMaintenance: boolean;
}

function pick<T>(random: RandomSource, items: readonly T[]): T {
  const item = items[random.integer(0, items.length - 1)];
  if (item === undefined) {
    throw new RangeError("pick needs a non-empty list");
  }
  return item;
}

/** The fixed tag names and values that simulated Hosts and VMs carry (hall-polish Req 25.5). */
export const SIMULATED_TAGS: Readonly<Record<string, readonly string[]>> = {
  "cost-center": ["cc-1100", "cc-2200", "cc-3300"],
  env: ["dev", "staging", "prod"],
  owner: ["alice", "bob", "carol"],
  team: ["payments", "search", "platform", "data"],
  tier: ["web", "app", "db", "batch"],
};

/** The most tags that one simulated Host or VM carries. */
export const MAX_SIMULATED_TAGS = 3;

const SIMULATED_TAG_NAMES = Object.keys(SIMULATED_TAGS);

/** Zero to three distinct tags of `SIMULATED_TAGS`, as `name=value` entries in name order. */
function simulatedTags(random: RandomSource): string[] {
  const count = random.integer(0, MAX_SIMULATED_TAGS);
  const names = [...SIMULATED_TAG_NAMES];
  const tags: Record<string, string> = {};
  // A partial Fisher-Yates shuffle picks `count` distinct names.
  for (let index = 0; index < count; index += 1) {
    const chosen = random.integer(index, names.length - 1);
    const name = names[chosen] as string;
    names[chosen] = names[index] as string;
    names[index] = name;
    tags[name] = pick(random, SIMULATED_TAGS[name] ?? []);
  }
  return tagEntries(tags);
}

/** A private IPv4 address unique for each VM ordinal below 2^24. */
function primaryAddress(ordinal: number): string {
  return `10.${(ordinal >>> 16) & 0xff}.${(ordinal >>> 8) & 0xff}.${ordinal & 0xff}`;
}

/** A second private IPv4 address unique for each VM ordinal below 2^20. */
function secondaryAddress(ordinal: number): string {
  return `172.${16 + ((ordinal >>> 16) & 0x0f)}.${(ordinal >>> 8) & 0xff}.${ordinal & 0xff}`;
}

function generateHosts(
  zone: AvailabilityZone,
  count: number,
  random: RandomSource,
  tagRandom: RandomSource,
  flags: ComputeFlags,
): RawHost[] {
  return Array.from({ length: count }, (_, index): RawHost => {
    const fields: HostFields = {
      ...(flags.hostMaintenance ? { maintenanceMode: false } : {}),
      cpuUtilization: random.integer(0, 100),
      memoryUtilization: random.integer(0, 100),
      tags: simulatedTags(tagRandom),
    };
    return {
      providerId: `sim:host:${zone.name}:${index}` as ProviderId,
      kind: COMPUTE_KINDS.host,
      name: `${zone.name}-host-${index + 1}`,
      region: zone.region,
      availabilityZone: zone.name,
      healthSignals: [OK_STATUS],
      fields,
    };
  });
}

function powerStateOf(random: RandomSource, flags: ComputeFlags): PowerState {
  const draw = random.integer(0, 99);
  if (draw < 85) {
    return "Running";
  }
  return draw >= 95 && flags.suspend ? "Suspended" : "Stopped";
}

interface VmPlan {
  readonly zone: AvailabilityZone;
  readonly count: number;
  /** The global position of the zone's first VM, which keeps the IP addresses unique. */
  readonly firstOrdinal: number;
  readonly hosts: readonly RawHost[];
  readonly random: RandomSource;
  readonly placement: RandomSource;
  /** The zone's `vms` fork of the `tags` stream. */
  readonly tags: RandomSource;
  readonly startTime: number;
}

function generateVms(plan: VmPlan, flags: ComputeFlags): RawVm[] {
  const { zone, random, placement } = plan;
  return Array.from({ length: plan.count }, (_, index): RawVm => {
    const ordinal = plan.firstOrdinal + index;
    const vcpuCount = pick(random, VCPU_COUNTS);
    const fields: VmFields = {
      powerState: powerStateOf(random, flags),
      vcpuCount,
      memoryBytes: vcpuCount * pick(random, MEMORY_GIB_PER_VCPU) * GIB,
      ipAddresses:
        random.integer(0, 3) === 0
          ? [primaryAddress(ordinal), secondaryAddress(ordinal)]
          : [primaryAddress(ordinal)],
      lastPowerChange: plan.startTime - random.integer(0, MAX_POWER_AGE_SECONDS) * 1000,
      ...(flags.suspend ? { canSuspend: true } : {}),
      tags: simulatedTags(plan.tags),
    };
    const vm: RawVm = {
      providerId: `sim:vm:${zone.name}:${index}` as ProviderId,
      kind: COMPUTE_KINDS.vm,
      name: `${zone.name}-vm-${index + 1}`,
      region: zone.region,
      availabilityZone: zone.name,
      healthSignals: [OK_STATUS],
      fields,
    };
    if (plan.hosts.length === 0) {
      return vm;
    }
    const host = pick(placement, plan.hosts);
    return { ...vm, pairAssociations: { [COMPUTE_KINDS.hostingAssociation]: [host.providerId] } };
  });
}

// ---------------------------------------------------------------------------------------------
// Exposure by Capability_Set (Req 9.9)
// ---------------------------------------------------------------------------------------------

interface Exposure {
  /** The entity kinds, Component_Kinds, Link_Kinds, and Association_Kinds that are reported. */
  readonly kinds: ReadonlySet<KindName>;
  /** The group entity kinds of the reported membership Association_Kinds. */
  readonly groupKinds: ReadonlySet<KindName>;
}

function exposureOf(
  extensions: readonly SimulationExtension[],
  capabilities: ReadonlySet<FeatureId>,
): Exposure {
  const kinds = new Set<KindName>();
  const groupKinds = new Set<KindName>();
  for (const { declaration } of extensions) {
    for (const feature of declaration.capabilityFeatures) {
      if (capabilities.has(feature.id)) {
        for (const kind of feature.kinds) {
          kinds.add(kind);
        }
      }
    }
    for (const association of declaration.associationKinds) {
      if (association.feature !== undefined && capabilities.has(association.feature)) {
        kinds.add(association.name);
      }
    }
  }
  for (const { declaration } of extensions) {
    for (const association of declaration.associationKinds) {
      if (association.membershipGroupEntityKind !== undefined && kinds.has(association.name)) {
        groupKinds.add(association.membershipGroupEntityKind);
      }
    }
  }
  return { kinds, groupKinds };
}

// ---------------------------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------------------------

type PairRecord = Record<KindName, ProviderId[]>;

interface Relationships {
  groupEntities?: ProviderId[];
  pairAssociations?: PairRecord;
}

/** Appends `extra` to `target`, each value once, keeping first positions. */
function appendUnique(target: ProviderId[], extra: readonly ProviderId[]): void {
  for (const value of extra) {
    if (!target.includes(value)) {
      target.push(value);
    }
  }
}

/** Appends the group entities and the other ends of `extra` to `into`, each once. */
function mergeRelationships(into: Relationships, extra: Readonly<Relationships>): void {
  if (extra.groupEntities !== undefined) {
    into.groupEntities ??= [];
    appendUnique(into.groupEntities, extra.groupEntities);
  }
  if (extra.pairAssociations !== undefined) {
    into.pairAssociations ??= {};
    for (const [kind, ends] of Object.entries(extra.pairAssociations)) {
      const name = kind as KindName;
      into.pairAssociations[name] ??= [];
      appendUnique(into.pairAssociations[name], ends);
    }
  }
}

/** Removes the relationships that the world does not report, as the module comment states. */
class RelationshipPruner {
  readonly #exposure: Exposure;
  readonly #dropped: ReadonlySet<ProviderId>;
  readonly #entityKinds: ReadonlyMap<ProviderId, KindName>;

  constructor(
    exposure: Exposure,
    dropped: ReadonlySet<ProviderId>,
    entityKinds: ReadonlyMap<ProviderId, KindName>,
  ) {
    this.#exposure = exposure;
    this.#dropped = dropped;
    this.#entityKinds = entityKinds;
  }

  groups(groups: readonly ProviderId[] | undefined): ProviderId[] | undefined {
    if (groups === undefined) {
      return undefined;
    }
    const kept = groups.filter((group) => {
      if (this.#dropped.has(group)) {
        return false;
      }
      const kind = this.#entityKinds.get(group);
      return kind === undefined || this.#exposure.groupKinds.has(kind);
    });
    return kept.length === 0 ? undefined : kept;
  }

  pairs(pairs: Readonly<PairRecord> | undefined): PairRecord | undefined {
    if (pairs === undefined) {
      return undefined;
    }
    const kept: PairRecord = {};
    let any = false;
    for (const [kind, ends] of Object.entries(pairs)) {
      const name = kind as KindName;
      if (!this.#exposure.kinds.has(name)) {
        continue;
      }
      const keptEnds = ends.filter((end) => !this.#dropped.has(end));
      if (keptEnds.length > 0) {
        kept[name] = keptEnds;
        any = true;
      }
    }
    return any ? kept : undefined;
  }

  /** The item with its pruned relationships; the input is not changed. */
  apply<T extends Relationships>(item: T, extra?: Relationships): T {
    const merged: Relationships = {};
    if (item.groupEntities !== undefined) {
      merged.groupEntities = [...item.groupEntities];
    }
    if (item.pairAssociations !== undefined) {
      merged.pairAssociations = {};
      for (const [kind, ends] of Object.entries(item.pairAssociations)) {
        merged.pairAssociations[kind as KindName] = [...ends];
      }
    }
    if (extra !== undefined) {
      mergeRelationships(merged, extra);
    }
    const groupEntities = this.groups(merged.groupEntities);
    const pairAssociations = this.pairs(merged.pairAssociations);
    const { groupEntities: _groups, pairAssociations: _pairs, ...rest } = item;
    return {
      ...rest,
      ...(groupEntities === undefined ? {} : { groupEntities }),
      ...(pairAssociations === undefined ? {} : { pairAssociations }),
    } as T;
  }
}

// ---------------------------------------------------------------------------------------------
// The generator
// ---------------------------------------------------------------------------------------------

/** The items of every Extension generator, in Extension order. */
interface Collected {
  readonly entities: RawEntity[];
  readonly components: RawComponent[];
  readonly links: RawLink[];
  readonly fallbackResources: RawFallbackResource[];
  readonly computeRelationships: RawComputeRelationships[];
}

/**
 * Appends `items` to `target` one at a time; `push(...items)` overflows the call stack at the
 * scale target's 130,000 Components.
 */
function append<T>(target: T[], items: readonly T[] | undefined): void {
  for (const item of items ?? []) {
    target.push(item);
  }
}

/**
 * Generates the world of one simulated Cloud_Connection (Req 1.5, 1.6, 1.14, 1.26). The same
 * settings, Extensions, seed, and context give an equal world.
 *
 * @param settings The Cloud_Connection's Simulated_Adapter settings; `seed` there is not read.
 * @param extensions The enabled Extensions, in registry order, the Compute_Extension among them
 *   while it is enabled.
 * @param seed The seed from `resolveSimulationSeed`: the configured one or the one chosen at load.
 * @param context The Capability_Set, the excluded resource types, and the start time.
 */
export function generateWorld(
  settings: SimSettings,
  extensions: readonly SimulationExtension[],
  seed: number,
  context: WorldContext,
): SimWorld {
  if (!Number.isSafeInteger(context.startTime)) {
    throw new RangeError(`The start time ${context.startTime} is not whole epoch milliseconds`);
  }
  const regionCount = wholeCount("The count of Regions", settings.regionCount);
  const zoneCount = wholeCount(
    "The count of Availability_Zones",
    settings.availabilityZonesPerRegion,
  );
  const hostCount = wholeCount("The count of Hosts", settings.hostsPerAvailabilityZone);
  const vmCount = wholeCount("The count of VMs", settings.vmsPerAvailabilityZone);

  const root = createRandomSource(seed);
  const capabilities = new Set<FeatureId>(context.capabilitySet);
  const computeEnabled = extensions.some((extension) => extension.name === COMPUTE_EXTENSION_NAME);
  const flags: ComputeFlags = {
    hosts:
      computeEnabled && settings.hideHosts !== true && capabilities.has(COMPUTE_FEATURES.hosts),
    vms: computeEnabled && capabilities.has(COMPUTE_FEATURES.virtualMachines),
    suspend: capabilities.has(COMPUTE_FEATURES.suspend),
    hostMaintenance: capabilities.has(COMPUTE_FEATURES.hostMaintenance),
  };

  // 1 and 2: Regions, Availability_Zones, Hosts, and VMs.
  const regions: Region[] = [];
  const availabilityZones: AvailabilityZone[] = [];
  const hosts: RawHost[] = [];
  const vms: RawVm[] = [];
  const computeRandom = root.fork("compute");
  const tagsRandom = root.fork("tags");
  for (let regionIndex = 0; regionIndex < regionCount; regionIndex += 1) {
    const region = simulatedRegionName(regionIndex);
    regions.push({ name: region });
    const regionRandom = computeRandom.fork(`region:${region}`);
    const regionTags = tagsRandom.fork(`region:${region}`);
    for (let zoneIndex = 0; zoneIndex < zoneCount; zoneIndex += 1) {
      const zone: AvailabilityZone = { name: simulatedZoneName(region, zoneIndex), region };
      availabilityZones.push(zone);
      const zoneRandom = regionRandom.fork(`zone:${zone.name}`);
      const zoneTags = regionTags.fork(`zone:${zone.name}`);
      const zoneHosts = flags.hosts
        ? generateHosts(zone, hostCount, zoneRandom.fork("hosts"), zoneTags.fork("hosts"), flags)
        : [];
      append(hosts, zoneHosts);
      if (flags.vms) {
        const plan: VmPlan = {
          zone,
          count: vmCount,
          firstOrdinal: vms.length,
          hosts: zoneHosts,
          random: zoneRandom.fork("vms"),
          placement: zoneRandom.fork("placement"),
          tags: zoneTags.fork("vms"),
          startTime: context.startTime,
        };
        append(vms, generateVms(plan, flags));
      }
    }
  }

  // 3: the items of each Extension's simulation definition.
  const compute = { regions, availabilityZones, entities: [...hosts, ...vms] };
  const collected: Collected = {
    entities: [],
    components: [],
    links: [],
    fallbackResources: [],
    computeRelationships: [],
  };
  // One Left_Out_Check for every generator; step 4 classifies with the same list (design choice 20).
  const isLeftOut = buildLeftOutCheck(context.excludedResourceTypes);
  for (const extension of extensions) {
    const definition = extension.declaration.simulation;
    const generator = extension.module.simulation;
    if (definition === undefined || generator === undefined) {
      continue;
    }
    const configured = settings.extensionCounts[extension.name] ?? {};
    const counts: Record<string, number> = {};
    for (const count of definition.counts) {
      counts[count.name] = configured[count.name] ?? count.default;
    }
    const items = generator.generate({
      compute,
      counts,
      random: root.fork(`extension:${extension.name}`),
      hideHosts: settings.hideHosts === true,
      isLeftOut,
    });
    append(collected.entities, items.entities);
    append(collected.components, items.components);
    append(collected.links, items.links);
    append(collected.fallbackResources, items.fallbackResources);
    append(collected.computeRelationships, items.computeRelationships);
  }

  // Keep what the Capability_Set reports, with the dependents of what it does not.
  const exposure = exposureOf(extensions, capabilities);
  const dropped = new Set<ProviderId>();
  const keepIf = (providerId: ProviderId, keep: boolean): boolean => {
    if (!keep) {
      dropped.add(providerId);
    }
    return keep;
  };
  const entities = collected.entities.filter((entity) =>
    keepIf(entity.providerId, exposure.kinds.has(entity.kind)),
  );
  const components = collected.components.filter((component) =>
    keepIf(
      component.providerId,
      exposure.kinds.has(component.kind) && !dropped.has(component.entityProviderId),
    ),
  );
  const links = collected.links.filter((link) =>
    keepIf(
      link.providerId,
      exposure.kinds.has(link.kind) &&
        !dropped.has(link.endpoints[0]) &&
        !dropped.has(link.endpoints[1]),
    ),
  );

  // 4: the fallback-kind resources (Req 9.29, 9.31).
  const reported = new Set<ProviderId>();
  for (const item of [...hosts, ...vms, ...entities, ...components, ...links]) {
    reported.add(item.providerId);
  }
  const fallbackKind = extensions
    .map((extension) => extension.declaration.fallbackKind)
    .find((kind) => kind !== undefined);
  const fallbackResources =
    fallbackKind !== undefined && exposure.kinds.has(fallbackKind)
      ? classifyFallbackResources({
          resources: collected.fallbackResources,
          reportedProviderIds: reported,
          excludedResourceTypes: context.excludedResourceTypes,
        })
      : [];
  const keptResources = new Set(fallbackResources.map((resource) => resource.providerId));
  for (const resource of collected.fallbackResources) {
    if (!reported.has(resource.providerId) && !keptResources.has(resource.providerId)) {
      dropped.add(resource.providerId);
    }
  }

  // 5: relationships, with the computeRelationships folded into the Hosts and VMs.
  const entityKinds = new Map<ProviderId, KindName>();
  for (const entity of entities) {
    entityKinds.set(entity.providerId, entity.kind);
  }
  const pruner = new RelationshipPruner(exposure, dropped, entityKinds);
  const computeIds = new Set<ProviderId>([...hosts, ...vms].map((entity) => entity.providerId));
  const folded = new Map<ProviderId, Relationships>();
  for (const relationships of collected.computeRelationships) {
    if (!computeIds.has(relationships.providerId)) {
      continue;
    }
    const into = folded.get(relationships.providerId) ?? {};
    mergeRelationships(into, relationships);
    folded.set(relationships.providerId, into);
  }

  return {
    seed,
    startTime: context.startTime,
    regions,
    availabilityZones,
    hosts: hosts.map((host) => pruner.apply(host, folded.get(host.providerId))),
    vms: vms.map((vm) => pruner.apply(vm, folded.get(vm.providerId))),
    entities: entities.map((entity) => pruner.apply(entity)),
    components: components.map((component) => pruner.apply(component)),
    links: links.map((link) => pruner.apply(link)),
    fallbackResources,
  };
}

// ---------------------------------------------------------------------------------------------
// Measured activity (hall-polish Req 26.3, 26.4, 26.8)
// ---------------------------------------------------------------------------------------------

/**
 * The activity feature under which each Activity_Value field is read. The Compute_Extension's VM
 * fields come under `vm-activity` (Req 26.3), and so do the CPU and memory utilization of Hosts,
 * the compute side of the activity that the Simulated_Adapter walks (Req 26.8); the traffic of
 * Components comes under `interface-activity` (Req 26.4).
 */
export const ACTIVITY_FIELD_FEATURE: Readonly<Record<ActivityValueField, ActivityFeatureId>> = {
  cpuUtilization: ACTIVITY_FEATURES.vmActivity,
  memoryUtilization: ACTIVITY_FEATURES.vmActivity,
  networkInBitsPerSecond: ACTIVITY_FEATURES.vmActivity,
  networkOutBitsPerSecond: ACTIVITY_FEATURES.vmActivity,
  trafficInBitsPerSecond: ACTIVITY_FEATURES.interfaceActivity,
  trafficOutBitsPerSecond: ACTIVITY_FEATURES.interfaceActivity,
};

/** One Host, VM, or Component of the world with the Activity_Value fields that it reports. */
export interface SimActivityItem {
  readonly category: "entity" | "component";
  readonly kind: KindName;
  readonly providerId: ProviderId;
  /** The fields, in the order of `ACTIVITY_VALUE_FIELDS`; never empty. */
  readonly fields: readonly ActivityValueField[];
}

/**
 * The items of the world that report Activity_Values, and their fields (Req 26.8): every Host and
 * VM, and every Component, whose kind declares an Activity_Value field whose feature
 * (`ACTIVITY_FIELD_FEATURE`) the Capability_Set includes. With the Compute_Extension and the
 * Network_Extension enabled these are the CPU and memory utilization of every Host, the four
 * Activity_Values of every VM, and the traffic of every Virtual_Interface and Network_Port. Other
 * Extension entities report none. The order is Hosts, VMs, then Components, each in world order.
 */
export function simulatedActivityItems(
  world: Pick<SimWorld, "hosts" | "vms" | "components">,
  extensions: readonly Pick<SimulationExtension, "declaration">[],
  capabilitySet: CapabilitySet,
): SimActivityItem[] {
  const capabilities = new Set<FeatureId>(capabilitySet);
  const activityFieldsOf = (fields: readonly { readonly name: string }[]) => {
    const names = new Set(fields.map((field) => field.name));
    return ACTIVITY_VALUE_FIELDS.filter(
      (field) => names.has(field) && capabilities.has(ACTIVITY_FIELD_FEATURE[field]),
    );
  };
  const entityFields = new Map<KindName, readonly ActivityValueField[]>();
  const componentFields = new Map<KindName, readonly ActivityValueField[]>();
  for (const { declaration } of extensions) {
    for (const kind of declaration.entityKinds) {
      if (!entityFields.has(kind.name)) entityFields.set(kind.name, activityFieldsOf(kind.fields));
    }
    for (const kind of declaration.componentKinds) {
      if (!componentFields.has(kind.name)) {
        componentFields.set(kind.name, activityFieldsOf(kind.fields));
      }
    }
  }
  const items: SimActivityItem[] = [];
  const add = (
    category: SimActivityItem["category"],
    item: { readonly kind: KindName; readonly providerId: ProviderId },
    fields: readonly ActivityValueField[] | undefined,
  ): void => {
    if (fields !== undefined && fields.length > 0) {
      items.push({ category, kind: item.kind, providerId: item.providerId, fields });
    }
  };
  for (const host of world.hosts) add("entity", host, entityFields.get(host.kind));
  for (const vm of world.vms) add("entity", vm, entityFields.get(vm.kind));
  for (const component of world.components) {
    add("component", component, componentFields.get(component.kind));
  }
  return items;
}
