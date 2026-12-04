// Cloud_Connection management of the AdministrationService (task 10.1) over the real components:
// SQLite storage in memory, the SavedConnectionStore and DefinitionStore, the Inventory_Service with
// the Simulated_Adapter, the State_Sync, the Search_Service, the HallDataService, the refresh
// scheduler, and the AuditLog over a MemoryAuditOutput, all on fake time.
import { randomBytes } from "node:crypto";
import {
  COMPUTE_KINDS,
  type ConnectionId,
  type ConnectionKindsConfig,
  type LayoutDefinition,
  type SecretReference,
} from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import { type AdapterConstructors, simulatedAdapterConstructor } from "../adapters/factory.js";
import { createAuditLog } from "../audit/audit-log.js";
import { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import { ConnectionDraftStore } from "../auth/cloud-identity/drafts.js";
import { CloudIdentityVault } from "../auth/cloud-identity/vault.js";
import type { SessionKey, UserId } from "../auth/session-store.js";
import { SecretResolver } from "../config/secrets.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
import { computeExtension } from "../extensions/compute.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { InventoryService } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SearchService } from "../search/search-service.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { RefreshScheduler } from "../sync/scheduler.js";
import { StateSync, type StateSyncEmission } from "../sync/state-sync.js";
import {
  type AdminActor,
  AdministrationService,
  AUTHENTICATION_TIMEOUT_MS,
  PROVIDER_TIMEOUT_ERROR,
} from "./administration-service.js";
import { DefinitionStore, UPLOAD_TIME_TO_LIVE_MS } from "./definition-store.js";
import { SavedConnectionStore } from "./saved-connection-store.js";
import { SavedSecretResolver } from "./saved-secret-resolver.js";

const CONFIGURED = "configured-lab" as ConnectionId;
const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };
const KEY = randomBytes(32).toString("base64");
const SECRET = "simulated-secret-value-42";
const ACTOR: AdminActor = {
  user: { issuer: "https://idp.test.invalid", subject: "admin-1", displayName: "Ada" },
  role: "Administrator",
  clientIp: "192.0.2.10",
};
const SIMULATED = {
  seed: 7,
  regionCount: 2,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 2,
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const SESSION = "session-a" as SessionKey;
const OTHER_SESSION = "session-b" as SessionKey;

/** The Storage methods that write. */
const STORAGE_WRITES = [
  "saveLayout",
  "deleteLayout",
  "saveConnection",
  "deleteConnection",
  "saveCredential",
  "deleteCredential",
  "recordUsedConnectionIds",
  "saveAppliedDefinition",
  "deleteAppliedDefinition",
] as const;
type StorageWrite = (typeof STORAGE_WRITES)[number];

/** Runs `around` in place of each call of one Storage method until the returned undo is called. */
function intercept(
  storage: SqliteStorage,
  method: StorageWrite,
  around: (call: () => unknown) => unknown,
): () => void {
  const target = storage as unknown as Record<string, (...args: unknown[]) => unknown>;
  const original = target[method];
  if (original === undefined) throw new Error(`Storage has no method ${method}`);
  target[method] = (...args: unknown[]) => around(() => original.apply(storage, args));
  return () => {
    target[method] = original;
  };
}

class StorageDown extends Error {
  override readonly name = "StorageDown";
}

/**
 * An `aws` adapter type for the tests that save an AWS Cloud_Connection: the Simulated_Adapter
 * under the AWS Cloud_Connection, so nothing contacts AWS.
 */
/** The Simulated_Adapter under an AWS or Azure Cloud_Connection, so nothing contacts the cloud. */
const simulatedUnder: NonNullable<AdapterConstructors["aws"]> = (connection, context) =>
  simulatedAdapterConstructor(
    {
      ...connection,
      simSettings: {
        seed: 3,
        hideHosts: false,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 1,
        extensionCounts: {},
      },
    },
    context,
  );
/** ws and zure adapter types over the Simulated_Adapter. */
const FAKE_CLOUDS: AdapterConstructors = {
  simulated: simulatedAdapterConstructor,
  aws: simulatedUnder,
  azure: simulatedUnder,
};
const FAKE_AWS: AdapterConstructors = {
  simulated: simulatedAdapterConstructor,
  aws: (connection, context) =>
    simulatedAdapterConstructor(
      {
        ...connection,
        simSettings: {
          seed: 3,
          hideHosts: false,
          regionCount: 1,
          availabilityZonesPerRegion: 1,
          hostsPerAvailabilityZone: 1,
          vmsPerAvailabilityZone: 1,
          extensionCounts: {},
        },
      },
      context,
    ),
};

async function harness(
  options: {
    constructors?: AdapterConstructors;
    inventoryConstructors?: AdapterConstructors;
    connectionKinds?: ConnectionKindsConfig;
    deploymentExternalId?: () => string;
  } = {},
) {
  const loaded = validateConfig(
    withAccessAndAudit({
      cloudConnections: [
        { id: CONFIGURED, name: "Configured", adapterType: "simulated", simulated: SIMULATED },
      ],
    }),
    [computeExtension],
    { plainHttpForTests: true },
  );
  if (!loaded.ok) throw new Error(startupFaultReport(loaded.faults));
  const config = loaded.config;
  const { runtime, time } = fakeAdapterRuntime(1_000_000);
  const storage = SqliteStorage.open(":memory:");
  cleanups.push(() => storage.close());
  const secrets = new SavedSecretResolver({
    base: new SecretResolver({ env: { RACKWALK_CREDENTIAL_KEY: KEY } }),
    storage,
    credentialKey: KEY_REFERENCE,
  });
  const store = new SavedConnectionStore({ storage, clock: time });
  const definitions = new DefinitionStore({ storage, clock: time });
  const inventory = new InventoryService({
    registry: config.registry,
    runtime,
    secrets,
    topology: (id) => definitions.topology(id),
    ...(options.inventoryConstructors !== undefined
      ? { constructors: options.inventoryConstructors }
      : {}),
  });
  const registration = await inventory.load(config.cloudConnections);
  if (!registration.ok) throw new Error("the configured Cloud_Connection did not load");
  const emissions: StateSyncEmission[] = [];
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage,
    sink: (emission) => emissions.push(emission),
    layoutDefinitions: (id) => definitions.layoutDefinitions(id),
  });
  cleanups.push(() => sync.close());
  const search = new SearchService(config.registry);
  const hallData = new HallDataService({ source: sync, registry: config.registry });
  const scheduler = new RefreshScheduler({
    inventory,
    sync,
    clock: time,
    timers: time,
    connections: [],
  });
  const output = new MemoryAuditOutput();
  await output.open();
  const audit = createAuditLog({ output, clock: time });
  const drafts = new ConnectionDraftStore({ clock: time, timers: time, flowFor: () => undefined });
  const vault = new CloudIdentityVault({
    clock: time,
    timers: time,
    connections: () => [],
    flowFor: () => undefined,
  });
  const settings = {
    registry: config.registry,
    layoutOptions: resolveLayoutOptions({
      registry: config.registry,
      config: config.parsed,
      layoutDefinition: null,
    }),
    layoutDefinitions: [],
    configuredRules: config.parsed.healthRules,
  };
  const service = new AdministrationService({
    registry: config.registry,
    configured: config.cloudConnections,
    store,
    definitions,
    storage,
    inventory,
    sync,
    search,
    scheduler,
    hallData,
    audit,
    secrets,
    credentialKey: KEY_REFERENCE,
    settings,
    refreshInterval: config.refreshInterval,
    runtime,
    ...(options.constructors !== undefined ? { constructors: options.constructors } : {}),
    ...(options.connectionKinds !== undefined ? { connectionKinds: options.connectionKinds } : {}),
    ...(options.deploymentExternalId !== undefined
      ? { deploymentExternalId: options.deploymentExternalId }
      : {}),
    drafts,
    vault,
    publicUrl: "https://rackwalk.example.com/",
  });
  return {
    service,
    store,
    storage,
    definitions,
    inventory,
    sync,
    emissions,
    output,
    time,
    drafts,
    vault,
  };
}

type Harness = Awaited<ReturnType<typeof harness>>;

/** Creates the saved Cloud_Connection, waits for its first refresh, and gives its Regions. */
async function saved(h: Harness): Promise<{ id: ConnectionId; regions: string[] }> {
  const created = await h.service.create(request(), ACTOR);
  if (!created.ok) throw new Error(`the create failed: ${created.error.message}`);
  await h.service.idle();
  const id = created.value.connection.id;
  const regions = (h.sync.state(id)?.layout.dataHalls ?? []).map((hall) => hall.regionName);
  if (regions.length !== 2) throw new Error("the saved Cloud_Connection has not 2 Data_Halls");
  return { id, regions };
}

/** The exported Layout_Definition file of a Data_Hall. */
function exported(h: Harness, id: ConnectionId, regionName: string): string {
  const file = h.service.exportLayout(id, regionName);
  if (!file.ok) throw new Error(`the export failed: ${file.error.message}`);
  return file.value;
}

/** Uploads a file that must be valid and gives its token. */
function uploaded(h: Harness, file: string, session = SESSION): string {
  const result = h.service.uploadLayout(file, session);
  if (!result.valid) throw new Error(`the upload failed: ${JSON.stringify(result.errors)}`);
  return result.token;
}

const request = (extra: object = {}) => ({
  adapterType: "simulated",
  name: "Saved lab",
  simulated: SIMULATED,
  credentials: { token: SECRET },
  ...extra,
});

describe("AdministrationService Cloud_Connection management", () => {
  it("creates a Cloud_Connection that reaches the running components, with no credential value shown", async () => {
    const h = await harness();
    const created = await h.service.create(request(), ACTOR);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    const { connection, authentication } = created.value;
    expect(authentication).toEqual({ ok: true });
    expect(connection).toMatchObject({ name: "Saved lab", credentialNames: ["token"] });
    expect(connection.id).toMatch(/^[0-9a-f-]{36}$/);

    await h.service.idle();
    expect(h.store.get(connection.id)?.view.name).toBe("Saved lab");
    expect(h.storage.loadCredentials(connection.id).map((row) => row.setting)).toEqual(["token"]);
    expect(h.inventory.connection(connection.id)?.availability.unavailable).toBe(false);
    expect(h.sync.state(connection.id)?.layout.dataHalls).toHaveLength(2);
    expect(h.service.connections().map((view) => [view.id, view.definedInConfiguration])).toEqual([
      [CONFIGURED, true],
      [connection.id, false],
    ]);
    expect(JSON.stringify(h.service.connections())).not.toContain(SECRET);
    expect(h.output.entries).toMatchObject([
      { eventType: "cloud-connection-created", outcome: "Accepted" },
    ]);
    expect(h.output.lines.join("")).not.toContain(SECRET);
  });

  it("changes the name and keeps the stored credential; rejects changes of a configured one", async () => {
    const h = await harness();
    const created = await h.service.create(request(), ACTOR);
    if (!created.ok) throw new Error("create failed");
    const id = created.value.connection.id;
    await h.service.idle();
    const ciphertexts = h.storage.loadCredentials(id);

    const changed = await h.service.change(
      id,
      { adapterType: "simulated", name: "Renamed" },
      ACTOR,
    );
    expect(changed.ok && changed.value.connection).toMatchObject({
      name: "Renamed",
      credentialNames: ["token"],
    });
    expect(h.store.get(id)?.view.name).toBe("Renamed");
    expect(h.storage.loadCredentials(id)).toEqual(ciphertexts);
    expect(h.sync.state(id)?.connectionName).toBe("Renamed");
    const renames = h.emissions.filter(({ step }) => step === "rename");
    expect(renames).toHaveLength(1);

    const configured = await h.service.change(CONFIGURED, { adapterType: "simulated" }, ACTOR);
    expect(configured).toMatchObject({ ok: false, error: { kind: "defined-in-configuration" } });
    const deleted = await h.service.delete(CONFIGURED, ACTOR);
    expect(deleted).toMatchObject({ ok: false, error: { kind: "defined-in-configuration" } });
  });

  it("deletes a Cloud_Connection and takes its Data_Halls off the Data_Hall list", async () => {
    const h = await harness();
    const created = await h.service.create(request(), ACTOR);
    if (!created.ok) throw new Error("create failed");
    const id = created.value.connection.id;
    await h.service.idle();

    expect(await h.service.delete(id, ACTOR)).toEqual({ ok: true, value: undefined });
    expect(h.store.get(id)).toBeUndefined();
    expect(h.storage.loadCredentials(id)).toEqual([]);
    expect(h.inventory.connection(id)).toBeUndefined();
    expect(h.sync.state(id)).toBeUndefined();
    expect(h.storage.loadLayouts().dataHalls.filter((hall) => hall.connectionId === id)).toEqual(
      [],
    );
    const removal = h.emissions.find(({ step }) => step === "removal");
    const list = removal?.update.parts.find((part) => part.kind === "data-hall-list");
    expect(list?.kind === "data-hall-list" && list.removed).toHaveLength(2);
  });

  it("rejects an out-of-range setting and a failed Audit_Log write without changing anything", async () => {
    const h = await harness();
    const outOfRange = await h.service.create(
      request({ simulated: { ...SIMULATED, faultRate: 1_001 } }),
      ACTOR,
    );
    expect(outOfRange).toMatchObject({ ok: false, error: { kind: "invalid-request" } });
    if (!outOfRange.ok && outOfRange.error.kind === "invalid-request") {
      expect(outOfRange.error.issues[0]?.path).toEqual(["simulated", "faultRate"]);
    }

    h.output.rejectNextWrites(1);
    const unaudited = await h.service.create(request(), ACTOR);
    expect(unaudited).toMatchObject({ ok: false, error: { kind: "audit-unavailable" } });
    expect(h.store.load().connections).toEqual([]);
    expect([...h.inventory.connections.keys()]).toEqual([CONFIGURED]);
  });

  it("saves an AWS Activity_Interval, keeps it where a change omits it, and refuses one outside its values (hall-polish Req 26.1, 26.2)", async () => {
    const h = await harness({ constructors: FAKE_AWS, inventoryConstructors: FAKE_AWS });
    const created = await h.service.create(
      {
        adapterType: "aws",
        name: "Cloud AWS",
        credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: SECRET },
        cloudSignIn: {
          options: {
            region: "eu-west-1",
            issuerUrl: "https://example.awsapps.com/start",
            accountId: "123456789012",
          },
        },
        activityIntervalSeconds: 600,
      },
      ACTOR,
    );
    if (!created.ok) throw new Error(`the create failed: ${created.error.message}`);
    const id = created.value.connection.id;
    await h.service.idle();
    expect(created.value.connection.activityIntervalSeconds).toBe(600);
    expect(h.store.get(id)?.connection.activityInterval).toBe(600_000);

    const renamed = await h.service.change(id, { adapterType: "aws", name: "Renamed" }, ACTOR);
    expect(renamed.ok).toBe(true);
    await h.service.idle();
    expect(h.store.get(id)?.connection.activityInterval).toBe(600_000);

    const refused = await h.service.change(
      id,
      { adapterType: "aws", activityIntervalSeconds: 120 },
      ACTOR,
    );
    expect(refused).toMatchObject({ ok: false, error: { kind: "invalid-request" } });
    if (!refused.ok && refused.error.kind === "invalid-request") {
      expect(refused.error.issues).toEqual([
        {
          path: ["activityIntervalSeconds"],
          message:
            'The Cloud_Connection "Renamed": Activity_Interval must be 0 or a whole number from 300 to 3,600 seconds',
        },
      ]);
    }
    expect(h.store.get(id)?.view.activityIntervalSeconds).toBe(600);

    const off = await h.service.change(
      id,
      { adapterType: "aws", activityIntervalSeconds: 0 },
      ACTOR,
    );
    expect(off.ok).toBe(true);
    await h.service.idle();
    expect(h.store.get(id)?.connection.activityInterval).toBe(0);
  });

  it("refuses a simulated Activity_Interval outside its values, naming the Cloud_Connection (hall-polish Req 26.2)", async () => {
    const h = await harness();
    const refused = await h.service.create(
      request({ simulated: { ...SIMULATED, activityIntervalSeconds: 5 } }),
      ACTOR,
    );
    expect(refused).toMatchObject({ ok: false, error: { kind: "invalid-request" } });
    if (!refused.ok && refused.error.kind === "invalid-request") {
      expect(refused.error.issues).toEqual([
        {
          path: ["simulated", "activityIntervalSeconds"],
          message:
            'The Cloud_Connection "Saved lab": Activity_Interval must be 0 or a whole number from 10 to 3,600 seconds',
        },
      ]);
    }
    expect(h.store.load().connections).toEqual([]);

    // A saved simulated Activity_Interval survives the stored row (hall-polish Req 26.1).
    const created = await h.service.create(
      request({ simulated: { ...SIMULATED, activityIntervalSeconds: 0 } }),
      ACTOR,
    );
    if (!created.ok) throw new Error(`the create failed: ${created.error.message}`);
    await h.service.idle();
    expect(h.store.get(created.value.connection.id)?.connection.simSettings?.activityInterval).toBe(
      0,
    );
  });

  it("tests new values and an existing Cloud_Connection without saving anything", async () => {
    const h = await harness();
    expect(await h.service.test({ values: request() })).toEqual({ ok: true, value: { ok: true } });
    const failing = await h.service.test({
      connectionId: CONFIGURED,
      values: {
        adapterType: "simulated",
        simulated: {
          ...SIMULATED,
          authenticationFailurePeriod: { startSeconds: 0, lengthSeconds: 60 },
        },
      },
    });
    expect(failing.ok && failing.value.ok).toBe(false);
    expect(h.store.load().connections).toEqual([]);
    expect(h.output.lines).toEqual([]);
  });
});

/** What the stores and the running components hold for a Cloud_Connection. */
function stores(h: Harness, id: ConnectionId) {
  return {
    saved: h.store.load(),
    credentials: h.storage.loadCredentials(id),
    layouts: h.storage.loadLayouts(),
    layoutDefinitions: h.definitions.layoutDefinitions(id),
    topology: h.definitions.topology(id),
    running: [...h.inventory.connections.keys()],
    name: h.sync.state(id)?.connectionName,
  };
}

const eventTypes = (h: Harness) =>
  (h.output.entries as { eventType: string }[]).map((entry) => entry.eventType);

describe("AdministrationService authentication, Audit_Log order, and rollback", () => {
  it("reports the provider-timeout error when the authentication takes longer than 30 seconds", async () => {
    const slow: AdapterConstructors = {
      simulated: (connection, context) => {
        const adapter = simulatedAdapterConstructor(connection, context);
        adapter.authenticate = () => new Promise(() => {});
        return adapter;
      },
    };
    const h = await harness({ constructors: slow });
    let settled = false;
    const pending = h.service.test({ values: request() }).finally(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    h.time.advance(AUTHENTICATION_TIMEOUT_MS - 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    h.time.advance(1);
    expect(await pending).toEqual({
      ok: true,
      value: { ok: false, providerError: PROVIDER_TIMEOUT_ERROR },
    });
  });

  it("writes each Audit_Entry before any store write of its change", async () => {
    const h = await harness();
    const writes: { method: StorageWrite; audited: number }[] = [];
    for (const method of STORAGE_WRITES) {
      intercept(h.storage, method, (call) => {
        writes.push({ method, audited: h.output.lines.length });
        return call();
      });
    }
    const madeAfter = (entries: number) => {
      const made = writes.splice(0);
      expect(made.length).toBeGreaterThan(0);
      expect(made.filter((write) => write.audited < entries)).toEqual([]);
    };

    const { id, regions } = await saved(h);
    madeAfter(1);
    await h.service.change(id, { adapterType: "simulated", name: "Renamed" }, ACTOR);
    await h.service.idle();
    madeAfter(2);
    const [region] = regions as [string];
    const token = uploaded(h, exported(h, id, region));
    expect((await h.service.applyLayout(token, SESSION, ACTOR)).ok).toBe(true);
    madeAfter(3);
    expect((await h.service.delete(id, ACTOR)).ok).toBe(true);
    madeAfter(4);
    expect(eventTypes(h)).toEqual([
      "cloud-connection-created",
      "cloud-connection-changed",
      "layout-definition-applied",
      "cloud-connection-deleted",
    ]);
  });

  it("leaves every store as before when the Audit_Log write fails", async () => {
    const h = await harness();
    const { id, regions } = await saved(h);
    const [region] = regions as [string];
    const token = uploaded(h, exported(h, id, region));
    const before = stores(h, id);
    const unavailable = { ok: false, error: { kind: "audit-unavailable" } };

    h.output.rejectNextWrites(1);
    expect(
      await h.service.change(
        id,
        { adapterType: "simulated", name: "Renamed", credentials: { token: "other" } },
        ACTOR,
      ),
    ).toMatchObject(unavailable);
    h.output.rejectNextWrites(1);
    expect(await h.service.delete(id, ACTOR)).toMatchObject(unavailable);
    h.output.rejectNextWrites(1);
    expect(await h.service.applyLayout(token, SESSION, ACTOR)).toMatchObject(unavailable);

    expect(stores(h, id)).toEqual(before);
    expect(eventTypes(h)).toEqual(["cloud-connection-created"]);
  });

  it.each(["saveConnection", "saveCredential"] as const)(
    "writes the -failed Audit_Entry and keeps no Cloud_Connection when %s fails after the Audit_Entry",
    async (method) => {
      const h = await harness();
      const restore = intercept(h.storage, method, () => {
        throw new StorageDown("disk full");
      });
      const created = await h.service.create(request(), ACTOR);
      restore();
      expect(created).toMatchObject({ ok: false, error: { kind: "change-failed" } });
      expect(h.store.load().connections).toEqual([]);
      expect([...h.inventory.connections.keys()]).toEqual([CONFIGURED]);
      expect(h.output.entries).toMatchObject([
        { eventType: "cloud-connection-created", outcome: "Accepted" },
        {
          eventType: "cloud-connection-create-failed",
          outcome: "Failed",
          reason: expect.stringContaining("StorageDown"),
        },
      ]);
      expect(h.output.lines.join("")).not.toContain("disk full");
    },
  );

  it("writes the -failed Audit_Entry when the apply of a Layout_Definition fails after the Audit_Entry", async () => {
    const h = await harness();
    const { id, regions } = await saved(h);
    const [region] = regions as [string];
    const token = uploaded(h, exported(h, id, region));
    const restore = intercept(h.storage, "saveAppliedDefinition", () => {
      throw new StorageDown();
    });
    const failed = await h.service.applyLayout(token, SESSION, ACTOR);
    restore();
    expect(failed).toMatchObject({ ok: false, error: { kind: "change-failed" } });
    expect(h.definitions.layoutDefinitions(id)).toEqual([]);
    expect(h.output.entries.slice(1)).toMatchObject([
      { eventType: "layout-definition-applied", outcome: "Accepted" },
      { eventType: "layout-definition-apply-failed", outcome: "Failed" },
    ]);
    // The upload still waits, so the same token applies once the store works again.
    expect(await h.service.applyLayout(token, SESSION, ACTOR)).toEqual({
      ok: true,
      value: undefined,
    });
  });
});

describe("AdministrationService Layout_Definitions", () => {
  it("reports every error of an uploaded file in one result and keeps nothing", async () => {
    const h = await harness();
    const { id, regions } = await saved(h);
    const [region] = regions as [string];
    const { hostServer, vmServer } = COMPUTE_KINDS;
    const file = JSON.stringify({
      connectionId: id,
      regionName: region,
      rows: [{ position: 1, availabilityZone: "zone-a" }],
      racks: [],
      entries: [
        {
          providerId: "host-1",
          equipmentKind: hostServer,
          rowPosition: 1,
          rackPosition: 1,
          firstSlot: 1,
        },
        {
          providerId: "vm-1",
          equipmentKind: vmServer,
          rowPosition: 1,
          rackPosition: 1,
          firstSlot: 2,
        },
      ],
    });
    const result = h.service.uploadLayout(file, SESSION);
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors.map((error) => error.path)).toEqual([
      ["entries", 0, "rackPosition"],
      ["entries", 1, "rackPosition"],
    ]);
    expect(h.definitions.layoutDefinitions(id)).toEqual([]);
  });

  it("answers an expired or another Session's token as not found and changes nothing", async () => {
    const h = await harness();
    const { id, regions } = await saved(h);
    const [region] = regions as [string];
    const notFound = { ok: false, error: { kind: "upload-not-found" } };

    const token = uploaded(h, exported(h, id, region));
    expect(await h.service.applyLayout(token, OTHER_SESSION, ACTOR)).toMatchObject(notFound);
    h.time.advance(UPLOAD_TIME_TO_LIVE_MS);
    expect(await h.service.applyLayout(token, SESSION, ACTOR)).toMatchObject(notFound);

    expect(h.definitions.layoutDefinitions(id)).toEqual([]);
    expect(eventTypes(h)).toEqual(["cloud-connection-created"]);
  });

  it("replaces only the definition of the Data_Hall that the applied file names", async () => {
    const h = await harness();
    const { id, regions } = await saved(h);
    const [first, second] = regions as [string, string];
    const fileOfFirst = exported(h, id, first);
    for (const region of [first, second]) {
      const token = uploaded(h, exported(h, id, region));
      expect((await h.service.applyLayout(token, SESSION, ACTOR)).ok).toBe(true);
    }
    const secondBefore = structuredClone(h.definitions.applied("layout", id, second));
    expect(secondBefore).toBeDefined();

    const changed = JSON.parse(fileOfFirst) as LayoutDefinition;
    changed.options = { ...changed.options, racksPerRow: 19 };
    const token = uploaded(h, JSON.stringify(changed));
    expect((await h.service.applyLayout(token, SESSION, ACTOR)).ok).toBe(true);

    expect(h.definitions.applied("layout", id, first)?.options?.racksPerRow).toBe(19);
    expect(h.definitions.applied("layout", id, second)).toEqual(secondBefore);
    expect(h.definitions.layoutDefinitions(id)).toHaveLength(2);
    expect(h.sync.state(id)?.settings.layoutDefinitions).toEqual(
      h.definitions.layoutDefinitions(id),
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Validation by Connection_Kind (keyless-connections task 14.1; design choices 3, 4, 10, 13)
// ---------------------------------------------------------------------------------------------

const AWS_ALWAYS_ON_SETUP = {
  aws: {
    rackwalkRoleArn: "arn:aws:iam::123456789012:role/rackwalk-backend",
    readerTemplateUrl: "https://bucket.s3.us-east-1.amazonaws.com/rackwalk-reader.template.json",
  },
} as ConnectionKindsConfig;
const ENTRA_APP_SETUP = {
  azure: {
    entraApp: {
      clientId: "00000000-0000-0000-0000-000000000000",
      clientSecret: { secretRef: { env: "RACKWALK_ENTRA_SECRET" } },
    },
  },
} as ConnectionKindsConfig;
const AWS_SIGN_IN = {
  options: {
    region: "eu-west-1",
    issuerUrl: "https://example.awsapps.com/start",
    accountId: "123456789012",
  },
};
const ROLE_ARN = "arn:aws:iam::123456789012:role/RackwalkReader";

/** The Administrator with the Session whose ConnectionDrafts a request may name. */
const SESSION_ACTOR: AdminActor = {
  ...ACTOR,
  session: { key: SESSION, userId: "admin-1-user" as UserId },
};

/** Opens an AWS Quick_Connect draft of SESSION and completes its `setup-aws` sign-in. */
function completedAwsDraft(h: Harness, token = "aws-identity-token"): string {
  const opened = h.service.createDraft(
    {
      adapterType: "aws",
      connectionKind: "quick-connect",
      name: "Quick",
      region: AWS_SIGN_IN.options.region,
      issuerUrl: AWS_SIGN_IN.options.issuerUrl,
    },
    SESSION,
  );
  if (!opened.ok) throw new Error(JSON.stringify(opened.error));
  h.drafts.complete(SESSION, opened.value.draftId, {
    kind: "setup",
    identity: {
      identityName: "ada@example.com",
      credentials: new CloudCredentials(token),
      renewable: false,
    },
    selection: { accountId: "123456789012", roleName: "ReadOnly" },
  });
  return opened.value.draftId;
}

/** The issues of an invalid request; fails the test where the request was not rejected so. */
function issuesOf(result: { ok: boolean; error?: unknown }): { path?: unknown; message: string }[] {
  const error = result.error as { kind?: string; issues?: { path?: unknown; message: string }[] };
  expect(error?.kind).toBe("invalid-request");
  return error.issues ?? [];
}

describe("AdministrationService validation by Connection_Kind", () => {
  it("saves an AWS Always_On Cloud_Connection with the roleArn as its only read credential", async () => {
    const h = await harness({
      constructors: FAKE_AWS,
      inventoryConstructors: FAKE_AWS,
      connectionKinds: AWS_ALWAYS_ON_SETUP,
    });
    const created = await h.service.create(
      {
        adapterType: "aws",
        connectionKind: "always-on",
        name: "Always on",
        credentials: { roleArn: ROLE_ARN },
        cloudSignIn: AWS_SIGN_IN,
      },
      ACTOR,
    );
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await h.service.idle();
    expect(created.value.connection).toMatchObject({
      connectionKind: "always-on",
      credentialNames: ["roleArn"],
    });
    expect(h.store.get(created.value.connection.id)?.connection.connectionKind).toBe("always-on");
  });

  it("refuses AWS Always_On where the deployment does not set it up, and Azure keyless kinds without the Rackwalk_Entra_App", async () => {
    const h = await harness();
    const aws = await h.service.create(
      {
        adapterType: "aws",
        connectionKind: "always-on",
        name: "Always on",
        credentials: { roleArn: ROLE_ARN },
        cloudSignIn: AWS_SIGN_IN,
      },
      ACTOR,
    );
    expect(aws.ok ? undefined : aws.error.kind).toBe("kind-not-offered");
    for (const connectionKind of ["quick-connect", "always-on"]) {
      const azure = await h.service.create(
        { adapterType: "azure", connectionKind, name: "Azure" },
        ACTOR,
      );
      expect(azure.ok ? undefined : azure.error.kind).toBe("kind-not-offered");
    }
    expect(h.store.load().connections).toEqual([]);
  });

  it("checks the roleArn of AWS Always_On and refuses an access key there", async () => {
    const h = await harness({ connectionKinds: AWS_ALWAYS_ON_SETUP });
    const badArn = await h.service.create(
      {
        adapterType: "aws",
        connectionKind: "always-on",
        name: "Always on",
        credentials: { roleArn: "arn:aws:iam::12345:user/someone" },
        cloudSignIn: AWS_SIGN_IN,
      },
      ACTOR,
    );
    expect(issuesOf(badArn).map((issue) => issue.path)).toEqual([["credentials", "roleArn"]]);
    const accessKey = await h.service.create(
      {
        adapterType: "aws",
        connectionKind: "always-on",
        name: "Always on",
        credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: SECRET },
        cloudSignIn: AWS_SIGN_IN,
      },
      ACTOR,
    );
    expect(issuesOf(accessKey).map((issue) => issue.path)).toEqual([
      ["credentials", "accessKeyId"],
      ["credentials", "secretAccessKey"],
      ["credentials", "roleArn"],
    ]);
  });

  it("demands a completed draft of AWS Quick_Connect, no key, and refuses a credential there", async () => {
    const h = await harness();
    const quick = await h.service.create(
      {
        adapterType: "aws",
        connectionKind: "quick-connect",
        name: "Quick",
        cloudSignIn: { options: { ...AWS_SIGN_IN.options, roleName: "ReadOnly" } },
      },
      SESSION_ACTOR,
    );
    expect(quick.ok ? undefined : quick.error.kind).toBe("draft-not-found");
    const draftId = completedAwsDraft(h);
    const withKey = await h.service.create(
      {
        adapterType: "aws",
        connectionKind: "quick-connect",
        draftId,
        credentials: { roleArn: ROLE_ARN },
      },
      SESSION_ACTOR,
    );
    expect(issuesOf(withKey).map((issue) => issue.path)).toEqual([["credentials", "roleArn"]]);
  });

  it("drops clientId from the Azure Cloud_Sign_In settings exactly where the Rackwalk_Entra_App is named", async () => {
    const body = {
      adapterType: "azure",
      credentials: {
        tenantId: "tenant",
        clientId: "client",
        clientSecret: SECRET,
        subscriptionId: "subscription",
      },
      cloudSignIn: { options: { tenantId: "tenant" } },
    };
    const withApp = await (await harness({ connectionKinds: ENTRA_APP_SETUP })).service.create(
      body,
      ACTOR,
    );
    expect(issuesOf(withApp).map((issue) => issue.path)).toEqual([["name"]]);
    const withoutApp = await (await harness()).service.create(body, ACTOR);
    expect(issuesOf(withoutApp).map((issue) => issue.path)).toEqual([
      ["name"],
      ["cloudSignIn", "options", "clientId"],
    ]);
  });

  it("needs the tenant and subscription of Azure Quick_Connect and Always_On", async () => {
    const h = await harness({ connectionKinds: ENTRA_APP_SETUP });
    // Azure Quick_Connect takes its tenant and subscription from its draft.
    const quick = await h.service.create(
      { adapterType: "azure", connectionKind: "quick-connect", name: "Quick" },
      ACTOR,
    );
    expect(quick.ok ? undefined : quick.error.kind).toBe("draft-not-found");
    const alwaysOn = await h.service.create(
      {
        adapterType: "azure",
        connectionKind: "always-on",
        name: "Always on",
        credentials: { tenantId: "tenant", clientSecret: SECRET },
        cloudSignIn: { options: { tenantId: "tenant" } },
      },
      ACTOR,
    );
    expect(issuesOf(alwaysOn).map((issue) => issue.path)).toEqual([
      ["credentials", "clientSecret"],
      ["credentials", "subscriptionId"],
    ]);
  });

  it("drops the stored credentials that a new Connection_Kind does not hold", async () => {
    const h = await harness({
      constructors: FAKE_AWS,
      inventoryConstructors: FAKE_AWS,
      connectionKinds: AWS_ALWAYS_ON_SETUP,
    });
    const created = await h.service.create(
      {
        adapterType: "aws",
        name: "Keyed",
        credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: SECRET },
        cloudSignIn: AWS_SIGN_IN,
      },
      ACTOR,
    );
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await h.service.idle();
    const id = created.value.connection.id;
    expect(created.value.connection.connectionKind).toBe("stored-key");

    const quick = await h.service.change(
      id,
      {
        adapterType: "aws",
        connectionKind: "quick-connect",
        cloudSignIn: { options: { roleName: "ReadOnly" } },
      },
      ACTOR,
    );
    if (!quick.ok) throw new Error(JSON.stringify(quick.error));
    await h.service.idle();
    expect(quick.value.connection).toMatchObject({
      connectionKind: "quick-connect",
      credentialNames: [],
    });
    expect(h.storage.loadCredentials(id)).toEqual([]);

    const alwaysOn = await h.service.change(
      id,
      { adapterType: "aws", connectionKind: "always-on", credentials: { roleArn: ROLE_ARN } },
      ACTOR,
    );
    if (!alwaysOn.ok) throw new Error(JSON.stringify(alwaysOn.error));
    await h.service.idle();
    expect(alwaysOn.value.connection).toMatchObject({
      connectionKind: "always-on",
      credentialNames: ["roleArn"],
    });
  });

  it("tests an AWS Cloud_Connection as a saved one, with the deployment's ExternalId", async () => {
    const seen: { kind: string | undefined; externalId: string | undefined }[] = [];
    const recording: AdapterConstructors = {
      ...FAKE_AWS,
      aws: (connection, context) => {
        seen.push({
          kind: connection.connectionKind,
          externalId: context.deploymentExternalId?.(),
        });
        return (FAKE_AWS.aws as NonNullable<AdapterConstructors["aws"]>)(connection, context);
      },
    };
    const h = await harness({
      constructors: recording,
      connectionKinds: AWS_ALWAYS_ON_SETUP,
      deploymentExternalId: () => "external-id-of-the-deployment",
    });
    const tested = await h.service.test({
      values: {
        adapterType: "aws",
        connectionKind: "always-on",
        name: "Always on",
        credentials: { roleArn: ROLE_ARN },
        cloudSignIn: AWS_SIGN_IN,
      },
    });
    expect(tested.ok).toBe(true);
    expect(seen).toEqual([{ kind: "always-on", externalId: "external-id-of-the-deployment" }]);
  });
});

// ---------------------------------------------------------------------------------------------
// The Stored_Keys_Setting (keyless-connections task 14.2; design choice 14)
// ---------------------------------------------------------------------------------------------

describe("AdministrationService Stored_Keys_Setting", () => {
  const REFUSED = { storedKeys: "refused" } as ConnectionKindsConfig;
  const AZURE_KEY = {
    adapterType: "azure",
    name: "Azure key",
    credentials: {
      tenantId: "11111111-1111-1111-1111-111111111111",
      clientId: "22222222-2222-2222-2222-222222222222",
      clientSecret: SECRET,
      subscriptionId: "33333333-3333-3333-3333-333333333333",
    },
    cloudSignIn: {
      options: {
        tenantId: "11111111-1111-1111-1111-111111111111",
        clientId: "22222222-2222-2222-2222-222222222222",
      },
    },
  };
  const AWS_KEY = {
    adapterType: "aws",
    name: "AWS key",
    credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: SECRET },
    cloudSignIn: AWS_SIGN_IN,
  };

  it("rejects a create with an AWS access key or an Azure client secret, before any Audit_Entry", async () => {
    const h = await harness({ connectionKinds: REFUSED });
    for (const body of [AWS_KEY, AZURE_KEY]) {
      const result = await h.service.create(body, ACTOR);
      expect(result.ok ? undefined : result.error).toEqual({
        kind: "stored-keys-refused",
        message: "This deployment does not accept stored keys.",
      });
    }
    const tested = await h.service.test({ values: AWS_KEY });
    expect(tested.ok ? undefined : tested.error.kind).toBe("stored-keys-refused");
    expect(h.store.load().connections).toEqual([]);
    expect(h.output.entries).toEqual([]);
  });

  it("saves a roleArn, and rejects a change that adds an access key to it", async () => {
    const h = await harness({
      constructors: FAKE_AWS,
      inventoryConstructors: FAKE_AWS,
      connectionKinds: REFUSED,
    });
    const created = await h.service.create(
      {
        adapterType: "aws",
        name: "Role",
        credentials: { roleArn: ROLE_ARN },
        cloudSignIn: AWS_SIGN_IN,
      },
      ACTOR,
    );
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await h.service.idle();
    const id = created.value.connection.id;
    expect(h.service.connections().find((view) => view.id === id)?.storedKeysRefused).toBe(
      undefined,
    );
    const entries = h.output.entries.length;
    const changed = await h.service.change(
      id,
      { adapterType: "aws", credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: SECRET } },
      ACTOR,
    );
    expect(changed.ok ? undefined : changed.error.kind).toBe("stored-keys-refused");
    expect(h.store.get(id)?.view.credentialNames).toEqual(["roleArn"]);
    expect(h.output.entries.length).toBe(entries);
  });

  it("allows stored keys where the setting is absent", async () => {
    const h = await harness();
    const result = await h.service.create(AWS_KEY, ACTOR);
    expect(result.ok ? undefined : result.error.kind).not.toBe("stored-keys-refused");
  });
});

// ---------------------------------------------------------------------------------------------
// ConnectionDrafts, Quick_Connect saves, the Azure ownership check, and the connection setup
// (keyless-connections task 14.3; design choices 5, 12, and 16)
// ---------------------------------------------------------------------------------------------

describe("AdministrationService ConnectionDrafts and the Azure ownership check", () => {
  const TENANT = "AAAAAAAA-1111-1111-1111-111111111111";
  const SUBSCRIPTION = "33333333-3333-3333-3333-333333333333";
  const BOTH_SETUPS = {
    aws: AWS_ALWAYS_ON_SETUP.aws,
    azure: ENTRA_APP_SETUP.azure,
  } as ConnectionKindsConfig;

  function alwaysOnBody(draftId: string | undefined, subscriptionId = SUBSCRIPTION) {
    return {
      adapterType: "azure",
      connectionKind: "always-on",
      name: "Azure always on",
      credentials: { tenantId: TENANT.toLowerCase(), subscriptionId },
      cloudSignIn: { options: { tenantId: TENANT.toLowerCase() } },
      ...(draftId !== undefined ? { draftId } : {}),
    };
  }

  /** Opens an Azure Always_On draft of SESSION and completes its ownership check. */
  function verifiedDraft(h: Harness, session = SESSION): { draftId: string; connectionId: string } {
    const opened = h.service.createDraft(
      {
        adapterType: "azure",
        connectionKind: "always-on",
        name: "Azure always on",
        tenantId: TENANT,
        subscriptionId: SUBSCRIPTION,
      },
      session,
    );
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    h.drafts.complete(session, opened.value.draftId, {
      kind: "ownership",
      tenantId: TENANT,
      subscriptionId: SUBSCRIPTION,
      identityName: "ada@example.com",
    });
    return opened.value;
  }

  it("gives the ConnectionSetupView of the deployment", async () => {
    const h = await harness({
      connectionKinds: BOTH_SETUPS,
      deploymentExternalId: () => "external-id-of-the-deployment",
    });
    const view = h.service.connectionSetup();
    expect(view.storedKeysAllowed).toBe(true);
    expect(view.aws.alwaysOn).toMatchObject({
      rackwalkRoleArn: "arn:aws:iam::123456789012:role/rackwalk-backend",
      externalId: "external-id-of-the-deployment",
    });
    expect(view.aws.alwaysOn?.quickCreateLink).toContain(
      "param_ExternalId=external-id-of-the-deployment",
    );
    expect(view.aws.alwaysOn?.trustPolicy).toContain("external-id-of-the-deployment");
    expect(view.aws.alwaysOn?.readPolicy).toContain("ec2:Describe");
    expect(view.azure.entraApp).toEqual({
      clientId: "00000000-0000-0000-0000-000000000000",
      redirectUri: "https://rackwalk.example.com/auth/cloud/callback",
    });
    expect(JSON.stringify(view)).not.toContain("RACKWALK_ENTRA_SECRET");

    const plain = await harness({ connectionKinds: { storedKeys: "refused" } });
    expect(plain.service.connectionSetup()).toEqual({
      storedKeysAllowed: false,
      aws: { alwaysOn: null },
      azure: { entraApp: null },
    });
  });

  it("opens a draft of the Session with an identifier that stays used, and refuses one that needs no sign-in", async () => {
    const h = await harness();
    const opened = h.service.createDraft(
      {
        adapterType: "aws",
        connectionKind: "quick-connect",
        name: "Quick",
        region: "eu-west-1",
        issuerUrl: "https://example.awsapps.com/start",
      },
      SESSION,
    );
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const { draftId, connectionId } = opened.value;
    expect(h.store.isUsed(connectionId)).toBe(true);
    expect(h.drafts.find(SESSION, draftId)?.connectionId).toBe(connectionId);
    expect(h.drafts.find(OTHER_SESSION, draftId)).toBeUndefined();
    expect(h.output.entries).toEqual([]);

    const missing = h.service.createDraft(
      { adapterType: "aws", connectionKind: "quick-connect", name: "Quick" },
      SESSION,
    );
    expect(issuesOf(missing).map((issue) => issue.path)).toEqual([["region"], ["issuerUrl"]]);
    const storedKey = h.service.createDraft(
      { adapterType: "aws", connectionKind: "stored-key", name: "Keyed" },
      SESSION,
    );
    expect(issuesOf(storedKey).map((issue) => issue.path)).toEqual([["connectionKind"]]);
    const azure = h.service.createDraft(
      { adapterType: "azure", connectionKind: "quick-connect", name: "Azure" },
      SESSION,
    );
    expect(azure.ok ? undefined : azure.error.kind).toBe("kind-not-offered");
  });

  it("saves AWS Quick_Connect from its draft, connects the draft's Cloud_Identity, and audits in order", async () => {
    const h = await harness({ constructors: FAKE_CLOUDS, inventoryConstructors: FAKE_CLOUDS });
    const draftId = completedAwsDraft(h);
    const connectionId = h.drafts.find(SESSION, draftId)?.connectionId;
    const created = await h.service.create(
      { adapterType: "aws", connectionKind: "quick-connect", draftId },
      SESSION_ACTOR,
    );
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await h.service.idle();

    const view = created.value.connection;
    expect(view).toMatchObject({
      id: connectionId,
      name: "Quick",
      connectionKind: "quick-connect",
      credentialNames: [],
    });
    expect(view.cloudSignIn?.options).toEqual({
      region: "eu-west-1",
      issuerUrl: "https://example.awsapps.com/start",
      accountId: "123456789012",
      roleName: "ReadOnly",
    });
    expect(h.storage.loadCredentials(view.id)).toEqual([]);
    expect(h.vault.readerCredentials(SESSION, view.id)?.reveal()).toBe("aws-identity-token");
    expect(h.output.entries).toMatchObject([
      { eventType: "cloud-connection-created", outcome: "Accepted" },
      { eventType: "cloud-sign-in", outcome: "Succeeded", cloudIdentity: "ada@example.com" },
    ]);
    expect(h.output.lines.join("")).not.toContain("aws-identity-token");
    // The draft was taken over, so it saves nothing a second time.
    expect(h.drafts.find(SESSION, draftId)).toBeUndefined();
    const again = await h.service.create(
      { adapterType: "aws", connectionKind: "quick-connect", draftId },
      SESSION_ACTOR,
    );
    expect(again.ok ? undefined : again.error.kind).toBe("draft-not-found");
  });

  it("finds no draft of another Session, and none for a request without a Session", async () => {
    const h = await harness({ constructors: FAKE_CLOUDS, inventoryConstructors: FAKE_CLOUDS });
    const draftId = completedAwsDraft(h);
    const other: AdminActor = {
      ...ACTOR,
      session: { key: OTHER_SESSION, userId: "someone-else" as UserId },
    };
    for (const actor of [other, ACTOR]) {
      const result = await h.service.create(
        { adapterType: "aws", connectionKind: "quick-connect", draftId },
        actor,
      );
      expect(result.ok ? undefined : result.error.kind).toBe("draft-not-found");
    }
    expect(h.store.load().connections).toEqual([]);
    expect(h.output.entries).toEqual([]);
  });

  it("refuses an Azure Quick_Connect selection that cannot read the whole subscription", async () => {
    const h = await harness({
      constructors: FAKE_CLOUDS,
      inventoryConstructors: FAKE_CLOUDS,
      connectionKinds: ENTRA_APP_SETUP,
    });
    const opened = h.service.createDraft(
      { adapterType: "azure", connectionKind: "quick-connect", name: "Azure quick" },
      SESSION,
    );
    if (!opened.ok) throw new Error(JSON.stringify(opened.error));
    const complete = (qualifies: boolean) =>
      h.drafts.complete(SESSION, opened.value.draftId, {
        kind: "setup",
        identity: {
          identityName: "ada@example.com",
          credentials: new CloudCredentials(`azure-token-${qualifies}`),
          renewable: true,
        },
        selection: { tenantId: TENANT, subscriptionId: SUBSCRIPTION, qualifies },
      });
    const body = {
      adapterType: "azure",
      connectionKind: "quick-connect",
      draftId: opened.value.draftId,
    };

    complete(false);
    const refused = await h.service.create(body, SESSION_ACTOR);
    expect(issuesOf(refused)).toEqual([
      {
        path: ["draftId"],
        message:
          "Your sign-in cannot read the whole subscription, so Rackwalk could not read it through you.",
      },
    ]);
    expect(h.store.load().connections).toEqual([]);
    expect(h.output.entries).toEqual([]);

    complete(true);
    const created = await h.service.create(body, SESSION_ACTOR);
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await h.service.idle();
    expect(created.value.connection).toMatchObject({
      id: opened.value.connectionId,
      connectionKind: "quick-connect",
      credentialNames: [],
      cloudSignIn: { options: { tenantId: TENANT, subscriptionId: SUBSCRIPTION } },
    });
  });

  it("saves Azure Always_On only with a matching ownership check of the Session, not older than 10 minutes", async () => {
    const h = await harness({
      constructors: FAKE_CLOUDS,
      inventoryConstructors: FAKE_CLOUDS,
      connectionKinds: ENTRA_APP_SETUP,
    });
    const unverified = await h.service.create(alwaysOnBody(undefined), SESSION_ACTOR);
    expect(unverified.ok ? undefined : unverified.error.kind).toBe("ownership-not-verified");

    const wrongSubscription = verifiedDraft(h);
    const mismatch = await h.service.create(
      alwaysOnBody(wrongSubscription.draftId, "44444444-4444-4444-4444-444444444444"),
      SESSION_ACTOR,
    );
    expect(mismatch.ok ? undefined : mismatch.error.kind).toBe("ownership-not-verified");

    const otherSession = verifiedDraft(h, OTHER_SESSION);
    const foreign = await h.service.create(alwaysOnBody(otherSession.draftId), SESSION_ACTOR);
    expect(foreign.ok ? undefined : foreign.error.kind).toBe("ownership-not-verified");

    const stale = verifiedDraft(h);
    h.time.advance(10 * 60_000);
    const expired = await h.service.create(alwaysOnBody(stale.draftId), SESSION_ACTOR);
    expect(expired.ok ? undefined : expired.error.kind).toBe("ownership-not-verified");
    expect(h.store.load().connections).toEqual([]);
    expect(h.output.entries).toEqual([]);

    // The tenant is compared without regard to letter case.
    const fresh = verifiedDraft(h);
    const created = await h.service.create(alwaysOnBody(fresh.draftId), SESSION_ACTOR);
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await h.service.idle();
    expect(created.value.connection).toMatchObject({
      id: fresh.connectionId,
      connectionKind: "always-on",
      credentialNames: ["subscriptionId", "tenantId"],
    });
    expect(h.drafts.find(SESSION, fresh.draftId)).toBeUndefined();
  });

  it("needs the ownership check for a change of the Azure Always_On subscription, not for a rename", async () => {
    const h = await harness({
      constructors: FAKE_CLOUDS,
      inventoryConstructors: FAKE_CLOUDS,
      connectionKinds: ENTRA_APP_SETUP,
    });
    const created = await h.service.create(alwaysOnBody(verifiedDraft(h).draftId), SESSION_ACTOR);
    if (!created.ok) throw new Error(JSON.stringify(created.error));
    await h.service.idle();
    const id = created.value.connection.id;

    const renamed = await h.service.change(
      id,
      { adapterType: "azure", name: "Renamed", credentials: { tenantId: TENANT } },
      SESSION_ACTOR,
    );
    if (!renamed.ok) throw new Error(JSON.stringify(renamed.error));
    await h.service.idle();

    const entries = h.output.entries.length;
    const moved = await h.service.change(
      id,
      {
        adapterType: "azure",
        credentials: { subscriptionId: "44444444-4444-4444-4444-444444444444" },
      },
      SESSION_ACTOR,
    );
    expect(moved.ok ? undefined : moved.error.kind).toBe("ownership-not-verified");
    expect(h.output.entries.length).toBe(entries);
    expect(h.store.get(id)?.view.name).toBe("Renamed");
  });
});
