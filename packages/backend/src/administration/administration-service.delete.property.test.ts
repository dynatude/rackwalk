// Property 9 of the administration design (task 10.7): deleting a Cloud_Connection removes exactly
// its own state. Over `arbAdminStoreState`, the stores of several saved and Backend_Configuration
// Cloud_Connections are filled through the real SavedConnectionStore, DefinitionStore, and an
// in-memory SQLite `Storage`; the running components (Inventory_Service, State_Sync,
// Search_Service, scheduler, HallDataService, Audit_Log) are stubs that record what they are told.
// After `AdministrationService.delete` of one saved Cloud_Connection, no saved row, ciphertext,
// stored Layout, uploaded definition, or applied definition names it or any of its Data_Halls, in
// memory or after the stores are opened again, and every such item of every other Cloud_Connection
// is unchanged.
import { randomBytes, randomUUID } from "node:crypto";
import type {
  CloudConnection,
  ConnectionId,
  LayoutDefinition,
  SecretReference,
  TopologyDefinitionFile,
} from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import {
  type AdminStoreConnection,
  type AdminStoreState,
  arbAdminStoreState,
  deleteTargetOf,
} from "../../test/support/arb/admin.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import type { AuditEntryId } from "../audit/audit-entry.js";
import type { AuditWriteResult } from "../audit/audit-log.js";
import type { SessionKey } from "../auth/session-store.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
import { computeExtension } from "../extensions/compute.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { type AdminActor, AdministrationService } from "./administration-service.js";
import { type Definition, DefinitionStore, type UploadToken } from "./definition-store.js";
import { SavedConnectionStore } from "./saved-connection-store.js";

const ACTOR: AdminActor = {
  user: { issuer: "https://idp.test.invalid", subject: "admin-1", displayName: "Ada" },
  role: "Administrator",
  clientIp: "192.0.2.10",
};
const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };

const loaded = validateConfig(
  withAccessAndAudit({
    cloudConnections: [
      {
        id: "configured-template",
        name: "Configured",
        adapterType: "simulated",
        simulated: {
          seed: 1,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 1,
        },
      },
    ],
  }),
  [computeExtension],
  { plainHttpForTests: true },
);
if (!loaded.ok) throw new Error(startupFaultReport(loaded.faults));
const CONFIG = loaded.config;
const TEMPLATE = CONFIG.cloudConnections[0] as CloudConnection;
const SETTINGS = {
  registry: CONFIG.registry,
  layoutOptions: resolveLayoutOptions({
    registry: CONFIG.registry,
    config: CONFIG.parsed,
    layoutDefinition: null,
  }),
  layoutDefinitions: [],
  configuredRules: CONFIG.parsed.healthRules,
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const sessionOf = (uploader: number) => `session-${uploader}` as SessionKey;

interface UploadRecord {
  readonly connectionId: ConnectionId;
  readonly token: UploadToken;
  readonly session: SessionKey;
  readonly item: Definition;
}

/** The identifiers that each stub of a running component was told to remove or invalidate. */
interface Calls {
  readonly inventoryRemove: ConnectionId[];
  readonly schedulerRemove: ConnectionId[];
  readonly searchRemove: ConnectionId[];
  readonly syncRemove: ConnectionId[];
  readonly hallDataInvalidate: ConnectionId[];
}

function unexpected(name: string): () => never {
  return () => {
    throw new Error(`A delete does not call ${name}.`);
  };
}

/** Fills the stores with the state and builds the service over stub running components. */
function setUp(state: AdminStoreState) {
  const { runtime, time } = fakeAdapterRuntime(1_000_000);
  const storage = SqliteStorage.open(":memory:");
  cleanups.push(() => storage.close());
  const key = randomBytes(32);
  const store = new SavedConnectionStore({ storage, clock: time });
  const definitions = new DefinitionStore({ storage, clock: time });
  const uploads: UploadRecord[] = [];

  for (const connection of state.connections) {
    if (connection.saved !== undefined) {
      const saved = store.save(
        connection.id,
        connection.saved.settings,
        connection.saved.secrets,
        key,
      );
      if (!saved.ok) throw new Error(`the saved Cloud_Connection did not save: ${saved.reason}`);
    } else {
      store.recordUsed([connection.id]);
    }
    for (const hall of connection.storedLayouts) storage.saveLayout(hall);
    for (const definition of connection.appliedLayoutDefinitions) {
      definitions.apply({ kind: "layout", definition });
    }
    for (const definition of connection.appliedTopologyDefinitions) {
      definitions.apply({ kind: "topology", definition: topologyFile(definition) });
    }
    for (const { uploader, definition } of connection.uploadedLayoutDefinitions) {
      const item: Definition = { kind: "layout", definition };
      const session = sessionOf(uploader);
      uploads.push({
        connectionId: connection.id,
        token: definitions.upload(item, session),
        session,
        item,
      });
    }
    for (const { uploader, definition } of connection.uploadedTopologyDefinitions) {
      const item: Definition = { kind: "topology", definition: topologyFile(definition) };
      const session = sessionOf(uploader);
      uploads.push({
        connectionId: connection.id,
        token: definitions.upload(item, session),
        session,
        item,
      });
    }
  }

  const calls: Calls = {
    inventoryRemove: [],
    schedulerRemove: [],
    searchRemove: [],
    syncRemove: [],
    hallDataInvalidate: [],
  };
  const configured: CloudConnection[] = state.connections
    .filter((connection) => connection.origin === "configured")
    .map((connection) => ({ ...TEMPLATE, id: connection.id, name: `Configured ${connection.id}` }));

  const service = new AdministrationService({
    registry: CONFIG.registry,
    configured,
    store,
    definitions,
    storage,
    inventory: {
      register: unexpected("InventoryService.register"),
      remove: (id: ConnectionId) => {
        calls.inventoryRemove.push(id);
        return true;
      },
      connection: () => undefined,
      tick: unexpected("InventoryService.tick"),
      recordedProblems: () => [],
    },
    sync: {
      state: () => undefined,
      addConnection: unexpected("StateSync.addConnection"),
      removeConnection: (id: ConnectionId) => {
        calls.syncRemove.push(id);
      },
      renameConnection: unexpected("StateSync.renameConnection"),
      applyFullRefresh: unexpected("StateSync.applyFullRefresh"),
      updateStatus: unexpected("StateSync.updateStatus"),
      applyDefinitions: () => undefined,
      recordedProblems: () => [],
    },
    search: {
      load: unexpected("SearchService.load"),
      removeConnection: (id: ConnectionId) => {
        calls.searchRemove.push(id);
      },
    },
    scheduler: {
      addConnection: unexpected("RefreshScheduler.addConnection"),
      replaceConnection: unexpected("RefreshScheduler.replaceConnection"),
      removeConnection: (id: ConnectionId) => {
        calls.schedulerRemove.push(id);
      },
    },
    hallData: {
      invalidateConnection: (id: ConnectionId) => {
        calls.hallDataInvalidate.push(id);
      },
    },
    audit: {
      write: async (): Promise<AuditWriteResult> => ({
        ok: true,
        id: randomUUID() as AuditEntryId,
      }),
    },
    secrets: {
      resolve: unexpected("SecretResolver.resolve"),
      resolveAll: unexpected("SecretResolver.resolveAll"),
    },
    credentialKey: KEY_REFERENCE,
    settings: SETTINGS,
    refreshInterval: CONFIG.refreshInterval,
    runtime,
  });
  return { service, storage, store, definitions, uploads, calls, time };
}

function topologyFile(
  definition: AdminStoreConnection["appliedTopologyDefinitions"][number],
): TopologyDefinitionFile {
  return definition as unknown as TopologyDefinitionFile;
}

/** Everything that the stores hold for one Cloud_Connection, as plain data. */
function snapshot(
  connection: AdminStoreConnection,
  h: Pick<ReturnType<typeof setUp>, "storage" | "store" | "uploads">,
  definitions: DefinitionStore,
) {
  const id = connection.id;
  const applied = connection.regionNames.map((region) => ({
    region,
    layout: definitions.applied("layout", id, region) as LayoutDefinition | undefined,
    topology: definitions.applied("topology", id, region),
  }));
  return {
    view: h.store.get(id)?.view,
    credentials: h.storage.loadCredentials(id),
    layouts: h.storage.loadLayouts().dataHalls.filter((hall) => hall.connectionId === id),
    applied,
    layoutDefinitions: definitions.layoutDefinitions(id),
    topology: definitions.topology(id),
    uploads: h.uploads
      .filter((upload) => upload.connectionId === id)
      .map((upload) => definitions.get(upload.token, upload.session)),
  };
}

describe("Property 9: Deleting a Cloud_Connection removes exactly its own state", () => {
  it("leaves nothing that names the deleted Cloud_Connection and changes no other one", async () => {
    // **Validates: Requirements 1.6**
    await fc.assert(
      fc.asyncProperty(arbAdminStoreState(), async (state) => {
        const h = setUp(state);
        const target = deleteTargetOf(state);
        const others = state.connections.filter((connection) => connection.id !== target.id);
        const before = new Map(
          others.map((connection) => [connection.id, snapshot(connection, h, h.definitions)]),
        );

        const result = await h.service.delete(target.id, ACTOR);
        expect(result).toEqual({ ok: true, value: undefined });

        // Nothing names the deleted Cloud_Connection or one of its Data_Halls.
        expect(h.store.get(target.id)).toBeUndefined();
        expect(h.store.isUsed(target.id)).toBe(true);
        expect(h.storage.loadCredentials(target.id)).toEqual([]);
        const layouts = h.storage.loadLayouts();
        expect(layouts.dataHalls.filter((hall) => hall.connectionId === target.id)).toEqual([]);
        expect(layouts.problems.filter((p) => p.connectionId === target.id)).toEqual([]);
        const reopened = new DefinitionStore({ storage: h.storage, clock: h.time });
        for (const definitions of [h.definitions, reopened]) {
          for (const region of target.regionNames) {
            expect(definitions.applied("layout", target.id, region)).toBeUndefined();
            expect(definitions.applied("topology", target.id, region)).toBeUndefined();
          }
          expect(definitions.layoutDefinitions(target.id)).toEqual([]);
          expect(definitions.topology(target.id)).toEqual([]);
          expect(definitions.problems().filter((p) => p.connectionId === target.id)).toEqual([]);
        }
        for (const upload of h.uploads.filter((u) => u.connectionId === target.id)) {
          expect(h.definitions.get(upload.token, upload.session)).toBeUndefined();
        }

        // Every other Cloud_Connection keeps all it had, in memory and in SQLite.
        for (const connection of others) {
          const was = before.get(connection.id);
          expect(snapshot(connection, h, h.definitions)).toEqual(was);
          const { uploads: _uploads, ...durable } = snapshot(connection, h, reopened);
          const { uploads: _before, ...durableBefore } = was ?? { uploads: [] };
          expect(durable).toEqual(durableBefore);
        }
        for (const upload of h.uploads.filter((u) => u.connectionId !== target.id)) {
          expect(h.definitions.get(upload.token, upload.session)).toEqual(upload.item);
        }

        // The running components were told about the deleted Cloud_Connection only.
        expect(h.calls).toEqual({
          inventoryRemove: [target.id],
          schedulerRemove: [target.id],
          searchRemove: [target.id],
          syncRemove: [target.id],
          hallDataInvalidate: [target.id],
        });
      }),
      { numRuns: 100 },
    );
  });
});
