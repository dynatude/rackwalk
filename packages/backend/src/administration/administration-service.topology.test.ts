// Unit tests of the AdministrationService's Topology_Definition actions and records (task 10.3),
// over the real components with the Compute_Extension and the fixture Extension enabled, on fake
// time. A saved Simulated_Adapter Cloud_Connection gives the Data_Hall that the files name.
import { randomBytes } from "node:crypto";
import type { ConnectionId, ProviderId, SecretReference } from "@rackwalk/contract";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import {
  FIXTURE_EXTENSION_NAME,
  FIXTURE_KINDS,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import { createAuditLog } from "../audit/audit-log.js";
import type { SessionKey } from "../auth/session-store.js";
import { SecretResolver } from "../config/secrets.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
import { entityKey } from "../core/keys.js";
import { computeExtension } from "../extensions/compute.js";
import { HallDataService } from "../hall-data/hall-data-service.js";
import { InventoryService } from "../inventory/inventory-service.js";
import { resolveLayoutOptions } from "../layout/options.js";
import { SearchService } from "../search/search-service.js";
import { SqliteStorage } from "../storage/sqlite-storage.js";
import { RefreshScheduler } from "../sync/scheduler.js";
import { StateSync } from "../sync/state-sync.js";
import { type AdminActor, AdministrationService } from "./administration-service.js";
import { DefinitionStore } from "./definition-store.js";
import { SavedConnectionStore } from "./saved-connection-store.js";
import { SavedSecretResolver } from "./saved-secret-resolver.js";

const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };
const KEY = randomBytes(32).toString("base64");
const SESSION = "session-a" as SessionKey;
const OTHER_SESSION = "session-b" as SessionKey;
const ACTOR: AdminActor = {
  user: { issuer: "https://idp.test.invalid", subject: "admin-1", displayName: "Ada" },
  role: "Administrator",
  clientIp: "192.0.2.10",
};
const SIMULATED = {
  seed: 7,
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 1,
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** The service with one saved Cloud_Connection, refreshed once, and the Region of its Data_Hall. */
async function harness() {
  const loaded = validateConfig(
    withAccessAndAudit({
      extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
      cloudConnections: [],
    }),
    [computeExtension, fixtureExtension],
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
    topology: (connectionId) => definitions.topology(connectionId),
  });
  const sync = new StateSync({ clock: time, timers: time, storage, sink: () => {} });
  cleanups.push(() => sync.close());
  const scheduler = new RefreshScheduler({
    inventory,
    sync,
    clock: time,
    timers: time,
    connections: [],
  });
  const output = new MemoryAuditOutput();
  await output.open();
  const service = new AdministrationService({
    registry: config.registry,
    configured: [],
    store,
    definitions,
    storage,
    inventory,
    sync,
    search: new SearchService(config.registry),
    scheduler,
    hallData: new HallDataService({ source: sync, registry: config.registry }),
    audit: createAuditLog({ output, clock: time }),
    secrets,
    credentialKey: KEY_REFERENCE,
    settings: {
      registry: config.registry,
      layoutOptions: resolveLayoutOptions({
        registry: config.registry,
        config: config.parsed,
        layoutDefinition: null,
      }),
      layoutDefinitions: [],
      configuredRules: config.parsed.healthRules,
    },
    refreshInterval: config.refreshInterval,
    runtime,
  });
  const created = await service.create(
    { adapterType: "simulated", name: "Saved lab", simulated: SIMULATED },
    ACTOR,
  );
  if (!created.ok) throw new Error(`the create failed: ${created.error.message}`);
  await service.idle();
  const id = created.value.connection.id;
  const hall = sync.state(id)?.layout.dataHalls[0];
  if (hall === undefined) throw new Error("the saved Cloud_Connection has no Data_Hall");
  return { service, sync, output, id, regionName: hall.regionName };
}

function file(
  connectionId: ConnectionId,
  regionName: string,
  parts: { entities?: object[]; components?: object[] } = {},
): string {
  return JSON.stringify({
    connectionId,
    regionName,
    entities: parts.entities ?? [],
    components: parts.components ?? [],
    links: [],
    memberships: [],
  });
}

const appliance = (id: string, regionName: string) => ({
  kind: FIXTURE_KINDS.appliance,
  id,
  name: `Appliance ${id}`,
  region: regionName,
  availabilityZone: "none",
  fields: { serial: `SN-${id}` },
});

describe("AdministrationService Topology_Definitions", () => {
  it("reports two entries with one key", async () => {
    const h = await harness();
    const result = h.service.uploadTopology(
      file(h.id, h.regionName, {
        entities: [appliance("ap-1", h.regionName), appliance("ap-1", h.regionName)],
      }),
      SESSION,
    );
    expect(result.valid).toBe(false);
    if (result.valid) return;
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]?.reason).toContain("the same key");
  });

  it("reports a Data_Hall that does not exist, then a reference that nothing holds", async () => {
    const h = await harness();
    const missingHall = h.service.uploadTopology(file(h.id, "nowhere-1"), SESSION);
    expect(missingHall).toEqual({
      valid: false,
      errors: [{ reason: expect.stringContaining("No Data_Hall") }],
    });
    const missingEntity = h.service.uploadTopology(
      file(h.id, h.regionName, {
        components: [
          {
            kind: FIXTURE_KINDS.port,
            id: "port-1",
            name: "Port 1",
            entityId: "no-such-entity",
            fields: { mac: "00:00:5e:00:53:01" },
          },
        ],
      }),
      SESSION,
    );
    expect(missingEntity.valid).toBe(false);
    if (missingEntity.valid) return;
    expect(missingEntity.errors.map((e) => e.path)).toEqual([["components", 0, "entityId"]]);
    expect(missingEntity.errors[0]?.reason).toContain('"no-such-entity"');
  });

  it("applies a valid file with its Audit_Entry and one refresh, and exports it", async () => {
    const h = await harness();
    const uploaded = h.service.uploadTopology(
      file(h.id, h.regionName, { entities: [appliance("ap-9", h.regionName)] }),
      SESSION,
    );
    expect(uploaded.valid).toBe(true);
    if (!uploaded.valid) return;

    const foreign = await h.service.applyTopology(uploaded.token, OTHER_SESSION, ACTOR);
    expect(foreign.ok === false && foreign.error.kind).toBe("upload-not-found");

    const applied = await h.service.applyTopology(uploaded.token, SESSION, ACTOR);
    expect(applied).toEqual({ ok: true, value: undefined });
    expect(h.output.lines.some((line) => line.includes("topology-definition-applied"))).toBe(true);
    await h.service.idle();
    const key = entityKey(h.id, "ap-9" as ProviderId);
    expect(h.sync.state(h.id)?.inventory.entities.some((e) => e.key === key)).toBe(true);

    const again = await h.service.applyTopology(uploaded.token, SESSION, ACTOR);
    expect(again.ok === false && again.error.kind).toBe("upload-not-found");

    const exported = h.service.exportTopology(h.id, h.regionName);
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    const printed = JSON.parse(exported.value) as { entities: { id: string }[] };
    expect(printed.entities.map((e) => e.id)).toEqual(["ap-9"]);

    const missing = h.service.exportTopology(h.id, "nowhere-1");
    expect(missing.ok === false && missing.error.kind).toBe("data-hall-not-found");
  });

  it("lists one records group per Cloud_Connection", async () => {
    const h = await harness();
    const records = h.service.records();
    expect(records.byConnection.map((group) => group.connectionId)).toEqual([h.id]);
    expect(records.byConnection[0]?.connectionName).toBe("Saved lab");
  });
});
