// Preservation property test of keyless-connections (tasks.md, task 2; design.md, Property 2,
// "Preservation Requirements", and "Preservation Checking"; bugfix.md 3.1 to 3.6, 3.9 to 3.13,
// and 3.15).
//
// Feature: keyless-connections, Property 2: Preservation - Inputs outside the bug condition
//
// **Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.9, 3.10, 3.11, 3.12, 3.13, 3.15**
//
// Observation first: each property below observes the unfixed backend (F) on inputs for which
// `isBugCondition` of design.md is false, records what F does as golden data in
// `test/support/preservation/<name>.json` (with `RACKWALK_RECORD_PRESERVATION=1`), and otherwise
// replays the recorded inputs and expects the same outputs (`test/support/preservation.ts`). Each
// property has at least 100 inputs drawn from a fixed seed. The test passes on F and must keep
// passing on the fixed backend (F').
//
// The test compiles against F (tasks.md, Overview): it imports only modules that exist before the
// fix and reaches the backend through existing entry points: the admin routes over HTTP, the
// Backend_Configuration as JSON through `validateConfig`, the Inventory_Service over configured
// Cloud_Connections, the Cloud_Sign_In flows, the vault, the pending store, the Audit_Entry
// builder, the RefreshScheduler with the State_Sync, and the Production_Adapters over the fakes of
// `mock-aws-client.ts` and `mock-azure-client.ts`. No request reaches AWS or Azure: the STS, EC2,
// Resource Explorer, CloudWatch, SSO, and SSO OIDC clients and the Azure credential are replaced
// in this file, and the Azure Cloud_Sign_In runs against a recording `fetch`.
//
// What the properties leave out, as the Overview's "Points that these tasks settle" says: the AWS
// `begin` on any `publicUrl` (F' moves every AWS Cloud_Sign_In to the device grant) and the
// `AssumeRole` of saved Cloud_Connections (in C). Where F' adds a field on purpose, the comparison
// leaves that field out, and the property that checks the field is named:
// - `connectionKind: "stored-key"` on the views and saved documents of AWS and Azure
//   Cloud_Connections (design choice 3; Property 10, task 5.5), dropped by `withoutStoredKeyKind`.
//   No other field may change.
// - The AWS Cloud_Sign_In after an access token: on F the token comes through `callback`, whose
//   `CreateToken` of the authorization-code grant is F's own and is not recorded; everything after
//   the token is (criterion 3.2). `signedInWithToken` is the one place that reaches the post-token
//   part; task 10 makes it reach the same part from `poll`, and leaves the recorded requests,
//   steps, names, and renewals as they are.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ADMIN_ROUTES,
  type CloudConnection,
  type CloudConnectionStatus,
  COMPUTE_KINDS,
  type ConnectionId,
  type Entity,
  STATUS_SIGNAL,
} from "@rackwalk/contract";
import Database from "better-sqlite3";
import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  awsRoleCredentialsOf,
  createAwsCloudSignInFlow,
} from "../src/adapters/aws/sign-in-flow.js";
import { DEFAULT_ADAPTER_CONSTRUCTORS } from "../src/adapters/factory.js";
import { PRODUCTION_ADAPTER_CONSTRUCTORS } from "../src/adapters/production-adapters.js";
import {
  type AuditEvent,
  type AuditEventType,
  auditEntryId,
  auditLine,
  buildAuditEntry,
} from "../src/audit/audit-entry.js";
import type {
  CloudSignInContext,
  CloudSignInFlow,
  CloudSignInStep,
} from "../src/auth/cloud-identity/flow.js";
import { PendingCloudSignInStore } from "../src/auth/cloud-identity/flow.js";
import {
  CloudIdentityVault,
  type SessionKey,
  type UserId,
  type VaultEvent,
} from "../src/auth/cloud-identity/vault.js";
import { SecretResolver } from "../src/config/secrets.js";
import { validateConfig } from "../src/config/validate-config.js";
import { entityKey } from "../src/core/keys.js";
import { EXTENSION_MODULES } from "../src/extensions/modules.js";
import type { ConnectionAvailability, TickResult } from "../src/inventory/inventory-service.js";
import { InventoryService } from "../src/inventory/inventory-service.js";
import { resolveLayoutOptions } from "../src/layout/options.js";
import { RefreshScheduler } from "../src/sync/scheduler.js";
import { StateSync, type StateSyncAdapter } from "../src/sync/state-sync.js";
import { createWorldState } from "../src/sync/world-state.js";
import { TEST_ACCESS_CONFIG, withAccessAndAudit } from "./support/access-config.js";
import { arbAuditEvent } from "./support/arb/audit-events.js";
import { FIXTURE_REGISTRY } from "./support/arb/inventory.js";
import {
  arbProviderInstances,
  toAwsMockInstances,
  toAzureMockWorld,
} from "./support/arb/provider.js";
import {
  ALL_VAULT_LOOKUPS,
  arbVaultScenario,
  credentialTag,
  testCredentials,
  VAULT_CONNECTION_IDS,
  VAULT_SESSION_KEYS,
  VAULT_USER_IDS,
} from "./support/arb/vault-events.js";
import {
  AZURE_SIGN_IN_GOLDEN,
  azureSignInCaseArb,
  observeAzureSignIn,
} from "./support/azure-sign-in-observer.js";
import { FakeTime, fakeAdapterRuntime } from "./support/fake-runtime.js";
import { type AwsMockOperation, mockAwsSdk, refuseOperations } from "./support/mock-aws-client.js";
import { type AzureMockApi, mockAzureApis, refuseApis } from "./support/mock-azure-client.js";
import { asJson, checkGolden } from "./support/preservation.js";
import { PRODUCTION_CONNECTION, productionInventory } from "./support/production-inventory.js";
import {
  createSignedInBackend,
  type SignedInBackend,
  type SignedInUser,
} from "./support/signed-in-backend.js";

// ---------------------------------------------------------------------------------------------
// No request reaches AWS or Azure
// ---------------------------------------------------------------------------------------------

type SsoClientName = "sso" | "sso-oidc";

const { fakes } = vi.hoisted(() => ({
  fakes: {
    sts: {
      /** The input of every STS command, in order. */
      calls: [] as Record<string, unknown>[],
      /** Answers `AssumeRole`; undefined refuses every call with `AccessDenied`. */
      answer: undefined as undefined | ((input: Record<string, unknown>) => unknown),
    },
    ec2: {
      /** While true, `DescribeRegions` answers one Region; every other request is refused. */
      answerRegions: false,
      /** The access key ID of each answered `DescribeRegions`, in order. */
      signedWith: [] as string[],
    },
    sso: {
      /** Answers one SSO or SSO OIDC command, or throws; undefined refuses every call. */
      handle: undefined as
        | undefined
        | ((client: SsoClientName, command: string, input: Record<string, unknown>) => unknown),
    },
  },
}));

vi.mock("@aws-sdk/client-sts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sts")>();
  class RecordingStsClient {
    send(command: { readonly input: Record<string, unknown> }): Promise<unknown> {
      fakes.sts.calls.push({ ...command.input });
      const answer = fakes.sts.answer;
      if (answer === undefined) {
        return Promise.reject(
          new actual.STSServiceException({
            name: "AccessDenied",
            $fault: "client",
            $metadata: { httpStatusCode: 403 },
            message: "The recording STS sender refuses the call.",
          }),
        );
      }
      return Promise.resolve(answer({ ...command.input }));
    }
    destroy(): void {}
  }
  return { ...actual, STSClient: RecordingStsClient };
});

vi.mock("@aws-sdk/client-ec2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-ec2")>();
  class FakeEc2Client {
    readonly #accessKeyId: string;
    constructor(config: { readonly credentials?: { readonly accessKeyId?: string } }) {
      this.#accessKeyId = config.credentials?.accessKeyId ?? "";
    }
    send(command: object): Promise<unknown> {
      if (fakes.ec2.answerRegions && command instanceof actual.DescribeRegionsCommand) {
        fakes.ec2.signedWith.push(this.#accessKeyId);
        return Promise.resolve({ Regions: [{ RegionName: "us-east-1" }] });
      }
      return Promise.reject(
        new actual.EC2ServiceException({
          name: "AuthFailure",
          $fault: "client",
          $metadata: { httpStatusCode: 401 },
          message: "The fake EC2 client refuses the call.",
        }),
      );
    }
    destroy(): void {}
  }
  return { ...actual, EC2Client: FakeEc2Client };
});

vi.mock("@aws-sdk/client-resource-explorer-2", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-resource-explorer-2")>();
  class RefusingClient {
    send(): Promise<never> {
      return Promise.reject(new Error("No test reaches AWS Resource Explorer."));
    }
    destroy(): void {}
  }
  return { ...actual, ResourceExplorer2Client: RefusingClient };
});

vi.mock("@aws-sdk/client-cloudwatch", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-cloudwatch")>();
  class RefusingClient {
    send(): Promise<never> {
      return Promise.reject(new Error("No test reaches AWS CloudWatch."));
    }
    destroy(): void {}
  }
  return { ...actual, CloudWatchClient: RefusingClient };
});

vi.mock("@aws-sdk/client-sso", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sso")>();
  class FakeSsoClient {
    async send(command: { readonly input: Record<string, unknown> }): Promise<unknown> {
      const name =
        command instanceof actual.ListAccountRolesCommand
          ? "ListAccountRoles"
          : command instanceof actual.GetRoleCredentialsCommand
            ? "GetRoleCredentials"
            : command.constructor.name;
      const handle = fakes.sso.handle;
      if (handle === undefined) throw new Error("No test reaches AWS IAM Identity Center.");
      return handle("sso", name, { ...command.input });
    }
    destroy(): void {}
  }
  return { ...actual, SSOClient: FakeSsoClient };
});

vi.mock("@aws-sdk/client-sso-oidc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@aws-sdk/client-sso-oidc")>();
  class FakeSsoOidcClient {
    async send(command: { readonly input: Record<string, unknown> }): Promise<unknown> {
      const name =
        command instanceof actual.CreateTokenCommand ? "CreateToken" : command.constructor.name;
      const handle = fakes.sso.handle;
      if (handle === undefined) throw new Error("No test reaches AWS IAM Identity Center.");
      return handle("sso-oidc", name, { ...command.input });
    }
    destroy(): void {}
  }
  return { ...actual, SSOOIDCClient: FakeSsoOidcClient };
});

vi.mock("@azure/identity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@azure/identity")>();
  /** Gives no token, so an Azure read or authentication fails at once without a request. */
  class NoTokenCredential {
    getToken(): Promise<null> {
      return Promise.resolve(null);
    }
  }
  return { ...actual, ClientSecretCredential: NoTokenCredential };
});

// ---------------------------------------------------------------------------------------------
// Shared values and helpers
// ---------------------------------------------------------------------------------------------

/** The fake clock's time at startup: 2026-12-03T09:00:00Z. */
const START = Date.UTC(2026, 11, 3, 9, 0, 0);
const KEY_ENV = "RACKWALK_CREDENTIAL_KEY";
/** A fixed credential key, so that nothing in a run depends on a random key. */
const CREDENTIAL_KEY = Buffer.alloc(32, 7).toString("base64");
const ALL_CONSTRUCTORS = { ...DEFAULT_ADAPTER_CONSTRUCTORS, ...PRODUCTION_ADAPTER_CONSTRUCTORS };
const LONG = 600_000;

/** `value` without the field `connectionKind: "stored-key"` that F' adds on purpose (file header). */
function withoutStoredKeyKind(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutStoredKeyKind);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, field] of Object.entries(value)) {
      if (key === "connectionKind" && field === "stored-key") continue;
      out[key] = withoutStoredKeyKind(field);
    }
    return out;
  }
  return value;
}

/** Replaces every occurrence of each key of `names` in the JSON of `value` by its placeholder. */
function renamed(value: unknown, names: ReadonlyMap<string, string>): unknown {
  if (value === undefined) return value;
  let text = JSON.stringify(value);
  for (const [name, placeholder] of names) {
    text = text.split(name).join(placeholder);
  }
  return JSON.parse(text) as unknown;
}

const nameArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9 -]{0,18}[A-Za-z0-9]$/);
const accountIdArb = fc.stringMatching(/^\d{12}$/);
const roleNameArb = fc.stringMatching(/^[A-Za-z][A-Za-z0-9+=,.@_-]{0,24}$/);
const regionArb = fc.constantFrom("us-east-1", "us-west-2", "eu-west-1", "eu-central-1");
const issuerUrlArb = fc
  .stringMatching(/^[a-z][a-z0-9]{2,12}$/)
  .map((portal) => `https://${portal}.awsapps.com/start`);
const uuidArb = fc.uuid({ version: 4 });

// =============================================================================================
// Stored_Key and simulated administration with no `connectionKinds` section (criteria 3.5, 3.11,
// 3.12), and the read-only Backend_Configuration Cloud_Connections in management (criterion 3.4)
// =============================================================================================

const CONFIGURED_SIM = "configured-sim" as ConnectionId;
const CONFIGURED_AWS = "configured-aws" as ConnectionId;
const UNKNOWN_ID = "00000000-0000-4000-8000-00000000dead";
const ROLE_ARN_ENV = "PRESERVATION_CONFIGURED_ROLE_ARN";

/** The Backend_Configuration of the admin properties: no `connectionKinds` section. */
const ADMIN_CONFIG = {
  refreshIntervalSeconds: 300,
  storage: { credentialKey: { secretRef: { env: KEY_ENV } } },
  cloudConnections: [
    {
      id: CONFIGURED_SIM,
      name: "Configured simulated",
      adapterType: "simulated",
      simulated: {
        seed: 4242,
        regionCount: 1,
        availabilityZonesPerRegion: 1,
        hostsPerAvailabilityZone: 1,
        vmsPerAvailabilityZone: 1,
      },
    },
    {
      id: CONFIGURED_AWS,
      name: "Configured AWS",
      adapterType: "aws",
      credentials: { roleArn: { secretRef: { env: ROLE_ARN_ENV } } },
      cloudSignIn: {
        options: {
          region: "eu-west-1",
          issuerUrl: "https://configured.awsapps.com/start",
          accountId: "111122223333",
        },
      },
    },
  ],
};

const simSettingsArb = fc.record(
  {
    seed: fc.nat({ max: 9_999 }),
    regionCount: fc.integer({ min: 1, max: 2 }),
    availabilityZonesPerRegion: fc.integer({ min: 1, max: 2 }),
    hostsPerAvailabilityZone: fc.integer({ min: 0, max: 2 }),
    vmsPerAvailabilityZone: fc.integer({ min: 0, max: 3 }),
    // Out of range at times (0 to 1,000), which the request names with its range.
    faultRate: fc.constantFrom(0, 2, 5_000),
  },
  {
    requiredKeys: [
      "regionCount",
      "availabilityZonesPerRegion",
      "hostsPerAvailabilityZone",
      "vmsPerAvailabilityZone",
    ],
  },
);

const excludedArb = fc.subarray(["ec2:snapshot", "Microsoft.Compute/disks", "rds:db"]);

const simulatedBodyArb = fc.record(
  {
    adapterType: fc.constant("simulated"),
    name: nameArb,
    simulated: simSettingsArb,
    excludedResourceTypes: excludedArb,
  },
  { requiredKeys: ["adapterType"] },
);

const awsCredentialsArb = fc.oneof(
  fc.record(
    {
      accessKeyId: fc.stringMatching(/^AKIA[A-Z0-9]{16}$/),
      secretAccessKey: fc.stringMatching(/^[A-Za-z0-9/+]{40}$/),
      sessionToken: fc.stringMatching(/^[A-Za-z0-9/+]{20}$/),
    },
    { requiredKeys: ["accessKeyId"] },
  ),
  fc
    .tuple(accountIdArb, roleNameArb)
    .map(([account, role]) => ({ roleArn: `arn:aws:iam::${account}:role/${role}` })),
  // Both forms in one request, which the schema refuses.
  fc.constant({
    roleArn: "arn:aws:iam::123456789012:role/both",
    accessKeyId: "AKIABOTHFORMS0000000",
  }),
  fc.constant({}),
);

const awsBodyArb = fc.record(
  {
    adapterType: fc.constant("aws"),
    name: nameArb,
    credentials: awsCredentialsArb,
    cloudSignIn: fc.record(
      {
        options: fc.record(
          {
            region: regionArb,
            issuerUrl: issuerUrlArb,
            accountId: fc.oneof(accountIdArb, fc.constant("12345")),
          },
          { requiredKeys: [] },
        ),
        credentials: fc.record({ clientSecret: fc.stringMatching(/^[a-z0-9]{12}$/) }),
      },
      { requiredKeys: [] },
    ),
    activityIntervalSeconds: fc.constantFrom(0, 60, 300, 7),
  },
  { requiredKeys: ["adapterType"] },
);

const azureBodyArb = fc.record(
  {
    adapterType: fc.constant("azure"),
    name: nameArb,
    endpoint: fc.constantFrom("https://management.usgovcloudapi.net", "not a url"),
    credentials: fc.record(
      {
        tenantId: uuidArb,
        clientId: uuidArb,
        clientSecret: fc.stringMatching(/^[A-Za-z0-9~._-]{20,32}$/),
        subscriptionId: uuidArb,
      },
      { requiredKeys: [] },
    ),
    cloudSignIn: fc.record(
      {
        options: fc.record({ tenantId: uuidArb, clientId: uuidArb }, { requiredKeys: [] }),
        credentials: fc.record({ clientSecret: fc.stringMatching(/^[a-z0-9]{12}$/) }),
      },
      { requiredKeys: [] },
    ),
    activityIntervalSeconds: fc.constantFrom(0, 120, 9),
  },
  { requiredKeys: ["adapterType"] },
);

/** Complete bodies, which F saves, so that changes, tests, and deletes find saved rows. */
const completeBodyArb = fc.oneof(
  fc.record({
    adapterType: fc.constant("simulated"),
    name: nameArb,
    simulated: fc.record({
      seed: fc.nat({ max: 9_999 }),
      regionCount: fc.integer({ min: 1, max: 2 }),
      availabilityZonesPerRegion: fc.integer({ min: 1, max: 2 }),
      hostsPerAvailabilityZone: fc.integer({ min: 0, max: 2 }),
      vmsPerAvailabilityZone: fc.integer({ min: 0, max: 3 }),
    }),
  }),
  fc.record({
    adapterType: fc.constant("aws"),
    name: nameArb,
    credentials: fc.oneof(
      fc.record({
        accessKeyId: fc.stringMatching(/^AKIA[A-Z0-9]{16}$/),
        secretAccessKey: fc.stringMatching(/^[A-Za-z0-9/+]{40}$/),
      }),
      fc
        .tuple(accountIdArb, roleNameArb)
        .map(([account, role]) => ({ roleArn: `arn:aws:iam::${account}:role/${role}` })),
    ),
    cloudSignIn: fc.record({
      options: fc.record({ region: regionArb, issuerUrl: issuerUrlArb, accountId: accountIdArb }),
    }),
  }),
  fc.record({
    adapterType: fc.constant("azure"),
    name: nameArb,
    credentials: fc.record({
      tenantId: uuidArb,
      clientId: uuidArb,
      clientSecret: fc.stringMatching(/^[A-Za-z0-9~._-]{20,32}$/),
      subscriptionId: uuidArb,
    }),
    cloudSignIn: fc.record({ options: fc.record({ tenantId: uuidArb, clientId: uuidArb }) }),
  }),
);

/** A request body of a create, change, or test, of any adapter type, without a Connection_Kind. */
const bodyArb = fc.oneof(
  { arbitrary: completeBodyArb, weight: 3 },
  { arbitrary: simulatedBodyArb, weight: 1 },
  { arbitrary: awsBodyArb, weight: 1 },
  { arbitrary: azureBodyArb, weight: 1 },
);

type AdminTarget =
  | { readonly kind: "saved"; readonly pick: number }
  | { readonly kind: "configured"; readonly which: 0 | 1 }
  | { readonly kind: "unknown" };

const targetArb: fc.Arbitrary<AdminTarget> = fc.oneof(
  {
    arbitrary: fc.record({ kind: fc.constant("saved" as const), pick: fc.nat({ max: 1_000 }) }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      kind: fc.constant("configured" as const),
      which: fc.constantFrom(0 as const, 1 as const),
    }),
    weight: 1,
  },
  { arbitrary: fc.record({ kind: fc.constant("unknown" as const) }), weight: 1 },
);

type AdminOp =
  | { readonly op: "create"; readonly body: unknown }
  | { readonly op: "change"; readonly target: AdminTarget; readonly body: unknown }
  | { readonly op: "test"; readonly target: AdminTarget | null; readonly body: unknown }
  | { readonly op: "delete"; readonly target: AdminTarget };

const adminOpArb: fc.Arbitrary<AdminOp> = fc.oneof(
  { arbitrary: fc.record({ op: fc.constant("create" as const), body: bodyArb }), weight: 4 },
  {
    arbitrary: fc.record({ op: fc.constant("change" as const), target: targetArb, body: bodyArb }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      op: fc.constant("test" as const),
      target: fc.option(targetArb, { nil: null }),
      body: bodyArb,
    }),
    weight: 1,
  },
  { arbitrary: fc.record({ op: fc.constant("delete" as const), target: targetArb }), weight: 1 },
);

/** What an op answered and changed, with identifiers, times, and Audit_Entry ids replaced. */
interface AdminRun {
  readonly signed: SignedInBackend;
  readonly url: string;
  readonly admin: SignedInUser;
  readonly member: SignedInUser;
  readonly database: Database.Database;
  readonly directory: string;
  /** Every saved identifier, in the order of creation. */
  readonly savedIds: string[];
  /** Each saved identifier and its placeholder. */
  readonly names: Map<string, string>;
}

async function startAdminBackend(): Promise<AdminRun> {
  const directory = mkdtempSync(join(tmpdir(), "rackwalk-preservation-"));
  const sqlitePath = join(directory, "rackwalk.sqlite");
  const { time, ticker } = fakeAdapterRuntime(START);
  const signed = await createSignedInBackend(ADMIN_CONFIG, EXTENSION_MODULES, time, {
    listen: { host: "127.0.0.1", port: 0 },
    sqlitePath,
    timers: time,
    ticker,
    env: {
      [KEY_ENV]: CREDENTIAL_KEY,
      [ROLE_ARN_ENV]: "arn:aws:iam::111122223333:role/configured-reader",
    },
    adapterConstructors: ALL_CONSTRUCTORS,
  });
  const { url } = await signed.start();
  const [adminGroup] = TEST_ACCESS_CONFIG.roleGroups.Administrator;
  const [memberGroup] = TEST_ACCESS_CONFIG.roleGroups.Member;
  const admin = await signed.signIn("Administrator", {
    user: {
      subject: "preservation-admin",
      displayName: "Preservation Admin",
      groups: [adminGroup],
    },
  });
  const member = await signed.signIn("Member", {
    user: {
      subject: "preservation-member",
      displayName: "Preservation Member",
      groups: [memberGroup],
    },
  });
  const database = new Database(sqlitePath, { readonly: true, fileMustExist: true });
  return {
    signed,
    url,
    admin,
    member,
    database,
    directory,
    savedIds: [],
    names: new Map([[UNKNOWN_ID, "<unknown>"]]),
  };
}

async function stopAdminBackend(run: AdminRun | undefined): Promise<void> {
  if (run === undefined) return;
  run.database.close();
  await run.signed.backend.stop();
  rmSync(run.directory, { recursive: true, force: true });
}

function targetId(run: AdminRun, target: AdminTarget): string {
  switch (target.kind) {
    case "saved": {
      const id = run.savedIds[target.pick % Math.max(1, run.savedIds.length)];
      return id ?? UNKNOWN_ID;
    }
    case "configured":
      return target.which === 0 ? CONFIGURED_SIM : CONFIGURED_AWS;
    case "unknown":
      return UNKNOWN_ID;
  }
}

interface HttpAnswer {
  readonly status: number;
  readonly body: unknown;
}

async function request(
  run: AdminRun,
  user: SignedInUser,
  method: "GET" | "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<HttpAnswer> {
  const headers: Record<string, string> = { ...user.headers };
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(`${run.url}${path}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
}

function connectionPath(template: string, id: string): string {
  return template.replace(":connectionId", encodeURIComponent(id));
}

/** The Audit_Entries written since `from`, without their random identifier and time. */
function auditSince(run: AdminRun, from: number): unknown[] {
  return run.signed.auditOutput.entries.slice(from).map((entry) => {
    const { id: _id, timestamp: _timestamp, ...rest } = entry as Record<string, unknown>;
    return rest;
  });
}

/** The saved row of an identifier: its document and the names of its stored secrets. */
function savedRow(run: AdminRun, id: string): unknown {
  const row = run.database
    .prepare("SELECT connection_json, schema_version FROM saved_connection WHERE id = ?")
    .get(id) as { connection_json: string; schema_version: number } | undefined;
  const secrets = run.database
    .prepare(
      "SELECT setting, scope FROM saved_credential WHERE connection_id = ? ORDER BY scope, setting",
    )
    .all(id);
  return {
    document: row === undefined ? null : (JSON.parse(row.connection_json) as unknown),
    schemaVersion: row?.schema_version ?? null,
    secrets,
  };
}

/** Records the identifier of a saved Cloud_Connection that an answer names. */
function noteSaved(run: AdminRun, answer: HttpAnswer): void {
  const connection = (answer.body as { connection?: { id?: unknown } } | null)?.connection;
  const id = connection?.id;
  if (answer.status === 201 && typeof id === "string" && !run.names.has(id)) {
    run.savedIds.push(id);
    run.names.set(id, `<saved-${run.savedIds.length}>`);
  }
}

async function runAdminOp(run: AdminRun, user: SignedInUser, step: AdminOp): Promise<unknown> {
  const before = run.signed.auditOutput.lines.length;
  let answer: HttpAnswer;
  let touched: string | undefined;
  switch (step.op) {
    case "create":
      answer = await request(run, user, "POST", ADMIN_ROUTES.connections, step.body);
      noteSaved(run, answer);
      touched = (answer.body as { connection?: { id?: string } } | null)?.connection?.id;
      break;
    case "change":
      touched = targetId(run, step.target);
      answer = await request(
        run,
        user,
        "PUT",
        connectionPath(ADMIN_ROUTES.connection, touched),
        step.body,
      );
      break;
    case "test":
      if (step.target === null) {
        answer = await request(run, user, "POST", ADMIN_ROUTES.testNew, step.body);
      } else {
        touched = targetId(run, step.target);
        answer = await request(
          run,
          user,
          "POST",
          connectionPath(ADMIN_ROUTES.testExisting, touched),
          step.body,
        );
      }
      break;
    case "delete":
      touched = targetId(run, step.target);
      answer = await request(run, user, "DELETE", connectionPath(ADMIN_ROUTES.connection, touched));
      break;
  }
  await run.signed.backend.administration.idle();
  const observed = {
    status: answer.status,
    body: answer.body,
    audit: auditSince(run, before),
    saved: touched === undefined ? null : savedRow(run, touched),
  };
  return renamed(withoutStoredKeyKind(observed), run.names);
}

describe("Property 2: Stored_Key and simulated administration and non-Administrator requests", () => {
  let run: AdminRun | undefined;

  beforeAll(async () => {
    fakes.sts.answer = undefined;
    fakes.ec2.answerRegions = false;
    run = await startAdminBackend();
  }, LONG);

  afterAll(async () => {
    await stopAdminBackend(run);
  });

  it(
    "decides every create, change, test, and delete as F did, with the same saved documents, views, and Audit_Entries",
    async () => {
      const current = run as AdminRun;
      await checkGolden({
        name: "admin-stored-key-and-simulated",
        property:
          "For any create, change, test, and delete request of a Stored_Key AWS or Azure or a simulated Cloud_Connection, in a deployment without connectionKinds, the answer, the Audit_Entries, and the saved row equal F's; the views list the Backend_Configuration Cloud_Connections as read-only (criteria 3.4, 3.5, 3.11, 3.12).",
        seed: 20_261_203,
        arbitrary: fc.array(adminOpArb, { minLength: 1, maxLength: 4 }),
        observe: async (ops) => {
          const answers: unknown[] = [];
          for (const op of ops) answers.push(await runAdminOp(current, current.admin, op));
          const views = await request(current, current.admin, "GET", ADMIN_ROUTES.connections);
          const configured = (views.body as { definedInConfiguration?: boolean }[]).filter(
            (view) => view.definedInConfiguration === true,
          );
          return { answers, configured: withoutStoredKeyKind(configured) };
        },
      });
    },
    LONG,
  );

  it(
    "answers every create, change, or delete of a Member with F's authorization error",
    async () => {
      const current = run as AdminRun;
      await checkGolden({
        name: "admin-member-requests",
        property:
          "For any create, change, or delete request by a Member, the answer and the Audit_Entry equal F's, and nothing is saved (criterion 3.11).",
        seed: 20_261_204,
        arbitrary: fc.oneof(
          fc.record({ op: fc.constant("create" as const), body: bodyArb }),
          fc.record({ op: fc.constant("change" as const), target: targetArb, body: bodyArb }),
          fc.record({ op: fc.constant("delete" as const), target: targetArb }),
        ),
        observe: (op) => runAdminOp(current, current.member, op),
      });
    },
    LONG,
  );
});

// =============================================================================================
// Configuration loading (criterion 3.4)
// =============================================================================================

const secretRefArb = fc.oneof(
  {
    arbitrary: fc.stringMatching(/^[A-Z][A-Z0-9_]{2,15}$/).map((env) => ({ secretRef: { env } })),
    weight: 30,
  },
  { arbitrary: fc.constant({ secretRef: { store: "rackwalk/reader" } }), weight: 3 },
  // A plain-text credential, which aborts startup.
  { arbitrary: fc.stringMatching(/^[A-Za-z0-9]{8,20}$/), weight: 1 },
  // A malformed reference.
  { arbitrary: fc.constant({ secretRef: {} }), weight: 1 },
);

/** Configured identifiers: mostly distinct, at times the same, which aborts startup. */
const configIdArb = fc.oneof(
  { arbitrary: fc.stringMatching(/^[a-z][a-z0-9-]{2,12}$/), weight: 6 },
  {
    arbitrary: fc.constantFrom("lab", "aws-demo", "c11dfe5b-6ef4-4d46-bc2f-8b0324f20efa"),
    weight: 1,
  },
);

const configEntryArb = fc.oneof(
  fc.record(
    {
      id: configIdArb,
      name: nameArb,
      adapterType: fc.constant("simulated"),
      simulated: simSettingsArb,
    },
    { requiredKeys: ["id", "name", "adapterType", "simulated"] },
  ),
  fc.record(
    {
      id: configIdArb,
      name: nameArb,
      adapterType: fc.constant("aws"),
      credentials: fc.oneof(
        fc.record({ roleArn: secretRefArb }),
        fc.record({ accessKeyId: secretRefArb, secretAccessKey: secretRefArb }),
      ),
      cloudSignIn: fc.record({
        options: fc.record({ region: regionArb, issuerUrl: issuerUrlArb, accountId: accountIdArb }),
      }),
      activityIntervalSeconds: fc.constantFrom(0, 60, 300, 7),
    },
    { requiredKeys: ["id", "name", "adapterType", "credentials"] },
  ),
  fc.record(
    {
      id: configIdArb,
      name: nameArb,
      adapterType: fc.constant("azure"),
      credentials: fc.record({
        tenantId: secretRefArb,
        clientId: secretRefArb,
        clientSecret: secretRefArb,
        subscriptionId: secretRefArb,
      }),
      cloudSignIn: fc.record(
        {
          options: fc.record({ tenantId: uuidArb, clientId: uuidArb }),
          credentials: fc.record({ clientSecret: secretRefArb }),
        },
        { requiredKeys: ["options"] },
      ),
    },
    { requiredKeys: ["id", "name", "adapterType", "credentials"] },
  ),
);

/** A Cloud_Connection of an adapter type that the build does not provide. */
const unknownAdapterEntryArb = fc.record({
  id: configIdArb,
  name: nameArb,
  adapterType: fc.constant("gcp"),
});

const configDocumentArb = fc.record(
  {
    refreshIntervalSeconds: fc.constantFrom(5, 30, 60, 120, 300, 1, 999),
    cloudConnections: fc.array(
      fc.oneof(
        { arbitrary: configEntryArb, weight: 12 },
        { arbitrary: unknownAdapterEntryArb, weight: 1 },
      ),
      { maxLength: 3 },
    ),
  },
  { requiredKeys: ["cloudConnections"] },
);

describe("Property 2: configuration loading without connectionKinds", () => {
  it("loads every Backend_Configuration without connectionKinds as F did, or aborts with F's faults", async () => {
    await checkGolden({
      name: "config-loading",
      property:
        "For any Backend_Configuration without connectionKinds, the load result, the startup abort for a plain-text credential, and the loaded Cloud_Connections equal F's (criterion 3.4).",
      seed: 20_261_205,
      arbitrary: configDocumentArb,
      observe: (document) => {
        const result = validateConfig(withAccessAndAudit(document), EXTENSION_MODULES, {
          plainHttpForTests: true,
        });
        return result.ok
          ? {
              ok: true,
              refreshInterval: result.config.refreshInterval,
              operationTimeout: result.config.operationTimeout,
              cloudConnections: result.config.cloudConnections,
            }
          : { ok: false, faults: result.faults };
      },
    });
  });
});

// =============================================================================================
// Backend_Configuration AssumeRole (criteria 3.4, 3.15)
// =============================================================================================

interface ConfiguredAwsCase {
  readonly connections: readonly {
    readonly id: string;
    readonly name: string;
    readonly accountId: string;
    readonly roleName: string;
    readonly withSignIn: boolean;
  }[];
  /** The lifetime of the assumed-role credentials in minutes, or null for no `Expiration`. */
  readonly lifetimeMinutes: number | null;
  /** How many requests run at once at renewal. */
  readonly concurrent: number;
}

const configuredAwsCaseArb: fc.Arbitrary<ConfiguredAwsCase> = fc.record({
  connections: fc.uniqueArray(
    fc.record({
      id: fc.stringMatching(/^[a-z][a-z0-9-]{1,20}$/),
      name: nameArb,
      accountId: accountIdArb,
      roleName: roleNameArb,
      withSignIn: fc.boolean(),
    }),
    { minLength: 1, maxLength: 2, selector: (entry) => entry.id },
  ),
  lifetimeMinutes: fc.option(fc.integer({ min: 15, max: 720 }), { nil: null }),
  concurrent: fc.integer({ min: 2, max: 4 }),
});

async function observeConfiguredAssumeRole(input: ConfiguredAwsCase): Promise<unknown> {
  const env: Record<string, string> = {};
  const document = {
    cloudConnections: input.connections.map((entry, index) => {
      env[`ROLE_ARN_${index}`] = `arn:aws:iam::${entry.accountId}:role/${entry.roleName}`;
      return {
        id: entry.id,
        name: entry.name,
        adapterType: "aws",
        credentials: { roleArn: { secretRef: { env: `ROLE_ARN_${index}` } } },
        ...(entry.withSignIn
          ? {
              cloudSignIn: {
                options: {
                  region: "eu-west-1",
                  issuerUrl: "https://configured.awsapps.com/start",
                  accountId: entry.accountId,
                },
              },
            }
          : {}),
      };
    }),
  };
  const loaded = validateConfig(withAccessAndAudit(document), EXTENSION_MODULES, {
    plainHttpForTests: true,
  });
  if (!loaded.ok) return { loaded: false, faults: loaded.faults };

  const { runtime, time } = fakeAdapterRuntime(START);
  let issued = 0;
  fakes.sts.calls.splice(0);
  fakes.ec2.signedWith.splice(0);
  fakes.ec2.answerRegions = true;
  fakes.sts.answer = () => {
    issued += 1;
    return {
      Credentials: {
        AccessKeyId: `ASIAPRESERVATION${issued}`,
        SecretAccessKey: `secret-${issued}`,
        SessionToken: `session-${issued}`,
        ...(input.lifetimeMinutes === null
          ? {}
          : { Expiration: new Date(time.now() + input.lifetimeMinutes * 60_000) }),
      },
    };
  };
  const service = new InventoryService({
    registry: loaded.config.registry,
    runtime,
    secrets: new SecretResolver({ env }),
    constructors: PRODUCTION_ADAPTER_CONSTRUCTORS,
  });
  const registered = await service.load(loaded.config.cloudConnections);
  if (!registered.ok) return { loaded: false, faults: registered.faults };

  const steps: { readonly step: string; readonly sts: unknown[]; readonly results: unknown[] }[] =
    [];
  const step = async (name: string, run: () => Promise<unknown[]>) => {
    const from = fakes.sts.calls.length;
    const results = await run();
    steps.push({ step: name, sts: fakes.sts.calls.slice(from), results });
  };
  const adapters = input.connections.map((entry) => {
    const connection = service.connection(entry.id as ConnectionId);
    if (connection === undefined) throw new Error(`${entry.id} is not registered`);
    return connection.adapter;
  });
  // The first full read resolves the credentials, then requests at once share one AssumeRole.
  await step("tick", async () => {
    const results: unknown[] = [];
    for (const entry of input.connections) {
      const result = await service.tick(entry.id as ConnectionId);
      results.push(result.outcome);
    }
    return results;
  });
  await step("concurrent", () =>
    Promise.all(
      adapters.flatMap((adapter) =>
        Array.from({ length: input.concurrent }, () => adapter.authenticate()),
      ),
    ),
  );
  // The credentials are kept until five minutes before they expire, then renewed once.
  const lifetime = (input.lifetimeMinutes ?? 60) * 60_000;
  const renewAt = START + lifetime - 5 * 60_000;
  time.advance(renewAt - 1 - time.now());
  await step("before-renewal", () =>
    Promise.all(adapters.map((adapter) => adapter.authenticate())),
  );
  time.advance(1);
  await step("at-renewal", () =>
    Promise.all(
      adapters.flatMap((adapter) =>
        Array.from({ length: input.concurrent }, () => adapter.authenticate()),
      ),
    ),
  );
  fakes.sts.answer = undefined;
  fakes.ec2.answerRegions = false;
  return { loaded: true, steps, signedWith: [...fakes.ec2.signedWith] };
}

describe("Property 2: the AssumeRole of Backend_Configuration Cloud_Connections", () => {
  it(
    "sends F's AssumeRole input for a configured roleArn, shares it among concurrent requests, and renews it five minutes before expiry",
    async () => {
      await checkGolden({
        name: "configured-assume-role",
        property:
          "For any configured AWS Cloud_Connection with a roleArn and no externalId Secret_Reference, the AssumeRoleCommand input equals F's; concurrent requests share one AssumeRole, which is renewed five minutes before expiry (criteria 3.4, 3.15).",
        seed: 20_261_206,
        arbitrary: configuredAwsCaseArb,
        observe: observeConfiguredAssumeRole,
      });
    },
    LONG,
  );
});

// =============================================================================================
// The AWS Cloud_Sign_In after an access token (criterion 3.2)
// =============================================================================================

interface AwsTokenCase {
  readonly region: string;
  readonly accountId: string;
  readonly roles: readonly string[];
  readonly pageSize: number;
  readonly refreshToken: boolean;
  readonly rolesError: boolean;
  readonly credentialsAnswer: "full" | "missing" | "error";
  readonly pick: number;
  readonly pickUnknown: boolean;
  readonly renew: "ok" | "rotate" | "token-error" | "credentials-error";
  readonly lifetimeSeconds: number;
}

const awsTokenCaseArb: fc.Arbitrary<AwsTokenCase> = fc.record({
  region: regionArb,
  accountId: accountIdArb,
  roles: fc.oneof(
    { arbitrary: fc.constant([] as string[]), weight: 1 },
    { arbitrary: fc.uniqueArray(roleNameArb, { minLength: 1, maxLength: 1 }), weight: 2 },
    { arbitrary: fc.uniqueArray(roleNameArb, { minLength: 2, maxLength: 5 }), weight: 3 },
  ),
  pageSize: fc.integer({ min: 1, max: 3 }),
  refreshToken: fc.constantFrom(true, true, true, false),
  rolesError: fc.constantFrom(false, false, false, false, false, false, false, true),
  credentialsAnswer: fc.constantFrom<AwsTokenCase["credentialsAnswer"]>(
    "full",
    "full",
    "full",
    "full",
    "full",
    "full",
    "missing",
    "error",
  ),
  pick: fc.nat({ max: 10 }),
  pickUnknown: fc.constantFrom(false, false, false, false, true),
  renew: fc.constantFrom<AwsTokenCase["renew"]>(
    "ok",
    "ok",
    "ok",
    "rotate",
    "rotate",
    "rotate",
    "token-error",
    "credentials-error",
  ),
  lifetimeSeconds: fc.integer({ min: 900, max: 43_200 }),
});

/** The CloudSignInContext of the AWS Cloud_Sign_In of a case; the options are F's settings. */
function awsContext(input: AwsTokenCase): CloudSignInContext {
  return {
    purpose: "connect",
    connection: {
      id: "aws-preservation" as ConnectionId,
      name: "AWS preservation",
      adapterType: "aws",
      credentials: {},
      capabilityRemovals: [],
      excludedResourceTypes: [],
    } satisfies CloudConnection,
    settings: {
      options: {
        region: input.region,
        issuerUrl: "https://preservation.awsapps.com/start",
        accountId: input.accountId,
      },
      credentials: {},
    },
    user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
    groups: [],
    pendingId: "pending-preservation",
    callbackUrl: "http://127.0.0.1:8081/auth/cloud/callback",
  };
}

/**
 * The step of the AWS Cloud_Sign_In once IAM Identity Center issued the access token of the case
 * (file header). On F the token came through `callback`; since task 10 it comes through `poll`,
 * from a flow state as `begin` leaves it, and reaches the same post-token part.
 */
async function signedInWithToken(
  flow: CloudSignInFlow,
  ctx: CloudSignInContext,
  input: AwsTokenCase,
): Promise<CloudSignInStep> {
  const device = {
    stage: "device",
    region: input.region,
    accountId: input.accountId,
    clientId: "preservation-client",
    clientSecret: "preservation-client-secret",
    deviceCode: "preservation-device-code",
    url: "https://device.sso.example.com/?user_code=ABCD-EFGH",
    userCode: "ABCD-EFGH",
    intervalMs: 5_000,
    expiresAt: START + 600_000,
  };
  if (flow.poll === undefined) throw new Error("The AWS flow has no poll.");
  return flow.poll(ctx, device);
}

function awsStepSummary(step: CloudSignInStep): unknown {
  switch (step.kind) {
    case "failed":
      return { kind: step.kind, reason: step.reason };
    case "choose":
      return { kind: step.kind, choices: step.choices };
    case "connected":
      return {
        kind: step.kind,
        identityName: step.identityName,
        expiresAt: step.expiresAt,
        renewable: step.renewable,
        role: awsRoleCredentialsOf(step.credentials) ?? null,
      };
    default:
      return { kind: step.kind };
  }
}

function providerError(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

async function observeAwsAfterToken(input: AwsTokenCase): Promise<unknown> {
  const requests: unknown[] = [];
  let credentialCalls = 0;
  let renewing = false;
  fakes.sso.handle = (client, command, commandInput) => {
    // The grant that issues the first access token: F's authorization code, F''s device code.
    const isAuthorizationCode =
      client === "sso-oidc" &&
      command === "CreateToken" &&
      (commandInput["grantType"] === "authorization_code" ||
        commandInput["grantType"] === "urn:ietf:params:oauth:grant-type:device_code");
    // F's own grant (file header): not recorded.
    if (!isAuthorizationCode) requests.push({ client, command, input: commandInput });
    if (client === "sso-oidc" && command === "CreateToken") {
      if (isAuthorizationCode) {
        return {
          accessToken: "access-1",
          tokenType: "Bearer",
          expiresIn: 3_600,
          ...(input.refreshToken ? { refreshToken: "refresh-1" } : {}),
        };
      }
      renewing = true;
      if (input.renew === "token-error") {
        throw providerError("InvalidGrantException", "The refresh token is invalid.");
      }
      return {
        accessToken: "access-2",
        tokenType: "Bearer",
        expiresIn: 3_600,
        ...(input.renew === "rotate" ? { refreshToken: "refresh-2" } : {}),
      };
    }
    if (client === "sso" && command === "ListAccountRoles") {
      if (input.rolesError) {
        throw providerError("UnauthorizedException", "Session token not found or invalid");
      }
      const start = Number(commandInput["nextToken"] ?? "0") || 0;
      const page = input.roles.slice(start, start + input.pageSize);
      return {
        roleList: page.map((roleName) => ({ roleName, accountId: input.accountId })),
        ...(start + input.pageSize < input.roles.length
          ? { nextToken: String(start + input.pageSize) }
          : {}),
      };
    }
    if (client === "sso" && command === "GetRoleCredentials") {
      credentialCalls += 1;
      if (renewing && input.renew === "credentials-error") {
        throw providerError("UnauthorizedException", "Session token not found or invalid");
      }
      if (!renewing && input.credentialsAnswer === "error") {
        throw providerError("ResourceNotFoundException", "No access");
      }
      if (!renewing && input.credentialsAnswer === "missing") {
        return { roleCredentials: { accessKeyId: "ASIAONLYTHEKEY" } };
      }
      return {
        roleCredentials: {
          accessKeyId: `ASIA${String(commandInput["roleName"]).length}X${credentialCalls}`,
          secretAccessKey: `role-secret-${credentialCalls}`,
          sessionToken: `role-session-${credentialCalls}`,
          expiration: START + credentialCalls * input.lifetimeSeconds * 1_000,
        },
      };
    }
    throw new Error(`The fake answers no ${client} ${command}.`);
  };
  try {
    const flow = createAwsCloudSignInFlow();
    const ctx = awsContext(input);
    const afterToken = await signedInWithToken(flow, ctx, input);
    let final = afterToken;
    let chosen: unknown = null;
    if (afterToken.kind === "choose" && flow.choose !== undefined) {
      const roleName = input.pickUnknown
        ? "NotAHeldRole"
        : (input.roles[input.pick % input.roles.length] ?? "");
      final = await flow.choose(ctx, afterToken.flowState, roleName);
      chosen = { roleName, step: awsStepSummary(final) };
    }
    let renewal: unknown = null;
    if (final.kind === "connected" && flow.renew !== undefined) {
      const renewed = await flow.renew(final.credentials);
      renewal =
        renewed.outcome === "ok"
          ? {
              outcome: renewed.outcome,
              expiresAt: renewed.expiresAt,
              role: awsRoleCredentialsOf(renewed.credentials) ?? null,
            }
          : renewed;
    }
    return { afterToken: awsStepSummary(afterToken), chosen, renewal, requests };
  } finally {
    fakes.sso.handle = undefined;
  }
}

describe("Property 2: the AWS Cloud_Sign_In after an access token", () => {
  it("lists the roles, connects, chooses, names the Cloud_Identity, and renews as F did", async () => {
    await checkGolden({
      name: "aws-sign-in-after-token",
      property:
        "For any role list of zero, one, or several roles, with and without a refresh token, the provider requests after the access token, the resulting step, the no-role message, the Cloud_Identity name <role> in AWS account <id>, and the renewal equal F's (criterion 3.2).",
      seed: 20_261_207,
      arbitrary: awsTokenCaseArb,
      observe: observeAwsAfterToken,
    });
  });
});

// =============================================================================================
// The Azure Cloud_Sign_In without a Rackwalk_Entra_App (criterion 3.1)
// =============================================================================================

describe("Property 2: the Azure Cloud_Sign_In without a Rackwalk_Entra_App", () => {
  it("sends F's authorize URL, token requests, and renewal requests for any tenant, client, and endpoint", async () => {
    await checkGolden({
      ...AZURE_SIGN_IN_GOLDEN,
      arbitrary: azureSignInCaseArb,
      observe: (input) => observeAzureSignIn(input),
    });
  });
});

// =============================================================================================
// Cloud_Connection_Status (criteria 3.9, 3.13)
// =============================================================================================

const SCHEDULED = "scheduled" as ConnectionId;
type ScriptedOutcome = "ok" | "provider-error" | "rate-limited" | "unavailable";

interface SchedulerCase {
  readonly intervalSeconds: number;
  readonly script: readonly ScriptedOutcome[];
  readonly intervals: number;
}

const schedulerCaseArb: fc.Arbitrary<SchedulerCase> = fc.record({
  intervalSeconds: fc.integer({ min: 5, max: 60 }),
  script: fc.array(
    fc.constantFrom<ScriptedOutcome>("ok", "provider-error", "rate-limited", "unavailable"),
    {
      minLength: 1,
      maxLength: 30,
    },
  ),
  intervals: fc.integer({ min: 1, max: 4 }),
});

const AVAILABLE: ConnectionAvailability = { unavailable: false, connectionErrors: [] };

function scriptedEntities(at: number): Entity[] {
  const signals = [{ name: STATUS_SIGNAL, value: "ok", reportedAt: at }];
  const base = { region: "region-1", availabilityZone: "zone-a", healthSignals: signals };
  return [
    {
      ...base,
      key: entityKey(SCHEDULED, "h1"),
      providerId: "h1",
      kind: COMPUTE_KINDS.host,
      name: "h1",
      fields: {},
    },
  ];
}

function scriptedResult(outcome: ScriptedOutcome, at: number): TickResult {
  switch (outcome) {
    case "ok":
      return {
        outcome: "refreshed",
        connectionId: SCHEDULED,
        refresh: {
          inventory: {
            connectionId: SCHEDULED,
            regions: [{ name: "region-1" }],
            availabilityZones: [{ name: "zone-a", region: "region-1" }],
            entities: scriptedEntities(at),
            components: [],
            links: [],
          },
          order: { basis: "sequence", value: at },
        },
        superseded: [],
        availability: AVAILABLE,
      };
    case "provider-error":
    case "rate-limited":
      return {
        outcome: "read-failed",
        connectionId: SCHEDULED,
        failure:
          outcome === "rate-limited"
            ? { outcome: "rate-limited", problem: "Too many requests." }
            : { outcome: "provider-error", problem: "The provider answered 503." },
        availability: AVAILABLE,
      };
    case "unavailable": {
      const problem = "The provider rejected the authentication of the Cloud_Connection: denied";
      return {
        outcome: "unavailable",
        connectionId: SCHEDULED,
        availability: {
          unavailable: true,
          unavailableError: problem,
          connectionErrors: [
            { kind: "connection-error", connectionId: SCHEDULED, cause: "authentication", problem },
          ],
        },
      };
    }
  }
}

const NO_READS: StateSyncAdapter = {
  readOne: () => Promise.resolve({ outcome: "provider-error", problem: "No read is scripted." }),
};

async function observeScheduler(input: SchedulerCase): Promise<unknown> {
  const interval = input.intervalSeconds * 1_000;
  const time = new FakeTime(START);
  const statuses: { at: number; step: string; status: CloudConnectionStatus }[] = [];
  const sync = new StateSync({
    clock: time,
    timers: time,
    storage: { saveLayout: () => {} },
    sink: (emission) =>
      statuses.push({
        at: time.now() - START,
        step: emission.step,
        status: emission.state.connectionStatus,
      }),
  });
  sync.addConnection(
    createWorldState({
      connectionId: SCHEDULED,
      settings: {
        registry: FIXTURE_REGISTRY,
        layoutOptions: resolveLayoutOptions({
          registry: FIXTURE_REGISTRY,
          config: {},
          layoutDefinition: null,
        }),
        layoutDefinitions: [],
        configuredRules: [],
      },
      capabilitySet: FIXTURE_REGISTRY.features.map(({ id }) => id),
      refreshInterval: interval,
    }),
    NO_READS,
  );
  const calls: number[] = [];
  const inventory = {
    tick: (): Promise<TickResult> => {
      const at = time.now();
      const outcome = input.script[calls.length] ?? "ok";
      calls.push(at - START);
      return Promise.resolve(scriptedResult(outcome, at));
    },
  };
  const scheduler = new RefreshScheduler({
    inventory,
    sync,
    clock: time,
    timers: time,
    connections: [{ connectionId: SCHEDULED, refreshInterval: interval }],
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  scheduler.start();
  const end = time.now() + input.intervals * interval + 1_000;
  await flush();
  while (time.now() < end) {
    time.advance(Math.min(1_000, end - time.now()));
    await flush();
  }
  await scheduler.stop();
  const state = sync.state(SCHEDULED);
  return {
    calls,
    statuses,
    final: state?.connectionStatus ?? null,
    connectionErrors: state?.problems.connectionErrors ?? null,
  };
}

describe("Property 2: Cloud_Connection_Status of Cloud_Connections that are not Quick_Connect", () => {
  it(
    "gives every scheduler run F's statuses and records, authentication failures and recoveries included",
    async () => {
      await checkGolden({
        name: "scheduler-status",
        property:
          "For any scheduler run of a Cloud_Connection that is not Quick_Connect, including authentication failures and recoveries, every Cloud_Connection_Status, the refresh attempts, and every recorded connection error equal F's (criteria 3.9, 3.13).",
        seed: 20_261_209,
        arbitrary: schedulerCaseArb,
        observe: observeScheduler,
      });
    },
    LONG,
  );
});

// =============================================================================================
// Operations isolation: credentialsFor (criterion 3.3)
// =============================================================================================

/** A vault event as JSON: its credentials by their tag. */
type EncodedVaultEvent = Record<string, unknown>;

const encodedVaultScenarioArb: fc.Arbitrary<EncodedVaultEvent[]> = arbVaultScenario.map(
  ({ events }) =>
    events
      .filter(
        (event) =>
          event.kind === "connect" || event.kind === "disconnect" || event.kind === "end-session",
      )
      .map((event) => {
        if (event.kind !== "connect") return { ...event };
        const { credentials, ...record } = event.record;
        return { ...event, record: { ...record, tag: credentialTag(credentials) } };
      }),
);

function decodedVaultEvent(encoded: EncodedVaultEvent): VaultEvent {
  if (encoded["kind"] !== "connect") return encoded as unknown as VaultEvent;
  const { tag, ...record } = encoded["record"] as Record<string, unknown> & { tag: string };
  return {
    ...(encoded as object),
    record: { ...record, credentials: testCredentials(tag) },
  } as unknown as VaultEvent;
}

async function observeVault(encoded: readonly EncodedVaultEvent[]): Promise<unknown> {
  const events = encoded.map(decodedVaultEvent);
  const first = events.find((event) => event.kind === "connect");
  const time = new FakeTime(first?.kind === "connect" ? first.record.issuedAt : START);
  const vault = new CloudIdentityVault({
    clock: time,
    timers: time,
    connections: () => [],
    flowFor: () => undefined,
  });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  const readable = () =>
    ALL_VAULT_LOOKUPS.flatMap(({ key, userId, connectionId }) => {
      const tag = credentialTag(vault.credentialsFor(key, userId, connectionId));
      return tag === undefined
        ? []
        : [
            `s${VAULT_SESSION_KEYS.indexOf(key)}/u${VAULT_USER_IDS.indexOf(userId)}/c${VAULT_CONNECTION_IDS.indexOf(connectionId)}=${tag}`,
          ];
    });
  const after: string[][] = [];
  for (const event of events) {
    if (event.kind === "connect") {
      // The vault's expiry and renewal timers run up to the event's time.
      if (event.record.issuedAt > time.now()) time.advance(event.record.issuedAt - time.now());
      await flush();
      const { record } = event;
      vault.connect(
        event.key as SessionKey,
        event.userId as UserId,
        event.connectionId,
        {
          kind: "connected",
          identityName: record.identityName,
          credentials: record.credentials,
          ...(record.expiresAt === undefined ? {} : { expiresAt: record.expiresAt }),
          renewable: record.renewable,
        },
        record.issuedAt,
      );
    } else if (event.kind === "disconnect") {
      await vault.disconnect(event.key, event.connectionId);
    } else if (event.kind === "end-session") {
      await vault.endSession(event.key);
    }
    after.push(readable());
  }
  return after;
}

describe("Property 2: Operations isolation", () => {
  it("gives the same credentialsFor answer as F for every Session, User, and Cloud_Connection", async () => {
    await checkGolden({
      name: "vault-credentials-for",
      property:
        "For any sequence of Cloud_Identity connects, disconnects, expiries, and Session ends, credentialsFor gives the same answer as F for every Session, User, and Cloud_Connection after every event (criterion 3.3).",
      seed: 20_261_210,
      arbitrary: encodedVaultScenarioArb,
      observe: observeVault,
    });
  });
});

// =============================================================================================
// Pending Cloud_Sign_Ins (criterion 3.6)
// =============================================================================================

type PendingOp =
  | { readonly op: "open"; readonly session: number; readonly connection: number }
  | { readonly op: "open-many"; readonly session: number; readonly count: number }
  | { readonly op: "advance"; readonly ms: number }
  | { readonly op: "find" | "take"; readonly session: number; readonly ref: number }
  | {
      readonly op: "update";
      readonly session: number;
      readonly ref: number;
      readonly state: string;
    }
  | { readonly op: "end-session"; readonly session: number };

const sessionIndexArb = fc.integer({ min: 0, max: 2 });

const pendingOpArb: fc.Arbitrary<PendingOp> = fc.oneof(
  {
    arbitrary: fc.record({
      op: fc.constant("open" as const),
      session: sessionIndexArb,
      connection: fc.integer({ min: 0, max: 1 }),
    }),
    weight: 5,
  },
  {
    arbitrary: fc.record({
      op: fc.constant("open-many" as const),
      session: sessionIndexArb,
      count: fc.integer({ min: 990, max: 1_010 }),
    }),
    weight: 1,
  },
  {
    arbitrary: fc.record({
      op: fc.constant("advance" as const),
      ms: fc.oneof(
        fc.integer({ min: 1, max: 120_000 }),
        fc.integer({ min: 599_000, max: 601_000 }),
      ),
    }),
    weight: 3,
  },
  {
    arbitrary: fc.record({
      op: fc.constantFrom("find" as const, "take" as const),
      session: sessionIndexArb,
      ref: fc.nat({ max: 6 }),
    }),
    weight: 4,
  },
  {
    arbitrary: fc.record({
      op: fc.constant("update" as const),
      session: sessionIndexArb,
      ref: fc.nat({ max: 6 }),
      state: fc.constantFrom("choose", "begun", "device"),
    }),
    weight: 2,
  },
  {
    arbitrary: fc.record({ op: fc.constant("end-session" as const), session: sessionIndexArb }),
    weight: 1,
  },
);

const PENDING_SESSIONS = VAULT_SESSION_KEYS.slice(0, 3);
const PENDING_CONNECTIONS = ["aws-prod", "azure-dev"] as ConnectionId[];

function observePending(ops: readonly PendingOp[]): unknown {
  const time = new FakeTime(START);
  let drawn = 0;
  const store = new PendingCloudSignInStore({
    clock: time,
    randomBytes: (size) => {
      drawn += 1;
      const bytes = Buffer.alloc(size);
      bytes.writeUInt32BE(drawn, 0);
      return bytes;
    },
  });
  const opened: string[] = [];
  const session = (index: number) => PENDING_SESSIONS[index] as SessionKey;
  // Mostly one of the latest pending sign-ins, at times one long gone.
  const idOf = (ref: number) =>
    opened[opened.length - 1 - (ref % Math.max(1, opened.length))] ?? "none";
  const summary = (pending: ReturnType<PendingCloudSignInStore["find"]>) =>
    pending === undefined
      ? null
      : {
          ref: opened.indexOf(pending.id),
          session: PENDING_SESSIONS.indexOf(pending.sessionKey),
          connectionId: pending.connectionId,
          flowState: pending.flowState ?? null,
          createdAt: pending.createdAt - START,
        };
  return ops.map((op) => {
    let result: unknown = null;
    switch (op.op) {
      case "open":
        opened.push(
          store.open(session(op.session), PENDING_CONNECTIONS[op.connection] as ConnectionId).id,
        );
        break;
      case "open-many":
        for (let index = 0; index < op.count; index += 1) {
          opened.push(store.open(session(op.session), PENDING_CONNECTIONS[0] as ConnectionId).id);
          time.advance(1);
        }
        break;
      case "advance":
        time.advance(op.ms);
        break;
      case "find":
        result = summary(store.find(session(op.session), idOf(op.ref)));
        break;
      case "take":
        result = summary(store.take(session(op.session), idOf(op.ref)));
        break;
      case "update":
        result = store.update(session(op.session), idOf(op.ref), { step: op.state });
        break;
      case "end-session":
        store.endSession(session(op.session));
        break;
    }
    return { result, size: store.size };
  });
}

describe("Property 2: pending Cloud_Sign_Ins", () => {
  it("keeps F's 10-minute life, the 1,000 limit with the oldest dropped first, and the lookup only from the starting Session", async () => {
    await checkGolden({
      name: "pending-cloud-sign-ins",
      property:
        "For any sequence of opens, lookups, updates, takes, Session ends, and elapsed times, the pending Cloud_Sign_In store answers as F: a 10-minute life, at most 1,000 with the oldest dropped first, and a lookup only from the starting Session (criterion 3.6).",
      seed: 20_261_211,
      arbitrary: fc.array(pendingOpArb, { minLength: 1, maxLength: 25 }),
      observe: observePending,
    });
  });
});

// =============================================================================================
// Audit_Entries (criterion 3.10)
// =============================================================================================

/** The event types that exist before the fix, named here so that later types do not join them. */
const PRE_FIX_EVENT_TYPES: readonly AuditEventType[] = [
  "sign-in",
  "sign-in-failed",
  "sign-out",
  "session-timeout",
  "session-end",
  "cloud-sign-in",
  "cloud-sign-in-failed",
  "cloud-identity-disconnected",
  "cloud-identity-expired",
  "authorization-error",
  "cloud-connection-created",
  "cloud-connection-create-failed",
  "cloud-connection-changed",
  "cloud-connection-change-failed",
  "cloud-connection-deleted",
  "cloud-connection-delete-failed",
  "layout-definition-applied",
  "layout-definition-apply-failed",
  "topology-definition-applied",
  "topology-definition-apply-failed",
];

const AUDIT_ID = auditEntryId("6f1c2d3e-4b5a-4c6d-8e7f-0a1b2c3d4e5f");

describe("Property 2: Audit_Entries of the events that exist before the fix", () => {
  it("writes F's Audit_Entry for every such event", async () => {
    await checkGolden({
      name: "audit-entries",
      property:
        "For any event of a type that exists before the fix, the Audit_Entry line equals F's (criterion 3.10).",
      seed: 20_261_212,
      numRuns: 200,
      arbitrary: arbAuditEvent({ types: PRE_FIX_EVENT_TYPES, smuggleSecrets: false }),
      observe: (event, index) =>
        auditLine(buildAuditEntry(event as AuditEvent, AUDIT_ID, START + index * 1_000)),
    });
  });
});

// =============================================================================================
// Production_Adapter reads (criterion 3.13)
// =============================================================================================

const AWS_REFUSABLE: readonly AwsMockOperation[] = [
  "DescribeInstances",
  "DescribeInstanceStatus",
  "DescribeInstanceTypes",
  "ListResources",
  "DescribeNetworkInterfaces",
];
const AZURE_REFUSABLE: readonly AzureMockApi[] = [
  "virtualMachines.listAll",
  "availabilityStatuses.listBySubscriptionId",
  "resources.list",
  "resourceGraph.resources",
  "networkInterfaces.listAll",
];

const productionCaseArb = fc.oneof(
  fc.record({
    provider: fc.constant("aws" as const),
    instances: arbProviderInstances({ maxLength: 5 }),
    refuse: fc.subarray([...AWS_REFUSABLE], { maxLength: 2 }),
    failAuthentication: fc.constantFrom(false, false, false, false, true),
    pageSize: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
  }),
  fc.record({
    provider: fc.constant("azure" as const),
    instances: arbProviderInstances({ maxLength: 5 }),
    refuse: fc.subarray([...AZURE_REFUSABLE], { maxLength: 2 }),
    failAuthentication: fc.constantFrom(false, false, false, false, true),
    pageSize: fc.constant(null),
  }),
);

/** Times of the system clock, which the reads stamp, replaced by a marker. */
function withoutNow(value: unknown): unknown {
  const now = Date.now();
  const isNow = (n: number) => Math.abs(n - now) < 24 * 3_600_000;
  if (typeof value === "number") return isNow(value) ? "<now>" : value;
  if (Array.isArray(value)) return value.map(withoutNow);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, withoutNow(field)]),
    );
  }
  return value;
}

function byKey<T extends { readonly key?: unknown }>(items: readonly T[]): T[] {
  return [...items].sort((a, b) =>
    String(a.key) < String(b.key) ? -1 : String(a.key) > String(b.key) ? 1 : 0,
  );
}

const READ_OPERATION =
  /^(Describe|List|Get)|\.(list|get|listAll|listBySubscriptionId|getByResource|resources|queryResources)$|^getToken$/;

async function observeProductionRead(input: {
  readonly provider: "aws" | "azure";
  readonly instances: Parameters<typeof toAwsMockInstances>[0];
  readonly refuse: readonly string[];
  readonly failAuthentication: boolean;
  readonly pageSize: number | null;
}): Promise<unknown> {
  let service: InventoryService;
  let operations: () => string[];
  if (input.provider === "aws") {
    const mock = mockAwsSdk({
      instances: toAwsMockInstances(input.instances),
      refuse: refuseOperations(input.refuse as AwsMockOperation[]),
      failAuthentication: input.failAuthentication,
      ...(input.pageSize === null ? {} : { pageSize: input.pageSize }),
    });
    service = await productionInventory({ adapterType: "aws", mock });
    operations = () =>
      mock.requests.map((request) => `${request.service}:${request.operation}@${request.region}`);
  } else {
    const mock = mockAzureApis({
      ...toAzureMockWorld(input.instances),
      refuse: refuseApis(input.refuse as AzureMockApi[]),
      failAuthentication: input.failAuthentication,
    });
    service = await productionInventory({ adapterType: "azure", mock });
    operations = () => mock.requests.map((request) => request.api);
  }
  const runtime = service.connection(PRODUCTION_CONNECTION);
  if (runtime === undefined) throw new Error("The Cloud_Connection is not registered");
  const result = await service.tick(PRODUCTION_CONNECTION);
  const authentication = await runtime.adapter.authenticate();
  const sent = operations();
  // Only read requests are sent (criterion 3.13).
  for (const operation of sent) {
    expect(operation.replace(/^[a-z0-9-]+:/, "").replace(/@.*$/, "")).toMatch(READ_OPERATION);
  }
  const refreshed =
    result.outcome === "refreshed"
      ? {
          regions: result.refresh.inventory.regions,
          availabilityZones: result.refresh.inventory.availabilityZones,
          entities: byKey(result.refresh.inventory.entities),
          components: byKey(result.refresh.inventory.components),
          links: byKey(result.refresh.inventory.links),
        }
      : null;
  return withoutNow(
    asJson({
      outcome: result.outcome,
      refreshed,
      availability: result.availability,
      failure: result.outcome === "read-failed" ? result.failure : null,
      capabilitySet: [...runtime.adapter.capabilitySet].sort(),
      authentication,
      records: service.recordedProblems(PRODUCTION_CONNECTION),
      sent: [...new Set(sent)].sort(),
    }),
  );
}

describe("Property 2: Production_Adapter reads", () => {
  it(
    "reads F's Inventory, Capability_Set, Regions, and records with read requests only",
    async () => {
      await checkGolden({
        name: "production-reads",
        property:
          "For any fake AWS or Azure account content, the Inventory, Capability_Set, Regions, and records equal F's, and only read requests are sent (criterion 3.13).",
        seed: 20_261_213,
        arbitrary: productionCaseArb,
        observe: observeProductionRead,
      });
    },
    LONG,
  );
});
