// Property tests of the Connection_Kinds in administration (keyless-connections tasks.md, task
// 14.5; design.md, Property 9: Stored_Keys_Setting, Property 11: Azure ownership check, and the
// "create-connection" part of Property 1: Bug Condition).
//
// Each run builds the real AdministrationService over an in-memory SQLite Storage, the real
// SavedConnectionStore, ConnectionDraftStore, CloudIdentityVault, Inventory_Service, State_Sync,
// and AuditLog, on fake time. AWS and Azure adapter types run the Simulated_Adapter underneath, so
// nothing contacts a cloud. The stored rows that a change or test concerns are saved first through
// a second AdministrationService over the same stores whose deployment offers every
// Connection_Kind and allows stored keys, as rows saved before the Stored_Keys_Setting are.
import { randomBytes } from "node:crypto";
import type {
  AdminConnectionRequestBody,
  ConnectionId,
  ConnectionKind,
  ConnectionKindsConfig,
  ConnectionView,
  SecretReference,
  StoredKeysSetting,
} from "@rackwalk/contract";
import fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import {
  arbKeylessAdminRequest,
  type KeylessAdminRequestCase,
} from "../../test/support/arb/keyless.js";
import { fakeAdapterRuntime } from "../../test/support/fake-runtime.js";
import { MemoryAuditOutput } from "../../test/support/memory-audit-output.js";
import { type AdapterConstructors, simulatedAdapterConstructor } from "../adapters/factory.js";
import { createAuditLog } from "../audit/audit-log.js";
import { CloudCredentials } from "../auth/cloud-identity/credentials.js";
import { CONNECTION_DRAFT_TTL_MS, ConnectionDraftStore } from "../auth/cloud-identity/drafts.js";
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
import { StateSync } from "../sync/state-sync.js";
import { type AdminActor, AdministrationService } from "./administration-service.js";
import { DefinitionStore } from "./definition-store.js";
import { SavedConnectionStore } from "./saved-connection-store.js";
import { SavedSecretResolver } from "./saved-secret-resolver.js";

const RUNS = 100;
const TIMEOUT = 600_000;

const KEY_REFERENCE: SecretReference = { env: "RACKWALK_CREDENTIAL_KEY" };
const KEY = randomBytes(32).toString("base64");
const SESSION = "session-a" as SessionKey;
const OTHER_SESSION = "session-b" as SessionKey;
const ACTOR: AdminActor = {
  user: { issuer: "https://idp.test.invalid", subject: "admin-1", displayName: "Ada" },
  role: "Administrator",
  clientIp: "192.0.2.10",
  session: { key: SESSION, userId: "admin-1-user" as UserId },
};

const AWS_SETUP = {
  rackwalkRoleArn: "arn:aws:iam::123456789012:role/rackwalk-backend",
  readerTemplateUrl: "https://bucket.s3.us-east-1.amazonaws.com/rackwalk-reader.template.json",
} as NonNullable<ConnectionKindsConfig["aws"]>;
const AZURE_SETUP = {
  entraApp: {
    clientId: "00000000-0000-0000-0000-000000000000",
    clientSecret: { secretRef: { env: "RACKWALK_ENTRA_SECRET" } },
  },
} as NonNullable<ConnectionKindsConfig["azure"]>;

/** A deployment that offers every Connection_Kind, with the given Stored_Keys_Setting. */
function fullSetup(storedKeys: StoredKeysSetting | undefined): ConnectionKindsConfig {
  return {
    aws: AWS_SETUP,
    azure: AZURE_SETUP,
    ...(storedKeys !== undefined ? { storedKeys } : {}),
  } as ConnectionKindsConfig;
}

const AWS_SIGN_IN_OPTIONS = {
  region: "eu-west-1",
  issuerUrl: "https://example.awsapps.com/start",
  accountId: "123456789012",
};
const STORED_TENANT = "aaaaaaaa-1111-4111-8111-111111111111";
const STORED_SUBSCRIPTION = "bbbbbbbb-2222-4222-8222-222222222222";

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
const FAKE_CLOUDS: AdapterConstructors = {
  simulated: simulatedAdapterConstructor,
  aws: simulatedUnder,
  azure: simulatedUnder,
};

const loaded = validateConfig(
  withAccessAndAudit({
    cloudConnections: [
      {
        id: "configured-lab",
        name: "Configured",
        adapterType: "simulated",
        simulated: {
          seed: 7,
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

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/**
 * The stores and running components of one deployment, with the `subject` service of the given
 * `connectionKinds` section and the `seed` service that saves the stored rows.
 */
async function harness(connectionKinds: ConnectionKindsConfig | undefined) {
  const { runtime, time } = fakeAdapterRuntime(1_000_000);
  const storage = SqliteStorage.open(":memory:");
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
    topology: (id) => definitions.topology(id),
    constructors: FAKE_CLOUDS,
  });
  const registration = await inventory.load(CONFIG.cloudConnections);
  if (!registration.ok) throw new Error("the configured Cloud_Connection did not load");
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage,
    sink: () => {},
    layoutDefinitions: (id) => definitions.layoutDefinitions(id),
  });
  cleanups.push(() => {
    sync.close();
    storage.close();
  });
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
  const common = {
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
    audit,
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
    constructors: FAKE_CLOUDS,
    drafts,
    vault,
    publicUrl: "https://rackwalk.example.com/",
  };
  const subject = new AdministrationService({
    ...common,
    ...(connectionKinds !== undefined ? { connectionKinds } : {}),
  });
  const seed = new AdministrationService({ ...common, connectionKinds: fullSetup("allowed") });
  return { subject, seed, store, storage, drafts, time, output };
}

type Harness = Awaited<ReturnType<typeof harness>>;

// ---------------------------------------------------------------------------------------------
// Stored rows
// ---------------------------------------------------------------------------------------------

const STORED_ROW_KINDS = [
  "aws-access-key",
  "aws-role",
  "aws-always-on",
  "aws-quick-connect",
  "azure-key",
  "azure-always-on",
] as const;
type StoredRowKind = (typeof STORED_ROW_KINDS)[number];

/** The rows that are Stored_Key, which the preservation golden data covers. */
const STORED_KEY_ROWS: readonly StoredRowKind[] = ["aws-access-key", "aws-role", "azure-key"];

const arbStoredRowKind = fc.constantFrom(...STORED_ROW_KINDS);

function draftIdOf(result: { ok: boolean; value?: { draftId: string }; error?: unknown }): string {
  if (!result.ok || result.value === undefined) throw new Error(JSON.stringify(result.error));
  return result.value.draftId;
}

/** Saves a stored row through the seed service and gives its identifier and view. */
async function seedRow(h: Harness, kind: StoredRowKind): Promise<ConnectionView> {
  let body: Record<string, unknown>;
  switch (kind) {
    case "aws-access-key":
      body = {
        adapterType: "aws",
        name: "Keyed",
        credentials: { accessKeyId: "AKIAEXAMPLE", secretAccessKey: "stored-secret-1" },
        cloudSignIn: { options: AWS_SIGN_IN_OPTIONS },
      };
      break;
    case "aws-role":
      body = {
        adapterType: "aws",
        name: "Role",
        credentials: { roleArn: "arn:aws:iam::123456789012:role/Reader" },
        cloudSignIn: { options: AWS_SIGN_IN_OPTIONS },
      };
      break;
    case "aws-always-on":
      body = {
        adapterType: "aws",
        connectionKind: "always-on",
        name: "Always on",
        credentials: { roleArn: "arn:aws:iam::123456789012:role/RackwalkReader" },
        cloudSignIn: { options: AWS_SIGN_IN_OPTIONS },
      };
      break;
    case "aws-quick-connect": {
      const draftId = draftIdOf(
        h.seed.createDraft(
          {
            adapterType: "aws",
            connectionKind: "quick-connect",
            name: "Quick",
            region: AWS_SIGN_IN_OPTIONS.region,
            issuerUrl: AWS_SIGN_IN_OPTIONS.issuerUrl,
          },
          SESSION,
        ),
      );
      h.drafts.complete(SESSION, draftId, {
        kind: "setup",
        identity: {
          identityName: "ada@example.com",
          credentials: new CloudCredentials("seed-identity-token"),
          renewable: false,
        },
        selection: { accountId: AWS_SIGN_IN_OPTIONS.accountId, roleName: "ReadOnly" },
      });
      body = { adapterType: "aws", connectionKind: "quick-connect", draftId };
      break;
    }
    case "azure-key":
      body = {
        adapterType: "azure",
        name: "Azure key",
        credentials: {
          tenantId: STORED_TENANT,
          clientId: "cccccccc-3333-4333-8333-333333333333",
          clientSecret: "stored-secret-2",
          subscriptionId: STORED_SUBSCRIPTION,
        },
        cloudSignIn: { options: { tenantId: STORED_TENANT } },
      };
      break;
    case "azure-always-on": {
      const draftId = draftIdOf(
        h.seed.createDraft(
          {
            adapterType: "azure",
            connectionKind: "always-on",
            name: "Azure always on",
            tenantId: STORED_TENANT,
            subscriptionId: STORED_SUBSCRIPTION,
          },
          SESSION,
        ),
      );
      h.drafts.complete(SESSION, draftId, {
        kind: "ownership",
        tenantId: STORED_TENANT,
        subscriptionId: STORED_SUBSCRIPTION,
        identityName: "ada@example.com",
      });
      body = {
        adapterType: "azure",
        connectionKind: "always-on",
        name: "Azure always on",
        credentials: { tenantId: STORED_TENANT, subscriptionId: STORED_SUBSCRIPTION },
        cloudSignIn: { options: { tenantId: STORED_TENANT } },
        draftId,
      };
      break;
    }
  }
  const created = await h.seed.create(body, ACTOR);
  if (!created.ok) throw new Error(`the stored row did not save: ${JSON.stringify(created.error)}`);
  await h.seed.idle();
  return created.value.connection;
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

type RequestBody = AdminConnectionRequestBody & Record<string, unknown>;

/**
 * The request with the Cloud_Sign_In options that its adapter type and Connection_Kind need, so
 * that a request passes the checks that come after the ones under test. A Quick_Connect request
 * takes its options from its draft and is left as it is.
 */
function withSignInOptions(testCase: KeylessAdminRequestCase): RequestBody {
  const request = testCase.request as RequestBody;
  if (testCase.connectionKind === "quick-connect") return request;
  if (request.adapterType === "aws") {
    return { ...request, cloudSignIn: { options: AWS_SIGN_IN_OPTIONS } } as RequestBody;
  }
  const tenantId = (request.credentials as { tenantId?: string } | undefined)?.tenantId;
  return {
    ...request,
    cloudSignIn: { options: tenantId !== undefined ? { tenantId } : {} },
  } as RequestBody;
}

const AWS_KEYS = ["accessKeyId", "secretAccessKey", "sessionToken"];
const AZURE_KEYS = ["clientSecret"];
const ALWAYS_ON_HELD: Readonly<Record<"aws" | "azure", readonly string[]>> = {
  aws: ["roleArn"],
  azure: ["tenantId", "subscriptionId"],
};

/**
 * The read credential names of the merged draft (design choices 3 and 18): the stored ones of the
 * same adapter type that the request's Connection_Kind and credential form keep, and the given ones.
 */
function mergedCredentialNames(request: RequestBody, stored: ConnectionView | undefined): string[] {
  const adapterType = request.adapterType as "aws" | "azure";
  const given = Object.keys((request.credentials as Record<string, string> | undefined) ?? {});
  if (stored === undefined || stored.adapterType !== adapterType) return given;
  const kind: ConnectionKind =
    (request.connectionKind as ConnectionKind | undefined) ?? stored.connectionKind ?? "stored-key";
  let kept: string[];
  if (kind === "quick-connect") {
    kept = [];
  } else if (kind === "always-on") {
    kept = stored.credentialNames.filter((name) => ALWAYS_ON_HELD[adapterType].includes(name));
  } else if (adapterType === "aws" && given.includes("roleArn")) {
    kept = stored.credentialNames.filter((name) => !AWS_KEYS.includes(name));
  } else if (
    adapterType === "aws" &&
    (given.includes("accessKeyId") || given.includes("secretAccessKey"))
  ) {
    kept = stored.credentialNames.filter((name) => name !== "roleArn");
  } else {
    kept = stored.credentialNames;
  }
  return [...new Set([...kept, ...given])];
}

function holdsStoredKey(adapterType: string, names: readonly string[]): boolean {
  const keys = adapterType === "aws" ? AWS_KEYS : AZURE_KEYS;
  return names.some((name) => keys.includes(name));
}

type Op = "create" | "change" | "test-new" | "test-existing";

async function runOp(
  service: AdministrationService,
  op: Op,
  request: RequestBody,
  storedId: ConnectionId | undefined,
): Promise<{ ok: boolean; value?: unknown; error?: { kind: string; issues?: unknown } }> {
  switch (op) {
    case "create":
      return service.create(request, ACTOR);
    case "change":
      return service.change(storedId as ConnectionId, request, ACTOR);
    case "test-new":
      return service.test({ values: request });
    case "test-existing":
      return service.test({ connectionId: storedId as ConnectionId, values: request });
  }
}

/** The decision of a request, without the random identifier of a saved Cloud_Connection. */
function decisionOf(result: {
  ok: boolean;
  value?: unknown;
  error?: { kind: string; issues?: unknown };
}) {
  if (!result.ok) return { ok: false, kind: result.error?.kind, issues: result.error?.issues };
  const connection = (result.value as { connection?: ConnectionView }).connection;
  if (connection === undefined) return { ok: true, value: result.value };
  const { id: _id, ...view } = connection;
  return { ok: true, view };
}

/** The Stored_Keys_Setting, refusing half the time. */
const arbStoredKeysSetting = fc.constantFrom<StoredKeysSetting | undefined>(
  "refused",
  "refused",
  "allowed",
  undefined,
);

// ---------------------------------------------------------------------------------------------
// Property 9: Stored_Keys_Setting
// ---------------------------------------------------------------------------------------------

describe("AdministrationService Connection_Kinds", () => {
  // Feature: keyless-connections, Property 9: Stored_Keys_Setting
  // **Validates: Requirements 2.22, 3.5**
  it(
    "rejects with stored-keys-refused exactly when the setting refuses and the merged draft holds a stored key, and decides as before where it is not set",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            storedKeys: arbStoredKeysSetting,
            op: fc.constantFrom<Op>("create", "change", "test-new", "test-existing"),
            storedRow: arbStoredRowKind,
            request: arbKeylessAdminRequest(),
          }),
          async ({ storedKeys, op, storedRow, request: testCase }) => {
            const request = withSignInOptions(testCase);
            const h = await harness(fullSetup(storedKeys));
            const needsRow = op === "change" || op === "test-existing";
            const stored = needsRow ? await seedRow(h, storedRow) : undefined;
            const rowsBefore = h.store.load().connections.length;
            const entriesBefore = h.output.entries.length;
            const result = await runOp(h.subject, op, request, stored?.id);
            await h.subject.idle();

            const refusedNow = !result.ok && result.error?.kind === "stored-keys-refused";
            const holdsKey = holdsStoredKey(
              request.adapterType,
              mergedCredentialNames(request, stored),
            );
            expect(refusedNow).toBe(storedKeys === "refused" && holdsKey);
            if (refusedNow) {
              // Rejected before any Audit_Entry, with nothing saved.
              expect(h.output.entries.length).toBe(entriesBefore);
              expect(h.store.load().connections.length).toBe(rowsBefore);
              if (stored !== undefined) expect(h.store.get(stored.id)?.view).toEqual(stored);
            }

            // Where the setting is not set, an AWS Stored_Key request over no row or a Stored_Key
            // row is outside C: it is decided as in a deployment without `connectionKinds`, the
            // one in which the preservation golden data recorded F's decisions.
            const outsideC =
              storedKeys !== "refused" &&
              request.adapterType === "aws" &&
              testCase.connectionKind === "stored-key" &&
              (stored === undefined || STORED_KEY_ROWS.includes(storedRow));
            if (outsideC) {
              const baseline = await harness(undefined);
              const baseStored = needsRow ? await seedRow(baseline, storedRow) : undefined;
              const baseResult = await runOp(baseline.subject, op, request, baseStored?.id);
              await baseline.subject.idle();
              expect(decisionOf(result)).toEqual(decisionOf(baseResult));
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  // -------------------------------------------------------------------------------------------
  // Property 11: Azure ownership check
  // -------------------------------------------------------------------------------------------

  /**
   * The ConnectionDraft that the Session holds, if any, relative to the request. Each part leans
   * toward a matching draft, so that saves and each kind of refusal both occur often.
   */
  const usually = fc.oneof({ arbitrary: fc.constant(true), weight: 4 }, fc.constant(false));
  const arbOwnershipScenario = fc.record({
    /** Whether a draft is opened, and in which Session. */
    session: fc.constantFrom<"none" | "same" | "other">("none", "same", "same", "same", "other"),
    /** Whether the request names the opened draft. */
    named: usually,
    /** Whether the draft's ownership check passed. */
    completed: usually,
    /** What the ownership check read, against the request's tenant and subscription. */
    read: fc.constantFrom<"match" | "match-other-case" | "other-tenant" | "other-subscription">(
      "match",
      "match",
      "match-other-case",
      "other-tenant",
      "other-subscription",
    ),
    /** Whether the draft is an Azure Always_On draft or an Azure Quick_Connect one. */
    draftKind: fc.constantFrom<"always-on" | "quick-connect">(
      "always-on",
      "always-on",
      "always-on",
      "quick-connect",
    ),
    /** The age of the draft at the request, on both sides of 10 minutes. */
    age: fc.oneof(
      fc.constantFrom(0, CONNECTION_DRAFT_TTL_MS - 1, CONNECTION_DRAFT_TTL_MS),
      fc.integer({ min: 0, max: CONNECTION_DRAFT_TTL_MS + CONNECTION_DRAFT_TTL_MS / 4 }),
    ),
  });

  // Feature: keyless-connections, Property 11: Azure ownership check
  // **Validates: Requirements 2.19**
  it(
    "saves an Azure Always_On create or change of tenant or subscription exactly when the Session holds a matching ownership check not older than 10 minutes",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({
            op: fc.constantFrom<"create" | "change">("create", "change"),
            storedRow: fc.constantFrom<StoredRowKind>(
              "azure-key",
              "azure-always-on",
              "aws-access-key",
            ),
            request: arbKeylessAdminRequest({
              adapterTypes: ["azure"],
              connectionKinds: ["always-on"],
            }),
            scenario: arbOwnershipScenario,
          }),
          async ({ op, storedRow, request: testCase, scenario }) => {
            const h = await harness(fullSetup(undefined));
            const stored = op === "change" ? await seedRow(h, storedRow) : undefined;
            const request = withSignInOptions(testCase);
            const { tenantId, subscriptionId } = request.credentials as {
              tenantId: string;
              subscriptionId: string;
            };

            let body: RequestBody = request;
            let opened: { draftId: string; connectionId: ConnectionId } | undefined;
            if (scenario.session !== "none") {
              const session = scenario.session === "same" ? SESSION : OTHER_SESSION;
              const created = h.subject.createDraft(
                {
                  adapterType: "azure",
                  connectionKind: scenario.draftKind,
                  name: "Azure draft",
                  tenantId,
                  subscriptionId,
                },
                session,
              );
              if (!created.ok) throw new Error(JSON.stringify(created.error));
              opened = created.value;
              if (scenario.completed) {
                const read = {
                  tenantId:
                    scenario.read === "other-tenant"
                      ? "dddddddd-4444-4444-8444-444444444444"
                      : scenario.read === "match-other-case"
                        ? tenantId.toUpperCase()
                        : tenantId,
                  subscriptionId:
                    scenario.read === "other-subscription"
                      ? "eeeeeeee-5555-4555-8555-555555555555"
                      : subscriptionId,
                };
                h.drafts.complete(session, opened.draftId, {
                  kind: "ownership",
                  ...read,
                  identityName: "ada@example.com",
                });
              }
              if (scenario.named) body = { ...request, draftId: opened.draftId } as RequestBody;
              h.time.advance(scenario.age);
            }

            const rowsBefore = h.store.load().connections.map((row) => row.view);
            const credentialsBefore =
              stored === undefined ? [] : h.storage.loadCredentials(stored.id);
            const result =
              op === "create"
                ? await h.subject.create(body, ACTOR)
                : await h.subject.change(stored?.id as ConnectionId, body, ACTOR);
            await h.subject.idle();

            const verified =
              opened !== undefined &&
              scenario.session === "same" &&
              scenario.named &&
              scenario.completed &&
              scenario.draftKind === "always-on" &&
              (scenario.read === "match" || scenario.read === "match-other-case") &&
              scenario.age < CONNECTION_DRAFT_TTL_MS;

            if (verified) {
              if (!result.ok) throw new Error(JSON.stringify(result.error));
              const saved = h.store.get(result.value.connection.id);
              expect(saved?.view.connectionKind).toBe("always-on");
              if (op === "create") expect(result.value.connection.id).toBe(opened?.connectionId);
              // The used ownership check is dropped.
              expect(h.drafts.find(SESSION, opened?.draftId ?? "")).toBeUndefined();
            } else {
              expect(result.ok ? undefined : result.error).toEqual({
                kind: "ownership-not-verified",
                message: expect.any(String),
              });
              expect(h.store.load().connections.map((row) => row.view)).toEqual(rowsBefore);
              if (stored !== undefined) {
                expect(h.storage.loadCredentials(stored.id)).toEqual(credentialsBefore);
              }
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  // -------------------------------------------------------------------------------------------
  // Property 1: Bug Condition, the create part
  // -------------------------------------------------------------------------------------------

  // Feature: keyless-connections, Property 1: Bug Condition - Keyless connections and a working AWS sign-in
  // **Validates: Requirements 2.5, 2.6, 2.7, 2.8, 2.22**
  it(
    "saves every keyless create in C with its Connection_Kind and the read credential names of expectedBehavior",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.record({ storedKeys: arbStoredKeysSetting, request: arbKeylessAdminRequest() }),
          async ({ storedKeys, request: testCase }) => {
            const h = await harness(fullSetup(storedKeys));
            let request = withSignInOptions(testCase);
            const adapterType = request.adapterType as "aws" | "azure";
            const kind = testCase.connectionKind;
            const credentials = (request.credentials as Record<string, string> | undefined) ?? {};

            // The deployment names the Rackwalk_Entra_App and no request sets `clientId` in its
            // Cloud_Sign_In options, so every Azure create is in C; an AWS Stored_Key create is
            // in C where the setting refuses its stored key.
            const inC =
              kind !== "stored-key" ||
              adapterType === "azure" ||
              (storedKeys === "refused" && testCase.holdsStoredKey);
            fc.pre(inC);

            // The sign-in that a Quick_Connect or an Azure Always_On create needs, completed in
            // the Administrator's Session just before the save.
            if (kind === "quick-connect") {
              const options = (request.cloudSignIn as { options: Record<string, string> }).options;
              const draftId = draftIdOf(
                h.subject.createDraft(
                  adapterType === "aws"
                    ? {
                        adapterType,
                        connectionKind: kind,
                        name: "Quick",
                        region: options.region,
                        issuerUrl: options.issuerUrl,
                      }
                    : { adapterType, connectionKind: kind, name: "Quick" },
                  SESSION,
                ),
              );
              h.drafts.complete(SESSION, draftId, {
                kind: "setup",
                identity: {
                  identityName: "ada@example.com",
                  credentials: new CloudCredentials("draft-identity-token"),
                  renewable: false,
                },
                selection:
                  adapterType === "aws"
                    ? { accountId: options.accountId ?? "", roleName: options.roleName ?? "" }
                    : {
                        tenantId: options.tenantId ?? "",
                        subscriptionId: options.subscriptionId ?? "",
                        qualifies: true,
                      },
              });
              request = { ...request, draftId } as RequestBody;
            } else if (kind === "always-on" && adapterType === "azure") {
              const tenantId = credentials.tenantId ?? "";
              const subscriptionId = credentials.subscriptionId ?? "";
              const draftId = draftIdOf(
                h.subject.createDraft(
                  { adapterType, connectionKind: kind, name: "Azure", tenantId, subscriptionId },
                  SESSION,
                ),
              );
              h.drafts.complete(SESSION, draftId, {
                kind: "ownership",
                tenantId,
                subscriptionId,
                identityName: "ada@example.com",
              });
              request = { ...request, draftId } as RequestBody;
            }

            const entriesBefore = h.output.entries.length;
            const result = await h.subject.create(request, ACTOR);
            await h.subject.idle();

            if (storedKeys === "refused" && testCase.holdsStoredKey) {
              expect(result.ok ? undefined : result.error.kind).toBe("stored-keys-refused");
              expect(h.store.load().connections).toEqual([]);
              expect(h.output.entries.length).toBe(entriesBefore);
              return;
            }
            if (!result.ok) throw new Error(JSON.stringify(result.error));
            const expectedNames =
              kind === "quick-connect"
                ? []
                : kind === "always-on"
                  ? [...ALWAYS_ON_HELD[adapterType]]
                  : Object.keys(credentials);
            const id = result.value.connection.id;
            expect(result.value.connection.connectionKind).toBe(kind);
            expect(h.store.get(id)?.connection.connectionKind).toBe(kind);
            expect([...result.value.connection.credentialNames].sort()).toEqual(
              [...expectedNames].sort(),
            );
            expect(
              h.storage
                .loadCredentials(id)
                .filter((row) => row.scope === "credential")
                .map((row) => row.setting)
                .sort(),
            ).toEqual([...expectedNames].sort());
          },
        ),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );
});
