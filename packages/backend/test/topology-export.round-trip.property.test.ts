// Property 4: Topology export applies back to the same Inventory (administration design.md,
// "Correctness Properties"; tasks.md, task 10.9).
//
// For all Data_Halls, reported Inventories, and Topology_Definitions in effect, applying the
// Topology_Definition exported from a Data_Hall to the same Data_Hall with the same reported
// Inventory and the same enabled Extension_Declarations produces an Inventory identical to the
// Data_Hall's Inventory at export time, including the superseded entries that the export keeps.
//
// **Validates: Requirements 5.18, 5.19**
//
// Each case holds a set of enabled declarations, a valid Topology_Definition in effect for one
// Data_Hall (`arbTopologyDefinitionFileFor`), at times with entries of kinds that no enabled
// declaration declares (an Extension that a restart disabled; decisions.md item 34), at times a
// Topology_Definition in effect for another Data_Hall of the same Cloud_Connection, and a reported
// Inventory (`arbRawInventory` over the same registry) with reported copies of some entries, so
// that those entries and, through the copies' group entities, some memberships are superseded
// (Req 5.13). The definitions sit in a real DefinitionStore over in-memory SQLite, and the
// AdministrationService runs over a State_Sync stub that holds the WorldState of the Inventory at
// export time. The test:
// 1. normalizes the reported Inventory with the DefinitionStore's items, the Inventory at export
//    time, with hall-model's `normalize` as the oracle;
// 2. exports the Data_Hall with `exportTopology` and checks that the file names the Data_Hall and
//    holds exactly the declared entries in effect, superseded ones included (Req 5.18);
// 3. uploads the file with `uploadTopology`, which must accept it, and puts the uploaded definition
//    in effect for the Data_Hall as `applyTopology` does; and
// 4. normalizes the same reported Inventory again and checks that the Inventory and the superseded
//    items equal those at export time (Req 5.19).
// Counters at the end show that the cases held exported entries, superseded entries, superseded
// memberships, entries of undeclared kinds, and a second Data_Hall's definition.
import {
  type CapabilitySet,
  type ConnectionId,
  type KindName,
  type ProviderId,
  parseTopologyDefinitionFile,
  type RawComponent,
  type RawEntity,
  type RawInventory,
  type RawLink,
  type TopologyDefinitionFile,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { AdministrationService } from "../src/administration/administration-service.js";
import { DefinitionStore } from "../src/administration/definition-store.js";
import { SavedConnectionStore } from "../src/administration/saved-connection-store.js";
import type { SessionKey } from "../src/auth/session-store.js";
import { normalize } from "../src/inventory/normalize.js";
import { resolveLayoutOptions } from "../src/layout/options.js";
import { SqliteStorage } from "../src/storage/sqlite-storage.js";
import { createWorldState, recompute, type WorldState } from "../src/sync/world-state.js";
import {
  arbDefinitionFileDeclarations,
  arbTopologyDefinitionFileFor,
  type DefinitionFileDeclarations,
} from "./support/arb/definition-files.js";
import { arbRawInventory } from "./support/arb/inventory.js";
import { fakeAdapterRuntime } from "./support/fake-runtime.js";

const SESSION = "session-admin" as SessionKey;

interface ExportCase extends DefinitionFileDeclarations {
  /** The declared entries in effect for the Data_Hall, which the export must hold. */
  readonly declared: TopologyDefinitionFile;
  /** The Topology_Definition in effect for the Data_Hall: `declared` and the retired entries. */
  readonly inEffect: TopologyDefinitionFile;
  readonly retired: boolean;
  /** A Topology_Definition in effect for another Data_Hall of the Cloud_Connection. */
  readonly other: TopologyDefinitionFile | undefined;
  readonly raw: RawInventory;
  readonly capabilitySet: CapabilitySet;
  readonly receivedAt: number;
}

/** The kind names of every category that the enabled declarations declare. */
function declaredKindNames(declarations: DefinitionFileDeclarations["declarations"]): Set<string> {
  return new Set(
    declarations.flatMap((d) =>
      [...d.entityKinds, ...d.componentKinds, ...d.linkKinds, ...d.associationKinds].map(
        ({ name }) => name,
      ),
    ),
  );
}

/** A kind name that no enabled declaration declares. */
function undeclared(base: string, declared: ReadonlySet<string>): KindName {
  let name = base;
  while (declared.has(name)) name = `${name}_`;
  return name as KindName;
}

/** The file with entries of undeclared kinds before and after its own entries. */
function withRetiredEntries(
  file: TopologyDefinitionFile,
  declared: ReadonlySet<string>,
): TopologyDefinitionFile {
  const id = (text: string) => `retired ${text}` as ProviderId;
  const switchId = id("switch");
  return {
    ...file,
    entities: [
      {
        kind: undeclared("Retired_Switch", declared),
        id: switchId,
        name: "Retired switch",
        region: file.regionName,
        availabilityZone: "none",
      },
      ...file.entities,
    ],
    components: [
      ...file.components,
      ...["port 1", "port 2"].map((name) => ({
        kind: undeclared("Retired_Port", declared),
        id: id(name),
        name,
        entityId: switchId,
      })),
    ],
    links: [
      {
        kind: undeclared("Retired_Cable", declared),
        id: id("cable"),
        componentIds: [id("port 1"), id("port 2")],
      },
      ...file.links,
    ],
    memberships: [
      ...file.memberships,
      {
        associationKind: undeclared("Retired_Membership", declared),
        memberId: file.entities[0]?.id ?? switchId,
        groupEntityId: switchId,
      },
    ],
  };
}

/**
 * Reported copies of some entries of the file, with the same provider identifier and kind, which
 * supersede those entries. A tape value of 0 reports the entry; 1 reports it with the Group_Entities
 * of its memberships in the file, which supersedes those memberships too; 2 and 3 do not report it.
 */
function reportedCopies(
  file: TopologyDefinitionFile,
  tape: readonly number[],
): Pick<RawInventory, "entities" | "components" | "links"> {
  let at = 0;
  const pick = () => tape[at++ % tape.length] ?? 3;
  const groupsOf = (memberId: ProviderId): { groupEntities?: ProviderId[] } => {
    const groups = file.memberships
      .filter((membership) => membership.memberId === memberId)
      .map(({ groupEntityId }) => groupEntityId);
    return groups.length > 0 ? { groupEntities: groups } : {};
  };
  const entities: RawEntity[] = [];
  const components: RawComponent[] = [];
  const links: RawLink[] = [];
  for (const entry of file.entities) {
    const choice = pick();
    if (choice > 1) continue;
    entities.push({
      providerId: entry.id,
      kind: entry.kind,
      name: `${entry.name} (reported)`,
      region: entry.region,
      ...(entry.availabilityZone === undefined ? {} : { availabilityZone: entry.availabilityZone }),
      healthSignals: [],
      fields: { ...(entry.fields ?? {}) },
      ...(choice === 1 ? groupsOf(entry.id) : {}),
    });
  }
  for (const entry of file.components) {
    const choice = pick();
    if (choice > 1) continue;
    components.push({
      providerId: entry.id,
      kind: entry.kind,
      name: `${entry.name} (reported)`,
      entityProviderId: entry.entityId,
      healthSignals: [],
      fields: { ...(entry.fields ?? {}) },
      ...(choice === 1 ? groupsOf(entry.id) : {}),
    });
  }
  for (const entry of file.links) {
    const choice = pick();
    if (choice > 1) continue;
    links.push({
      providerId: entry.id,
      kind: entry.kind,
      endpoints: [entry.componentIds[0], entry.componentIds[1]],
      healthSignals: [],
      fields: { ...(entry.fields ?? {}) },
      ...(choice === 1 ? groupsOf(entry.id) : {}),
    });
  }
  return { entities, components, links };
}

/** The file moved to another Data_Hall of the Cloud_Connection. */
function inOtherHall(
  file: TopologyDefinitionFile,
  connectionId: ConnectionId,
  regionName: string,
): TopologyDefinitionFile {
  const otherRegion = file.regionName === regionName ? `${regionName} (other)` : file.regionName;
  return {
    ...file,
    connectionId,
    regionName: otherRegion,
    entities: file.entities.map((entry) => ({ ...entry, region: otherRegion })),
  };
}

const arbCase: fc.Arbitrary<ExportCase> = arbDefinitionFileDeclarations.chain((declarations) =>
  fc
    .record({
      main: arbTopologyDefinitionFileFor(declarations),
      other: fc.option(arbTopologyDefinitionFileFor(declarations), { nil: undefined }),
      reported: arbRawInventory({
        registry: declarations.registry,
        maxConnections: 1,
        topology: false,
        size: { maxRegions: 2 },
      }),
      tape: fc.array(fc.nat(3), { minLength: 1, maxLength: 24 }),
      retired: fc.boolean(),
    })
    .map(({ main, other, reported, tape, retired }): ExportCase => {
      const connection = reported.connections[0];
      if (connection === undefined) throw new Error("arbRawInventory gave no Cloud_Connection");
      const declared = main.file;
      const { connectionId, regionName } = declared;
      const inEffect = retired
        ? withRetiredEntries(declared, declaredKindNames(declarations.declarations))
        : declared;
      const copies = reportedCopies(declared, tape);
      const raw: RawInventory = {
        ...connection.raw,
        // The Data_Hall exists even where no entity of the Region is kept.
        regions: [...connection.raw.regions, { name: regionName }],
        entities: [...connection.raw.entities, ...copies.entities],
        components: [...connection.raw.components, ...copies.components],
        links: [...connection.raw.links, ...copies.links],
      };
      return {
        ...declarations,
        declared,
        inEffect,
        retired,
        other: other === undefined ? undefined : inOtherHall(other.file, connectionId, regionName),
        raw,
        capabilitySet: connection.capabilitySet,
        receivedAt: connection.receivedAt,
      };
    }),
);

function unexpected(name: string): () => never {
  return () => {
    throw new Error(`An export or an upload does not call ${name}.`);
  };
}

/** The stores and the service of one case, with the definitions in effect applied. */
function setUp(c: ExportCase) {
  const { runtime, time } = fakeAdapterRuntime(1_000_000);
  const storage = SqliteStorage.open(":memory:");
  const definitions = new DefinitionStore({ storage, clock: time });
  definitions.apply({ kind: "topology", definition: c.inEffect });
  if (c.other !== undefined) definitions.apply({ kind: "topology", definition: c.other });

  const { connectionId } = c.declared;
  const settings = {
    registry: c.registry,
    layoutOptions: resolveLayoutOptions({
      registry: c.registry,
      config: {},
      layoutDefinition: null,
    }),
    layoutDefinitions: [],
    configuredRules: [],
  };
  const world: { state: WorldState | undefined } = { state: undefined };
  const service = new AdministrationService({
    registry: c.registry,
    configured: [],
    store: new SavedConnectionStore({ storage, clock: time }),
    definitions,
    storage,
    inventory: {
      register: unexpected("InventoryService.register"),
      remove: unexpected("InventoryService.remove"),
      connection: unexpected("InventoryService.connection"),
      tick: unexpected("InventoryService.tick"),
      recordedProblems: () => [],
    },
    sync: {
      state: (id: ConnectionId) => (id === connectionId ? world.state : undefined),
      addConnection: unexpected("StateSync.addConnection"),
      removeConnection: unexpected("StateSync.removeConnection"),
      renameConnection: unexpected("StateSync.renameConnection"),
      applyFullRefresh: unexpected("StateSync.applyFullRefresh"),
      updateStatus: unexpected("StateSync.updateStatus"),
      applyDefinitions: unexpected("StateSync.applyDefinitions"),
      recordedProblems: () => [],
    },
    search: {
      load: unexpected("SearchService.load"),
      removeConnection: unexpected("SearchService.removeConnection"),
    },
    scheduler: {
      addConnection: unexpected("RefreshScheduler.addConnection"),
      replaceConnection: unexpected("RefreshScheduler.replaceConnection"),
      removeConnection: unexpected("RefreshScheduler.removeConnection"),
    },
    hallData: { invalidateConnection: unexpected("HallDataService.invalidateConnection") },
    audit: { write: unexpected("AuditLog.write") },
    secrets: {
      resolve: unexpected("SecretResolver.resolve"),
      resolveAll: unexpected("SecretResolver.resolveAll"),
    },
    credentialKey: undefined,
    settings,
    refreshInterval: 30_000,
    runtime,
  });

  /** The normalization of the reported Inventory with the definitions now in effect. */
  const normalizeNow = () =>
    normalize({
      raw: c.raw,
      topology: definitions.topology(connectionId),
      registry: c.registry,
      capabilitySet: c.capabilitySet,
      connectionId,
      receivedAt: c.receivedAt,
    });
  /** Puts the WorldState of an Inventory in the State_Sync stub. */
  const publish = (inventory: WorldState["inventory"]) => {
    const initial = createWorldState({
      connectionId,
      settings,
      capabilitySet: c.capabilitySet,
      refreshInterval: 30_000,
    });
    world.state = recompute({ ...initial, inventory, fullRefreshApplied: true }, time.now());
  };
  return { service, definitions, storage, normalizeNow, publish };
}

interface Seen {
  withEntries: number;
  withSuperseded: number;
  withSupersededMembership: number;
  withRetired: number;
  withOtherHall: number;
}

/** Each case normalizes twice, maps one Layout, and opens one in-memory SQLite database. */
const TEST_TIMEOUT_MS = 120_000;

describe("Property 4: Topology export applies back to the same Inventory", () => {
  it(
    "applying the Topology_Definition exported from a Data_Hall gives the Inventory at export time",
    () => {
      const seen: Seen = {
        withEntries: 0,
        withSuperseded: 0,
        withSupersededMembership: 0,
        withRetired: 0,
        withOtherHall: 0,
      };
      fc.assert(
        fc.property(arbCase, (c) => {
          const h = setUp(c);
          try {
            const { connectionId, regionName } = c.declared;
            const atExport = h.normalizeNow();
            h.publish(atExport.inventory);

            // Req 5.18: the export names the Data_Hall and holds every declared entry in effect,
            // superseded ones included, and no entry of an undeclared kind.
            const exported = h.service.exportTopology(connectionId, regionName);
            if (!exported.ok) throw new Error(`the export failed: ${JSON.stringify(exported)}`);
            expect(parseTopologyDefinitionFile(exported.value, c.declarations)).toEqual({
              ok: true,
              definition: c.declared,
            });

            // Req 5.19: the export passes the upload checks and, applied to the same Data_Hall,
            // gives the Inventory at export time.
            const upload = h.service.uploadTopology(exported.value, SESSION);
            if (!upload.valid) throw new Error(`the upload failed: ${JSON.stringify(upload)}`);
            const uploaded = h.definitions.get(upload.token, SESSION);
            if (uploaded === undefined) throw new Error("the uploaded definition is not waiting");
            h.definitions.apply(uploaded);
            const after = h.normalizeNow();
            expect(after.inventory).toEqual(atExport.inventory);
            expect(after.superseded).toEqual(atExport.superseded);

            const { declared } = c;
            const entryCount =
              declared.entities.length +
              declared.components.length +
              declared.links.length +
              declared.memberships.length;
            if (entryCount > 0) seen.withEntries += 1;
            if (atExport.superseded.length > 0) seen.withSuperseded += 1;
            if (atExport.superseded.some((item) => item.category === "membership")) {
              seen.withSupersededMembership += 1;
            }
            if (c.retired) seen.withRetired += 1;
            if (c.other !== undefined) seen.withOtherHall += 1;
          } finally {
            h.storage.close();
          }
        }),
        { numRuns: 100 },
      );

      expect(seen.withEntries, "cases with exported entries").toBeGreaterThan(0);
      expect(seen.withSuperseded, "cases with superseded entries").toBeGreaterThan(0);
      expect(seen.withSupersededMembership, "cases with a superseded membership").toBeGreaterThan(
        0,
      );
      expect(seen.withRetired, "cases with entries of undeclared kinds").toBeGreaterThan(0);
      expect(seen.withOtherHall, "cases with another Data_Hall's definition").toBeGreaterThan(0);
    },
    TEST_TIMEOUT_MS,
  );
});
