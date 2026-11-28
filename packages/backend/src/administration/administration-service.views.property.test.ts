// Property 6 of the administration design (task 10.5): no response carries a credential value.
// Each run builds the AdministrationService over the real components (SQLite in memory, the
// SavedConnectionStore and DefinitionStore, the SavedSecretResolver, the Inventory_Service, the
// State_Sync, the Search_Service, the HallDataService, the scheduler, and the AuditLog), with the
// Compute_Extension and the fixture Extension enabled, on fake time. One saved Cloud_Connection
// from `arbSavedConnection` is saved through the SavedConnectionStore, then tested, changed (once
// by name, once with its own secret values in the request), refreshed, and used for Layout_Definition
// and Topology_Definition uploads and exports. Every response that the service builds for the
// Rackwalk_Client is serialized as JSON and searched for every generated secret value, in each
// form `leakForms` gives, for the marker that starts every such value, and for every ciphertext that
// the store held. The views must name each credential by its setting name only.
//
// This build registers no AWS or Azure Production_Adapter, so the `aws` and `azure` constructors
// here run the Simulated_Adapter under the Cloud_Connection's own adapter type and receive the
// resolved credentials as a Production_Adapter would.
import { randomBytes } from "node:crypto";
import type {
  CloudConnection,
  ConnectionId,
  ConnectionView,
  SecretReference,
  SimSettings,
} from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import {
  arbSavedConnection,
  leakForms,
  type SavedConnectionCase,
  SECRET_MARKER,
} from "../../test/support/arb/admin.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { FIXTURE_EXTENSION_NAME, fixtureExtension } from "../../test/support/fixture-extension.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import { type AdapterConstructor, simulatedAdapterConstructor } from "../adapters/factory.js";
import { createAuditLog } from "../audit/audit-log.js";
import type { SessionKey } from "../auth/session-store.js";
import { SecretResolver } from "../config/secrets.js";
import { startupFaultReport, validateConfig } from "../config/validate-config.js";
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

const CONFIGURED = "configured-lab" as ConnectionId;
const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };
const KEY_BYTES = randomBytes(32);
const KEY = KEY_BYTES.toString("base64");
const SESSION = "session-a" as SessionKey;
const ACTOR: AdminActor = {
  user: { issuer: "https://idp.test.invalid", subject: "admin-1", displayName: "Ada" },
  role: "Administrator",
  clientIp: "192.0.2.10",
};
const BASE_SIMULATED = {
  seed: 7,
  regionCount: 1,
  availabilityZonesPerRegion: 1,
  hostsPerAvailabilityZone: 1,
  vmsPerAvailabilityZone: 1,
};

const loaded = validateConfig(
  withAccessAndAudit({
    extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    cloudConnections: [
      { id: CONFIGURED, name: "Configured", adapterType: "simulated", simulated: BASE_SIMULATED },
    ],
  }),
  [computeExtension, fixtureExtension],
  { plainHttpForTests: true },
);
if (!loaded.ok) throw new Error(startupFaultReport(loaded.faults));
const CONFIG = loaded.config;
const INNER_SIM = (CONFIG.cloudConnections[0] as CloudConnection).simSettings as SimSettings;

/** A provider adapter type run by the Simulated_Adapter, with the resolved credentials it gets. */
const providerStandIn: AdapterConstructor = (connection, context) =>
  simulatedAdapterConstructor(
    { ...connection, adapterType: "simulated", simSettings: INNER_SIM },
    context,
  );

const CONSTRUCTORS = {
  simulated: simulatedAdapterConstructor,
  aws: providerStandIn,
  azure: providerStandIn,
};

const cleanups: (() => void)[] = [];
function runCleanups(): void {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
}
afterEach(runCleanups);

/** The AdministrationService over the real components, as `administration-service.test.ts` builds it. */
async function harness() {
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
    registry: CONFIG.registry,
    runtime,
    secrets,
    constructors: CONSTRUCTORS,
    topology: (connectionId) => definitions.topology(connectionId),
  });
  const registration = await inventory.load(CONFIG.cloudConnections);
  if (!registration.ok) throw new Error("the configured Cloud_Connection did not load");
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
    registry: CONFIG.registry,
    configured: CONFIG.cloudConnections,
    store,
    definitions,
    storage,
    inventory,
    sync,
    search: new SearchService(CONFIG.registry),
    scheduler,
    hallData: new HallDataService({ source: sync, registry: CONFIG.registry }),
    audit: createAuditLog({ output, clock: time }),
    secrets,
    credentialKey: KEY_REFERENCE,
    settings: {
      registry: CONFIG.registry,
      layoutOptions: resolveLayoutOptions({
        registry: CONFIG.registry,
        config: CONFIG.parsed,
        layoutDefinition: null,
      }),
      layoutDefinitions: [],
      configuredRules: CONFIG.parsed.healthRules,
    },
    refreshInterval: CONFIG.refreshInterval,
    runtime,
    constructors: CONSTRUCTORS,
  });
  return { service, store, storage, sync };
}

/** A create, change, or test request body that carries the case's own secret values. */
function secretBody(c: SavedConnectionCase): Record<string, unknown> {
  const signIn = c.secrets.cloudSignIn;
  return {
    adapterType: c.settings.adapterType,
    ...(c.secrets.credentials !== undefined ? { credentials: c.secrets.credentials } : {}),
    ...(signIn !== undefined && Object.keys(signIn).length > 0
      ? { cloudSignIn: { credentials: signIn } }
      : {}),
  };
}

/** The forms in which a ciphertext could appear in JSON. */
function bytesForms(bytes: Uint8Array): string[] {
  const buffer = Buffer.from(bytes);
  return [buffer.toString("base64"), buffer.toString("base64url"), buffer.toString("hex")];
}

const sorted = (names: Iterable<string>): string[] => [...names].sort();

describe("Property 6: No response carries a credential value", () => {
  it("serializes every admin response without a secret value or ciphertext", async () => {
    // **Validates: Requirements 1.10**
    await fc.assert(
      fc.asyncProperty(arbSavedConnection(), async (c) => {
        try {
          const h = await harness();
          const saved = h.store.save(c.id, c.settings, c.secrets, KEY_BYTES);
          if (!saved.ok) throw new Error("the saved Cloud_Connection did not save");
          const ciphertexts = h.storage.loadCredentials(c.id).map((row) => row.ciphertext);
          expect(ciphertexts.length).toBe(c.secretValues.length);

          const responses: Record<string, unknown> = {};
          responses.listBefore = h.service.connections();
          responses.testSaved = await h.service.test({
            connectionId: c.id,
            values: { adapterType: c.settings.adapterType },
          });
          responses.changeName = await h.service.change(
            c.id,
            { adapterType: c.settings.adapterType, name: "Renamed" },
            ACTOR,
          );
          await h.service.idle();
          responses.testOverride = await h.service.test({
            connectionId: c.id,
            values: secretBody(c),
          });
          responses.testNew = await h.service.test({ values: secretBody(c) });
          responses.changeSecrets = await h.service.change(c.id, secretBody(c), ACTOR);
          await h.service.idle();
          ciphertexts.push(...h.storage.loadCredentials(c.id).map((row) => row.ciphertext));

          const hall = h.sync.state(c.id)?.layout.dataHalls[0];
          const regionName = hall?.regionName ?? "nowhere-1";
          const exported = h.service.exportLayout(c.id, regionName);
          responses.exportLayout = exported;
          responses.uploadLayout = h.service.uploadLayout(
            exported.ok ? exported.value : JSON.stringify({ connectionId: c.id, regionName }),
            SESSION,
          );
          const topologyFile = JSON.stringify({
            connectionId: c.id,
            regionName,
            entities: [],
            components: [],
            links: [],
            memberships: [],
          });
          responses.uploadTopology = h.service.uploadTopology(topologyFile, SESSION);
          responses.exportTopology = h.service.exportTopology(c.id, regionName);
          responses.records = h.service.records();
          const list = h.service.connections();
          responses.listAfter = list;
          responses.view = h.store.get(c.id)?.view;

          // Each response is JSON, and none holds a secret value, the marker, or a ciphertext.
          const forbidden = [
            SECRET_MARKER,
            ...c.secretValues.flatMap(leakForms),
            ...ciphertexts.flatMap(bytesForms),
          ];
          for (const [name, response] of Object.entries(responses)) {
            const json = JSON.stringify(response);
            expect(typeof json, `${name} is JSON`).toBe("string");
            for (const form of forbidden) {
              expect(json.includes(form), `${name} holds a credential form`).toBe(false);
            }
          }

          // The views name each credential and Cloud_Sign_In secret by its setting name only.
          const view = list.find((item: ConnectionView) => item.id === c.id);
          expect(view).toBeDefined();
          if (view === undefined) return;
          expect(sorted(view.credentialNames)).toEqual(
            sorted(Object.keys(c.secrets.credentials ?? {})),
          );
          expect(sorted(view.cloudSignIn?.secretNames ?? [])).toEqual(
            sorted(Object.keys(c.secrets.cloudSignIn ?? {})),
          );
          expect(view.definedInConfiguration).toBe(false);
        } finally {
          runCleanups();
        }
      }),
      { numRuns: 100 },
    );
  });
});
