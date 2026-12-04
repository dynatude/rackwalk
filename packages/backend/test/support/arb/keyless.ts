// fast-check arbitraries for keyless-connections (tasks.md, task 4.3; design.md, Properties 3 to
// 12 and 14, design choices 3 to 7, 10, and 14).
//
// - `arbConnectionKind` gives the Connection_Kinds; `arbConnectionKindsSection` gives
//   `connectionKinds` sections of the Backend_Configuration in their JSON form, which
//   `backendConfigSchema` parses: each part present or absent, `storedKeys` allowed, refused, or
//   absent, the AWS role ARN in every partition, both S3 URL forms that name a Region, and a
//   Rackwalk_Entra_App with exactly one credential as a Secret_Reference.
// - `arbAwsOrigin` gives the origins of an AWS `AssumeRole` (Property 4): a saved Cloud_Connection
//   of any Connection_Kind under any identifier, or a Backend_Configuration one with or without an
//   `externalId` Secret_Reference value. `arbConnectionIdentifier` gives UUIDs and strings outside
//   the STS session name pattern: too long, with spaces, with characters STS refuses, non-ASCII.
// - `arbRoleArn` gives role ARNs that match `ROLE_ARN_PATTERN`; `arbDeploymentExternalId` gives
//   values as the ExternalIdStore makes them (43 base64url characters), and `arbExternalId` any
//   value that STS accepts, those included.
// - `arbDeviceScenario` gives a device authorization (interval and expiry in seconds) with a
//   sequence of `CreateToken` answers: pending and slow-down answers followed by a token (with or
//   without a refresh token), a denial, an expiry, or nothing (Property 3). Expiries pass the
//   10-minute life of a pending Cloud_Sign_In at times.
// - `arbReaderScenario` gives one Quick_Connect Cloud_Connection on AWS or Azure and a sequence of
//   Cloud_Identity events (connect, renew, disconnect, expire, end-session) over a pool of Sessions
//   (Property 7). The identities come from small pools that hold the saved account and role or
//   the saved tenant (in another letter case at times), so that many of them qualify.
// - `arbAzurePermissions` gives `Microsoft.Authorization/permissions` answers (Property 6), with
//   whole-subscription reads, reads of one provider only, exclusions of reads and of writes, and
//   patterns in other letter cases.
// - `arbKeylessAdminRequest` gives admin create requests of each Connection_Kind on AWS and Azure
//   (Properties 9 and 11, and the create part of Property 1), each with whether it holds a stored
//   key and the secret values it carries.
//
// The shapes of origins, device answers, and reader events are plain data here; the tests map them
// onto the types of the modules they test. Nothing here is imported from `src/` code that is
// compiled into `dist/`.
import {
  type AdminConnectionRequestBody,
  CONNECTION_KINDS,
  type ConnectionId,
  type ConnectionKind,
  type connectionKindsConfigSchema,
  type ProviderPermission,
  STORED_KEYS_SETTINGS,
} from "@rackwalk/contract";
import fc from "fast-check";
import type { z } from "zod";
import type { SessionKey } from "../../../src/auth/cloud-identity/vault.js";
import { arbConnectionUuid, arbSecretValue } from "./admin.js";
import { VAULT_SESSION_KEYS } from "./vault-events.js";

// ---------------------------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------------------------

/** The pattern of `rackwalkRoleArn` and of an Always_On `roleArn` (design choice 4). */
export const ROLE_ARN_PATTERN = /^arn:aws[a-z-]*:iam::\d{12}:role\/.+$/;

/** The STS pattern of `RoleSessionName` (design choice 10). */
export const STS_SESSION_NAME_PATTERN = /^[\w+=,.@-]{2,64}$/;

/** The STS pattern and length of `ExternalId` (design choice 10). */
export const STS_EXTERNAL_ID_PATTERN = /^[\w+=,.@:/-]{2,1224}$/;

/** The length of an ExternalId that the ExternalIdStore makes: 32 bytes as base64url. */
export const DEPLOYMENT_EXTERNAL_ID_LENGTH = 43;

// ---------------------------------------------------------------------------------------------
// Connection_Kinds and the connectionKinds section
// ---------------------------------------------------------------------------------------------

export const arbConnectionKind: fc.Arbitrary<ConnectionKind> = fc.constantFrom(...CONNECTION_KINDS);

/** The JSON form of a `connectionKinds` section, as a Backend_Configuration file holds it. */
export type ConnectionKindsSectionJson = z.input<typeof connectionKindsConfigSchema>;

const arbDigits = (length: number): fc.Arbitrary<string> =>
  fc
    .array(fc.integer({ min: 0, max: 9 }), { minLength: length, maxLength: length })
    .map((digits) => digits.join(""));

/** A 12-digit AWS account. */
export const arbAwsAccountId: fc.Arbitrary<string> = arbDigits(12);

const arbIamName: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("RackwalkReader", "rackwalk-backend", "ReadOnly", "a", "role.with+chars=@,-_"),
  fc.stringMatching(/^[\w+=,.@-]{1,64}$/),
);

const arbIamPath: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: fc.constant(""), weight: 3 },
  { arbitrary: fc.constantFrom("service-role/", "teams/ops/", "a/b/c/"), weight: 1 },
);

/** A role ARN in the `aws`, `aws-cn`, or `aws-us-gov` partition, with a path at times. */
export const arbRoleArn: fc.Arbitrary<string> = fc
  .record({
    partition: fc.constantFrom("aws", "aws-cn", "aws-us-gov"),
    account: arbAwsAccountId,
    path: arbIamPath,
    name: arbIamName,
  })
  .map(
    ({ partition, account, path, name }) => `arn:${partition}:iam::${account}:role/${path}${name}`,
  );

const AWS_REGIONS = ["us-east-1", "eu-west-1", "ap-northeast-1", "us-gov-west-1", "cn-north-1"];

/** A Region of AWS. */
export const arbAwsRegion: fc.Arbitrary<string> = fc.constantFrom(...AWS_REGIONS);

const arbBucket: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("example-bucket", "rackwalk.templates", "abc"),
  fc.stringMatching(/^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/),
);

const arbTemplateKey: fc.Arbitrary<string> = fc.constantFrom(
  "rackwalk-reader.template.json",
  "templates/v1/rackwalk-reader.template.json",
  "reader.yaml",
);

/** A Reader_Template URL in one of the two S3 forms that name a Region, with that Region. */
export interface ReaderTemplateUrlCase {
  readonly url: string;
  readonly region: string;
}

export const arbReaderTemplateUrl: fc.Arbitrary<ReaderTemplateUrlCase> = fc
  .record({
    region: arbAwsRegion,
    bucket: arbBucket,
    key: arbTemplateKey,
    pathStyle: fc.boolean(),
  })
  .map(({ region, bucket, key, pathStyle }) => ({
    region,
    url: pathStyle
      ? `https://s3.${region}.amazonaws.com/${bucket}/${key}`
      : `https://${bucket}.s3.${region}.amazonaws.com/${key}`,
  }));

const arbSecretReferenceJson = fc.oneof(
  fc.constantFrom("RACKWALK_ENTRA_CERT_PEM", "RACKWALK_ENTRA_SECRET").map((env) => ({
    secretRef: { env },
  })),
  fc.constantFrom("entra-app.pem", "entra/secret").map((store) => ({ secretRef: { store } })),
);

/** A Rackwalk_Entra_App with its client ID and exactly one credential. */
export const arbEntraAppJson = fc
  .record({
    clientId: fc.uuid({ version: 4 }),
    credential: arbSecretReferenceJson,
    certificate: fc.boolean(),
  })
  .map(({ clientId, credential, certificate }) =>
    certificate ? { clientId, certificate: credential } : { clientId, clientSecret: credential },
  );

/** A `connectionKinds` section that `connectionKindsConfigSchema` accepts; each part optional. */
export const arbConnectionKindsSection: fc.Arbitrary<ConnectionKindsSectionJson> = fc.record(
  {
    storedKeys: fc.constantFrom(...STORED_KEYS_SETTINGS),
    aws: fc
      .record({ rackwalkRoleArn: arbRoleArn, template: arbReaderTemplateUrl })
      .map(({ rackwalkRoleArn, template }) => ({
        rackwalkRoleArn,
        readerTemplateUrl: template.url,
      })),
    azure: fc.record({ entraApp: arbEntraAppJson }, { requiredKeys: [] }),
  },
  { requiredKeys: [] },
);

// ---------------------------------------------------------------------------------------------
// Identifiers, ExternalIds, and AssumeRole origins
// ---------------------------------------------------------------------------------------------

/** Identifiers outside the STS session name pattern once prefixed with `rackwalk-`. */
const arbIdentifierOutsidePattern: fc.Arbitrary<string> = fc
  .oneof(
    fc.constantFrom("aws demo", "prod/aws", "東京", "a:b", "x".repeat(56), "a\tb", "id#1"),
    fc.stringMatching(/^[\w+=,.@-]{56,120}$/),
    fc.string({ unit: "grapheme", minLength: 1, maxLength: 80 }),
  )
  .filter((id) => id.trim() !== "" && !STS_SESSION_NAME_PATTERN.test(`rackwalk-${id}`));

/**
 * Cloud_Connection identifiers: UUIDs (every saved identifier), names that fit the pattern such as
 * `aws-demo`, and strings outside it.
 */
export const arbConnectionIdentifier: fc.Arbitrary<ConnectionId> = fc.oneof(
  { arbitrary: arbConnectionUuid, weight: 3 },
  {
    arbitrary: fc
      .oneof(
        fc.constantFrom("aws-demo", "a", "prod.aws@eu"),
        fc.stringMatching(/^[\w+=,.@-]{1,55}$/),
      )
      .map((id) => id as ConnectionId),
    weight: 1,
  },
  { arbitrary: arbIdentifierOutsidePattern.map((id) => id as ConnectionId), weight: 2 },
);

const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** An ExternalId as the ExternalIdStore makes it: 43 base64url characters. */
export const arbDeploymentExternalId: fc.Arbitrary<string> = fc
  .array(fc.constantFrom(...BASE64URL), {
    minLength: DEPLOYMENT_EXTERNAL_ID_LENGTH,
    maxLength: DEPLOYMENT_EXTERNAL_ID_LENGTH,
  })
  .map((chars) => chars.join(""));

/** Any ExternalId that STS accepts, the deployment's form among them. */
export const arbExternalId: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: arbDeploymentExternalId, weight: 2 },
  { arbitrary: fc.stringMatching(/^[\w+=,.@:/-]{2,64}$/), weight: 2 },
  { arbitrary: fc.stringMatching(/^[\w+=,.@:/-]{1000,1224}$/), weight: 1 },
);

/** Where an AWS Cloud_Connection comes from, as `assumeRoleInput` sees it (Property 4). */
export type AwsOrigin =
  | {
      readonly kind: "saved";
      readonly id: ConnectionId;
      readonly connectionKind: ConnectionKind;
    }
  | {
      readonly kind: "configured";
      readonly id: ConnectionId;
      /** The value of the `externalId` Secret_Reference, where the credentials name one. */
      readonly externalId?: string;
    };

/** An `AssumeRole` case: the origin, the role, and the deployment's ExternalId. */
export interface AssumeRoleCase {
  readonly origin: AwsOrigin;
  readonly roleArn: string;
  readonly deploymentExternalId: string;
}

export const arbAwsOrigin: fc.Arbitrary<AwsOrigin> = fc.oneof(
  fc.record({
    kind: fc.constant("saved" as const),
    id: arbConnectionIdentifier,
    connectionKind: arbConnectionKind,
  }),
  fc.record(
    {
      kind: fc.constant("configured" as const),
      id: arbConnectionIdentifier,
      externalId: arbExternalId,
    },
    { requiredKeys: ["kind", "id"] },
  ),
);

export const arbAssumeRoleCase: fc.Arbitrary<AssumeRoleCase> = fc.record({
  origin: arbAwsOrigin,
  roleArn: arbRoleArn,
  deploymentExternalId: arbDeploymentExternalId,
});

// ---------------------------------------------------------------------------------------------
// Device authorization answers
// ---------------------------------------------------------------------------------------------

/** One answer of `CreateToken` with the device-code grant. */
export type DeviceAnswer =
  | { readonly kind: "pending" }
  | { readonly kind: "slow-down" }
  | { readonly kind: "token"; readonly refreshToken: boolean }
  | { readonly kind: "access-denied" }
  | { readonly kind: "expired" };

/** A device authorization and the answers that `CreateToken` gives in order (Property 3). */
export interface DeviceScenario {
  /** The `interval` of `StartDeviceAuthorization`, in seconds. */
  readonly intervalSeconds: number;
  /** The `expiresIn` of `StartDeviceAuthorization`, in seconds. */
  readonly expiresInSeconds: number;
  /** Pending and slow-down answers, then at most one terminal answer as the last. */
  readonly answers: readonly DeviceAnswer[];
}

/** The life of a pending Cloud_Sign_In, after which no `CreateToken` is sent. */
export const PENDING_LIFE_SECONDS = 600;

const arbWaitingAnswer: fc.Arbitrary<DeviceAnswer> = fc.oneof(
  { arbitrary: fc.constant<DeviceAnswer>({ kind: "pending" }), weight: 3 },
  { arbitrary: fc.constant<DeviceAnswer>({ kind: "slow-down" }), weight: 1 },
);

const arbEndAnswer: fc.Arbitrary<DeviceAnswer | null> = fc.oneof(
  {
    arbitrary: fc.boolean().map((refreshToken) => ({ kind: "token", refreshToken }) as const),
    weight: 3,
  },
  { arbitrary: fc.constant<DeviceAnswer>({ kind: "access-denied" }), weight: 1 },
  { arbitrary: fc.constant<DeviceAnswer>({ kind: "expired" }), weight: 1 },
  { arbitrary: fc.constant(null), weight: 1 },
);

export const arbDeviceScenario: fc.Arbitrary<DeviceScenario> = fc
  .record({
    intervalSeconds: fc.oneof(fc.constantFrom(1, 5), fc.integer({ min: 1, max: 30 })),
    expiresInSeconds: fc.oneof(
      fc.constantFrom(1, 300, PENDING_LIFE_SECONDS, 900),
      fc.integer({ min: 1, max: 1_800 }),
    ),
    waiting: fc.array(arbWaitingAnswer, { maxLength: 40 }),
    end: arbEndAnswer,
  })
  .map(({ intervalSeconds, expiresInSeconds, waiting, end }) => ({
    intervalSeconds,
    expiresInSeconds,
    answers: end === null ? waiting : [...waiting, end],
  }));

// ---------------------------------------------------------------------------------------------
// Azure permissions
// ---------------------------------------------------------------------------------------------

const PERMISSION_ACTIONS = [
  "*",
  "*/read",
  "*/READ",
  "Microsoft.Compute/*/read",
  "Microsoft.Compute/virtualMachines/read",
  "Microsoft.Compute/virtualMachines/start/action",
  "Microsoft.Resources/subscriptions/resourceGroups/read",
  "Microsoft.Authorization/*",
];

const PERMISSION_NOT_ACTIONS = [
  "*",
  "*/read",
  "Microsoft.Storage/*/read",
  "Microsoft.Compute/*",
  "microsoft.network/*/READ",
  "Microsoft.Authorization/*/Write",
  "Microsoft.Authorization/*/Delete",
  "Microsoft.Compute/virtualMachines/start/action",
];

/** One entry of a `Microsoft.Authorization/permissions` answer. */
export const arbAzurePermission: fc.Arbitrary<ProviderPermission> = fc.record({
  actions: fc.subarray(PERMISSION_ACTIONS, { maxLength: 3 }),
  notActions: fc.oneof(
    { arbitrary: fc.constant([]), weight: 3 },
    { arbitrary: fc.subarray(PERMISSION_NOT_ACTIONS, { minLength: 1, maxLength: 2 }), weight: 2 },
  ),
});

// A permissions answer: empty at times, often with Reader (`*/read`) or Owner (`*`).
export const arbAzurePermissions: fc.Arbitrary<readonly ProviderPermission[]> = fc.oneof(
  {
    arbitrary: fc.constantFrom<readonly ProviderPermission[]>(
      [{ actions: ["*/read"], notActions: [] }],
      [{ actions: ["*"], notActions: [] }],
      [{ actions: ["*"], notActions: ["Microsoft.Authorization/*/Write"] }],
      [],
    ),
    weight: 1,
  },
  { arbitrary: fc.array(arbAzurePermission, { maxLength: 4 }), weight: 3 },
);

// ---------------------------------------------------------------------------------------------
// Reader scenarios
// ---------------------------------------------------------------------------------------------

/** The saved values of a Quick_Connect Cloud_Connection that decide who qualifies. */
export type QuickConnectTarget =
  | { readonly adapterType: "aws"; readonly accountId: string; readonly roleName: string }
  | { readonly adapterType: "azure"; readonly tenantId: string; readonly subscriptionId: string };

/** What a Cloud_Identity carries that the qualifying check reads. */
export type ReaderIdentity =
  | { readonly adapterType: "aws"; readonly accountId: string; readonly roleName: string }
  | {
      readonly adapterType: "azure";
      readonly tenantId: string;
      /** The permissions at the saved subscription, as the check after connect or renewal reads them. */
      readonly permissions: readonly ProviderPermission[];
    };

/** One Cloud_Identity event of one Session for the Quick_Connect Cloud_Connection. */
export type ReaderEvent =
  | {
      readonly kind: "connect";
      readonly at: number;
      readonly session: SessionKey;
      readonly identityName: string;
      readonly identity: ReaderIdentity;
    }
  | {
      readonly kind: "renew";
      readonly at: number;
      readonly session: SessionKey;
      /** Azure only: the permissions that the check after the renewal reads. */
      readonly permissions?: readonly ProviderPermission[];
    }
  | {
      readonly kind: "disconnect" | "expire" | "end-session";
      readonly at: number;
      readonly session: SessionKey;
    };

export interface ReaderScenario {
  readonly target: QuickConnectTarget;
  /** The Sessions of the scenario, from `VAULT_SESSION_KEYS`. */
  readonly sessions: readonly SessionKey[];
  /** The events in order; `at` never decreases along them. */
  readonly events: readonly ReaderEvent[];
}

const SAVED_ACCOUNT = "111122223333";
const SAVED_ROLE = "RackwalkReadOnly";
const SAVED_TENANT = "6f1c2b3a-0d4e-4f5a-9b8c-7d6e5f4a3b2c";

const arbQuickConnectTarget: fc.Arbitrary<QuickConnectTarget> = fc.oneof(
  fc.constant<QuickConnectTarget>({
    adapterType: "aws",
    accountId: SAVED_ACCOUNT,
    roleName: SAVED_ROLE,
  }),
  fc.uuid({ version: 4 }).map<QuickConnectTarget>((subscriptionId) => ({
    adapterType: "azure",
    tenantId: SAVED_TENANT,
    subscriptionId,
  })),
);

function arbIdentityFor(target: QuickConnectTarget): fc.Arbitrary<ReaderIdentity> {
  if (target.adapterType === "aws") {
    return fc.record({
      adapterType: fc.constant("aws" as const),
      accountId: fc.constantFrom(target.accountId, target.accountId, "444455556666"),
      roleName: fc.constantFrom(
        target.roleName,
        target.roleName,
        "Operator",
        target.roleName.toLowerCase(),
      ),
    });
  }
  return fc.record({
    adapterType: fc.constant("azure" as const),
    tenantId: fc.constantFrom(
      target.tenantId,
      target.tenantId.toUpperCase(),
      "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d",
    ),
    permissions: arbAzurePermissions,
  });
}

const IDENTITY_NAMES = [
  "RackwalkReadOnly in AWS account 111122223333",
  "ana.ruiz@example.com",
  "bo.chen@example.com",
];

type ReaderStepKind = ReaderEvent["kind"];

const arbReaderStepKind: fc.Arbitrary<ReaderStepKind> = fc.oneof(
  { arbitrary: fc.constant<ReaderStepKind>("connect"), weight: 5 },
  { arbitrary: fc.constant<ReaderStepKind>("renew"), weight: 2 },
  { arbitrary: fc.constant<ReaderStepKind>("disconnect"), weight: 2 },
  { arbitrary: fc.constant<ReaderStepKind>("expire"), weight: 2 },
  { arbitrary: fc.constant<ReaderStepKind>("end-session"), weight: 1 },
);

/** At most this many events per reader scenario. */
export const MAX_READER_EVENTS = 30;

export const arbReaderScenario: fc.Arbitrary<ReaderScenario> = arbQuickConnectTarget.chain(
  (target) =>
    fc
      .record({
        start: fc.integer({ min: Date.UTC(2026, 0, 1), max: Date.UTC(2030, 0, 1) }),
        sessionCount: fc.integer({ min: 1, max: VAULT_SESSION_KEYS.length }),
        steps: fc.array(
          fc.record({
            kind: arbReaderStepKind,
            session: fc.nat({ max: VAULT_SESSION_KEYS.length - 1 }),
            gap: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 3_600_000 })),
            name: fc.constantFrom(...IDENTITY_NAMES),
            identity: arbIdentityFor(target),
            permissions: arbAzurePermissions,
          }),
          { maxLength: MAX_READER_EVENTS },
        ),
      })
      .map(({ start, sessionCount, steps }) => {
        const sessions = VAULT_SESSION_KEYS.slice(0, sessionCount);
        let at = start;
        const events = steps.map((step): ReaderEvent => {
          at += step.gap;
          const session = sessions[step.session % sessions.length] as SessionKey;
          switch (step.kind) {
            case "connect":
              return {
                kind: "connect",
                at,
                session,
                identityName: step.name,
                identity: step.identity,
              };
            case "renew":
              return target.adapterType === "azure"
                ? { kind: "renew", at, session, permissions: step.permissions }
                : { kind: "renew", at, session };
            default:
              return { kind: step.kind, at, session };
          }
        });
        return { target, sessions, events };
      }),
);

// ---------------------------------------------------------------------------------------------
// Admin requests of each Connection_Kind
// ---------------------------------------------------------------------------------------------

/** A create request of one Connection_Kind, as the Rackwalk_Client sends it. */
export interface KeylessAdminRequestCase {
  readonly request: AdminConnectionRequestBody;
  /** The Connection_Kind that the request means; an absent `connectionKind` means `stored-key`. */
  readonly connectionKind: ConnectionKind;
  /** Whether the read credentials hold an AWS access key or an Azure client secret (design choice 14). */
  readonly holdsStoredKey: boolean;
  /** Every secret value of the request, for the checks that no response holds one. */
  readonly secretValues: readonly string[];
}

export interface KeylessAdminRequestOptions {
  readonly adapterTypes?: readonly ("aws" | "azure")[];
  readonly connectionKinds?: readonly ConnectionKind[];
}

const arbName: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("Production AWS", "Lab Azure", "東京", "a"),
  fc.string({ minLength: 1, maxLength: 24 }).filter((name) => name.trim() !== ""),
);

const arbIssuerUrl = fc.constantFrom(
  "https://d-1234567890.awsapps.com/start",
  "https://example.awsapps.com/start/",
);

const arbDraftId = fc.uuid({ version: 4 });

function awsRequest(kind: ConnectionKind): fc.Arbitrary<KeylessAdminRequestCase> {
  const signInOptions = fc.record({
    region: arbAwsRegion,
    issuerUrl: arbIssuerUrl,
    accountId: arbAwsAccountId,
    roleName: arbIamName,
  });
  if (kind === "quick-connect") {
    return fc
      .record({
        name: arbName,
        options: signInOptions,
        draftId: fc.option(arbDraftId, { nil: undefined }),
      })
      .map(({ name, options, draftId }) => ({
        request: {
          adapterType: "aws",
          name,
          connectionKind: "quick-connect",
          cloudSignIn: { options },
          ...(draftId !== undefined ? { draftId } : {}),
        },
        connectionKind: kind,
        holdsStoredKey: false,
        secretValues: [],
      }));
  }
  if (kind === "always-on") {
    return fc.record({ name: arbName, roleArn: arbRoleArn }).map(({ name, roleArn }) => ({
      request: { adapterType: "aws", name, connectionKind: "always-on", credentials: { roleArn } },
      connectionKind: kind,
      holdsStoredKey: false,
      secretValues: [],
    }));
  }
  return fc
    .record({
      name: arbName,
      explicit: fc.boolean(),
      credentials: fc.oneof(
        fc.record(
          {
            accessKeyId: arbSecretValue,
            secretAccessKey: arbSecretValue,
            sessionToken: arbSecretValue,
          },
          { requiredKeys: ["accessKeyId", "secretAccessKey"] },
        ),
        arbRoleArn.map((roleArn) => ({ roleArn })),
      ),
    })
    .map(({ name, explicit, credentials }) => {
      const holdsStoredKey = !("roleArn" in credentials);
      return {
        request: {
          adapterType: "aws",
          name,
          ...(explicit ? { connectionKind: "stored-key" as const } : {}),
          credentials,
        },
        connectionKind: kind,
        holdsStoredKey,
        secretValues: holdsStoredKey ? Object.values(credentials) : [],
      };
    });
}

function azureRequest(kind: ConnectionKind): fc.Arbitrary<KeylessAdminRequestCase> {
  if (kind === "quick-connect") {
    return fc
      .record({
        name: arbName,
        tenantId: fc.uuid({ version: 4 }),
        subscriptionId: fc.uuid({ version: 4 }),
        draftId: fc.option(arbDraftId, { nil: undefined }),
      })
      .map(({ name, tenantId, subscriptionId, draftId }) => ({
        request: {
          adapterType: "azure",
          name,
          connectionKind: "quick-connect",
          cloudSignIn: { options: { tenantId, subscriptionId } },
          ...(draftId !== undefined ? { draftId } : {}),
        },
        connectionKind: kind,
        holdsStoredKey: false,
        secretValues: [],
      }));
  }
  if (kind === "always-on") {
    return fc
      .record({
        name: arbName,
        tenantId: fc.uuid({ version: 4 }),
        subscriptionId: fc.uuid({ version: 4 }),
        draftId: fc.option(arbDraftId, { nil: undefined }),
      })
      .map(({ name, tenantId, subscriptionId, draftId }) => ({
        request: {
          adapterType: "azure",
          name,
          connectionKind: "always-on",
          credentials: { tenantId, subscriptionId },
          ...(draftId !== undefined ? { draftId } : {}),
        },
        connectionKind: kind,
        holdsStoredKey: false,
        secretValues: [],
      }));
  }
  return fc
    .record({
      name: arbName,
      explicit: fc.boolean(),
      tenantId: fc.uuid({ version: 4 }),
      clientId: fc.uuid({ version: 4 }),
      clientSecret: arbSecretValue,
      subscriptionId: fc.uuid({ version: 4 }),
    })
    .map(({ name, explicit, tenantId, clientId, clientSecret, subscriptionId }) => ({
      request: {
        adapterType: "azure",
        name,
        ...(explicit ? { connectionKind: "stored-key" as const } : {}),
        credentials: { tenantId, clientId, clientSecret, subscriptionId },
      },
      connectionKind: kind,
      holdsStoredKey: true,
      secretValues: [clientSecret],
    }));
}

/** Create requests of the given adapter types and Connection_Kinds; all of them by default. */
export function arbKeylessAdminRequest(
  options: KeylessAdminRequestOptions = {},
): fc.Arbitrary<KeylessAdminRequestCase> {
  const adapterTypes = options.adapterTypes ?? (["aws", "azure"] as const);
  const kinds = options.connectionKinds ?? CONNECTION_KINDS;
  return fc.oneof(
    ...adapterTypes.flatMap((adapterType) =>
      kinds.map((kind) => (adapterType === "aws" ? awsRequest(kind) : azureRequest(kind))),
    ),
  );
}
