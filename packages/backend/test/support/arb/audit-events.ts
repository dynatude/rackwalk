// fast-check arbitraries for audit events (access-and-audit tasks.md, task 3.4; design.md,
// "AuditLog and its output", Property 12 and Property 13; Req 4.1, 4.4, 4.9).
//
// `arbAuditEvent` gives `AuditEvent` values of every event type of this spec, as
// `src/audit/audit-entry.ts` types them, for the Audit_Entry builder and Audit_Log properties
// (tasks 3.5 and 3.6). The generated events cover:
// - every event type (`AUDIT_EVENT_TYPES`), each equally often;
// - a failed sign-in with and without the identity that the Identity_Provider returned, and with
//   either the Identity_Provider's error text or the "groups map to no Role" failure;
// - every other event with a User identity, a Role, and a client IP address or `null`;
// - both causes of a Session timeout and the cause of a Session end;
// - Cloud_Identity events with a Cloud_Connection and with and without the Cloud_Identity name
//   where the type makes it optional;
// - authorization errors over every RackwalkAction, with and without a target, the target either a
//   Cloud_Connection or a route with its parameters;
// - administration's change events (administration tasks.md, task 5.6; Req 4.1, 4.3): each with a
//   User identity, a Role, a client IP address or `null`, and its target, a Cloud_Connection for
//   the Cloud_Connection changes and a Data_Hall for the definition applications, and each
//   `-failed` event with a reason;
// - texts (reasons, names, identity fields, route parameters) that hold control characters, line
//   breaks, U+2028 and U+2029, lone surrogates, quotes and backslashes, long runs, and
//   secret-looking values such as `token=...`, `Bearer eyJ...`, and `AKIA...` access key ids.
//
// Secrets. Property 12 asserts that no credential value, no Secret_Reference, and no ID token
// reaches an Audit_Entry line (Req 4.9). The event types hold no field of a secret type, and the
// builder copies the named fields only, so the place where a caller could leak a secret is an
// extra property on an event object or on one of its nested objects: a component that spreads a
// Session (`idToken`, the cookie value), a pending sign-in (the PKCE code verifier), a vault record
// (`CloudCredentials`), resolved Cloud_Sign_In settings (`SecretValue`, a Secret_Reference), or a
// provider error object into the event. `arbAuditEvent` attaches such extras to about half of the
// events (`smuggleSecrets`, on by default), at the top level and inside `user`, `connection`,
// `failure`, and `target` (of an authorization error or an administration change). Every extra holds one of the `KNOWN_SECRETS`, a known Secret_Reference
// name, or both, as a raw string or wrapped in `SecretValue`, `SecretText`, or `CloudCredentials`.
// Extras never use the name of a field that the event type declares, so the typed fields of an
// event are always the generated ones.
//
// The typed fields never hold a forbidden fragment (`AUDIT_LINE_FORBIDDEN_FRAGMENTS`): every
// generated text is filtered, so the secret-looking values in reasons are look-alikes, never a
// known secret. A property can therefore assert that no forbidden fragment occurs in any line,
// whatever the event. A reason may still name a Secret_Reference through `describeSecretReference`,
// as the Cloud_Sign_In route does for an unreadable secret (design.md, "CloudSignInFlow, the vault,
// and the Cloud_Identity routes"); those names are the `NAMED_SECRET_REFERENCES`, which hold no
// credential and are allowed in a line. Every forbidden fragment is plain ASCII without `"` or `\`,
// so `JSON.stringify` writes it as it is, and a substring check of the line finds a leak.
//
// Nothing here is imported from `src/` code that is compiled into `dist/`.
import {
  type ConnectionId,
  RACKWALK_ACTIONS,
  type RackwalkAction,
  ROLES,
  type Role,
  type SecretReference,
} from "@rackwalk/contract";
import fc from "fast-check";
import {
  AUDIT_EVENT_TYPES,
  type AuditCloudConnectionTarget,
  type AuditConnection,
  type AuditDataHallTarget,
  type AuditEvent,
  type AuditEventType,
  type AuditTarget,
  type AuditUserIdentity,
  type ReaderStopCause,
  type SessionTimeoutCause,
  type SignInFailure,
} from "../../../src/audit/audit-entry.js";
import { CloudCredentials } from "../../../src/auth/cloud-identity/credentials.js";
import {
  describeSecretReference,
  REDACTED,
  SecretText,
  SecretValue,
} from "../../../src/config/secrets.js";
import { dataHallId } from "../../../src/core/keys.js";

// ---------------------------------------------------------------------------------------------
// Known secrets
// ---------------------------------------------------------------------------------------------

/**
 * Credential values that the generated events carry only in extra properties. Each is distinctive
 * plain ASCII, so that no generated text holds one by chance and `JSON.stringify` does not escape
 * it.
 */
export const KNOWN_SECRETS = Object.freeze({
  /** The Identity_Provider client secret, as its Secret_Reference resolves it. */
  oidcClientSecret: "rwKnownSecret-oidc-client-secret-7Qm2Xv9LpT4e",
  /** An ID token that the Session holds for the end-session URL. */
  idToken: "eyJhbGciOiJSUzI1NiJ9.rwKnownSecret-id-token-payload.rwKnownSecret-id-token-signature",
  /** The value of the `__Host-rackwalk-session` cookie. */
  sessionCookie: "rwKnownSecret-session-cookie-Zk4pT0aWq8Rn1Ld3",
  /** A PKCE code verifier of a pending sign-in. */
  pkceVerifier: "rwKnownSecret-pkce-verifier-H6yJw2Kd9Ub5Ec7Tz",
  /** The secret access key of a Cloud_Identity at AWS. */
  awsSecretAccessKey: "rwKnownSecret/aws-secret-access-key+wJalrXUtnFEMI",
  /** The session token of a Cloud_Identity at AWS. */
  awsSessionToken: "rwKnownSecret-aws-session-token-FwoGZXIvYXdzEJr",
  /** An access token of a Cloud_Identity at Azure. */
  azureAccessToken: "rwKnownSecret-azure-access-token-eyJ0eXAiOiJKV1Qi",
  /** A secret among the Cloud_Sign_In settings of a Cloud_Connection. */
  cloudSignInSecret: "rwKnownSecret-cloud-sign-in-client-secret-Pq3Vb8",
  /** The TLS private key. */
  tlsPrivateKey: "-----BEGIN PRIVATE KEY-----rwKnownSecret-tls-private-key-MIIEvQ",
});

/** Every known secret value. */
export const KNOWN_SECRET_VALUES: readonly string[] = Object.freeze(Object.values(KNOWN_SECRETS));

/**
 * Secret_References that generated events carry only in extra properties, as a caller that spread
 * a configuration section would. Their names are distinctive, so a line that holds one holds a
 * Secret_Reference that leaked.
 */
export const SMUGGLED_SECRET_REFERENCES: readonly SecretReference[] = Object.freeze([
  { env: "RW_SMUGGLED_SECRET_REF_OIDC_CLIENT_SECRET" },
  { store: "rw-smuggled-secret-ref-cloud-sign-in.key" },
]);

/** The names that the `SMUGGLED_SECRET_REFERENCES` give. */
export const SMUGGLED_SECRET_REFERENCE_NAMES: readonly string[] = Object.freeze(
  SMUGGLED_SECRET_REFERENCES.map((reference) => reference.env ?? reference.store ?? ""),
);

/**
 * Secret_References that a reason may name through `describeSecretReference`, as the
 * Cloud_Sign_In route does for an unreadable secret. A name is no credential, so these may appear
 * in a line.
 */
export const NAMED_SECRET_REFERENCES: readonly SecretReference[] = Object.freeze([
  { env: "AWS_SSO_CLIENT_SECRET" },
  { store: "azure-entra-client.secret" },
]);

/**
 * The fragments that no Audit_Entry line may hold: every known secret value, every smuggled
 * Secret_Reference name, the key `secretRef` of a Secret_Reference value, and `[redacted]`, which a
 * `SecretValue`, `SecretText`, or `CloudCredentials` that reached the entry would print.
 */
export const AUDIT_LINE_FORBIDDEN_FRAGMENTS: readonly string[] = Object.freeze([
  ...KNOWN_SECRET_VALUES,
  ...SMUGGLED_SECRET_REFERENCE_NAMES,
  "secretRef",
  REDACTED,
]);

/** The forbidden fragments that `text` holds; empty where it holds none. */
export function forbiddenFragmentsIn(text: string): string[] {
  return AUDIT_LINE_FORBIDDEN_FRAGMENTS.filter((fragment) => text.includes(fragment));
}

function holdsNoForbiddenFragment(text: string): boolean {
  return AUDIT_LINE_FORBIDDEN_FRAGMENTS.every((fragment) => !text.includes(fragment));
}

// ---------------------------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------------------------

/** The C0 controls, DEL, NEL, and the two Unicode line and paragraph separators. */
export const CONTROL_CHARACTERS: readonly string[] = Object.freeze([
  ...Array.from({ length: 0x20 }, (_, code) => String.fromCharCode(code)),
  "\u007f",
  "\u0085",
  "\u2028",
  "\u2029",
]);

const arbControl = fc.constantFrom(...CONTROL_CHARACTERS);

const arbLoneSurrogate = fc
  .integer({ min: 0xd800, max: 0xdfff })
  .map((code) => String.fromCharCode(code));

const arbWord = fc.string({ unit: "grapheme-ascii", minLength: 1, maxLength: 12 });

const arbBase64 = fc.base64String({ minLength: 16, maxLength: 48 });

/** Values that look like credentials but are none of the known secrets. */
const arbSecretLooking: fc.Arbitrary<string> = fc.oneof(
  arbBase64.map((value) => `token=${value}`),
  fc.tuple(arbBase64, arbBase64).map(([payload, signature]) => `Bearer eyJ${payload}.${signature}`),
  fc.stringMatching(/^AKIA[0-9A-Z]{16}$/),
  arbBase64.map((value) => `client_secret="${value}"`),
  fc.constantFrom(
    "password=hunter2",
    "-----BEGIN PRIVATE KEY-----",
    "x-amz-security-token: FwoGZXIvYXdzE",
    'Authorization: "Basic cmFja3dhbGs6c2VjcmV0"',
  ),
);

/** Error texts as the Identity_Provider and the providers return them. */
const PROVIDER_ERROR_TEXTS = [
  "access_denied: The user cancelled the sign-in.",
  "AADSTS50105: The signed in user is not assigned to a role for the application.",
  "invalid_grant: The authorization code has expired.",
  'unexpected ID Token "nonce" claim value',
  "The sign-in request expired or was not started in this browser.",
  "The Identity_Provider could not be reached.",
  "AccessDeniedException: User is not authorized to perform sso:GetRoleCredentials",
  "",
] as const;

/** Reasons that Rackwalk itself gives for a failed Cloud_Sign_In. */
const RACKWALK_CLOUD_SIGN_IN_REASONS: readonly string[] = Object.freeze([
  "The sign-in window was closed before the sign-in completed.",
  "This Cloud_Connection offers no cloud sign-in.",
  ...NAMED_SECRET_REFERENCES.map(
    (reference) =>
      `The Cloud_Sign_In secret clientSecret could not be read from ${describeSecretReference(reference)}.`,
  ),
]);

/** A mixture of words, control characters, lone surrogates, and secret-looking values. */
const arbMixedText: fc.Arbitrary<string> = fc
  .tuple(
    fc.array(
      fc.oneof(
        { arbitrary: arbWord, weight: 4 },
        { arbitrary: arbControl, weight: 2 },
        { arbitrary: arbLoneSurrogate, weight: 1 },
        { arbitrary: arbSecretLooking, weight: 1 },
        { arbitrary: fc.constantFrom('"', "\\", "</script>", "\r\n", "é", "李", "🔑"), weight: 1 },
      ),
      { minLength: 1, maxLength: 8 },
    ),
    fc.constantFrom(" ", ""),
  )
  .map(([pieces, separator]) => pieces.join(separator));

/** Any text: mostly mixed, at times any code points, at times long. */
const arbAnyText: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: arbMixedText, weight: 4 },
  { arbitrary: fc.string({ unit: "binary", maxLength: 40 }), weight: 2 },
  { arbitrary: fc.string({ unit: "binary", minLength: 500, maxLength: 700 }), weight: 1 },
);

/** `arbitrary` without values that hold a forbidden fragment. */
function clean(arbitrary: fc.Arbitrary<string>): fc.Arbitrary<string> {
  return arbitrary.filter(holdsNoForbiddenFragment);
}

/** The reason text of a failed sign-in or Cloud_Sign_In from the Identity_Provider or provider. */
export const arbProviderErrorText: fc.Arbitrary<string> = clean(
  fc.oneof(
    { arbitrary: fc.constantFrom(...PROVIDER_ERROR_TEXTS), weight: 2 },
    { arbitrary: arbSecretLooking, weight: 1 },
    { arbitrary: arbAnyText, weight: 3 },
  ),
);

// ---------------------------------------------------------------------------------------------
// Event fields
// ---------------------------------------------------------------------------------------------

const arbDisplayName: fc.Arbitrary<string> = clean(
  fc.oneof(
    {
      arbitrary: fc.constantFrom("Ana Ruiz", "Zoë O'Brien", "李雷", 'Robert"); DROP TABLE'),
      weight: 2,
    },
    { arbitrary: arbAnyText, weight: 1 },
  ),
);

/** A User identity as the Identity_Provider confirmed it, with and without a displayed name. */
export const arbAuditUserIdentity: fc.Arbitrary<AuditUserIdentity> = fc
  .record({
    issuer: clean(
      fc.oneof(
        {
          arbitrary: fc.constantFrom(
            "https://login.example.com/realms/ops",
            "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0",
          ),
          weight: 2,
        },
        { arbitrary: fc.webUrl(), weight: 1 },
        { arbitrary: arbAnyText, weight: 1 },
      ),
    ),
    subject: clean(
      fc.oneof({ arbitrary: fc.uuid(), weight: 2 }, { arbitrary: arbAnyText, weight: 1 }),
    ),
    displayName: fc.option(arbDisplayName, { nil: undefined, freq: 4 }),
  })
  .map(({ issuer, subject, displayName }) =>
    displayName === undefined ? { issuer, subject } : { issuer, subject, displayName },
  );

const arbRole: fc.Arbitrary<Role> = fc.constantFrom(...ROLES);

const arbAction: fc.Arbitrary<RackwalkAction> = fc.constantFrom(...RACKWALK_ACTIONS);

/** A client IP address, IPv4, IPv6, or IPv4-mapped IPv6, or `null` where none is known. */
const arbClientIp: fc.Arbitrary<string | null> = fc.option(
  fc.oneof(
    fc.ipV4(),
    fc.ipV6(),
    fc.ipV4().map((address) => `::ffff:${address}`),
  ),
  { nil: null, freq: 6 },
);

const arbConnectionId: fc.Arbitrary<ConnectionId> = clean(
  fc.oneof(
    { arbitrary: fc.constantFrom("aws-prod", "azure-dev", "sim-1"), weight: 2 },
    { arbitrary: fc.stringMatching(/^[a-z][a-z0-9-]{0,30}$/), weight: 2 },
    { arbitrary: arbAnyText, weight: 1 },
  ),
).map((id) => id as ConnectionId);

/** The Cloud_Connection of a Cloud_Identity event. */
export const arbAuditConnection: fc.Arbitrary<AuditConnection> = fc.record({
  id: arbConnectionId,
  name: clean(
    fc.oneof(
      { arbitrary: fc.constantFrom("AWS production", "Azure development", "Simulated"), weight: 2 },
      { arbitrary: arbAnyText, weight: 1 },
    ),
  ),
});

/** The name of a Cloud_Identity as the provider reports it. */
export const arbCloudIdentityName: fc.Arbitrary<string> = clean(
  fc.oneof(
    {
      arbitrary: fc.constantFrom(
        "AWSReservedSSO_Operator/ana.ruiz",
        "ana.ruiz@example.com",
        "arn:aws:sts::123456789012:assumed-role/ReadOnly/ana",
      ),
      weight: 2,
    },
    { arbitrary: arbDisplayName.map((name) => `Simulated identity of ${name}`), weight: 1 },
    { arbitrary: arbAnyText, weight: 1 },
  ),
);

/** The reason of a failed Cloud_Sign_In: the provider's text or a fixed reason of Rackwalk. */
const arbCloudSignInReason: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: arbProviderErrorText, weight: 3 },
  { arbitrary: fc.constantFrom(...RACKWALK_CLOUD_SIGN_IN_REASONS), weight: 1 },
);

const arbSignInFailure: fc.Arbitrary<SignInFailure> = fc.oneof(
  arbProviderErrorText.map((message): SignInFailure => ({ kind: "error", message })),
  fc.constant<SignInFailure>({ kind: "no-role" }),
);

/** The routes whose parameters a denied request records. */
const ROUTE_PATHS = [
  "/api/admin/cloud-connections/:connectionId",
  "/api/admin/layout-definitions/:connectionId/:regionName",
  "/api/admin/topology-definitions/:token/apply",
  "/api/admin/records",
] as const;

const arbRouteParams: fc.Arbitrary<Record<string, string>> = fc.dictionary(
  fc.constantFrom("connectionId", "regionName", "token"),
  clean(fc.oneof(arbConnectionId, arbAnyText)),
  { maxKeys: 3 },
);

/** The target of a denied request: a Cloud_Connection, or a route with its parameters. */
export const arbAuditTarget: fc.Arbitrary<AuditTarget> = fc.oneof(
  arbAuditConnection.map(({ id, name }): AuditTarget => ({ type: "cloud-connection", id, name })),
  fc
    .record({ path: fc.constantFrom(...ROUTE_PATHS), params: arbRouteParams })
    .map(({ path, params }): AuditTarget => ({ type: "route", path, params })),
);

/** The target of a Cloud_Connection change (administration Req 4.1). */
export const arbAuditCloudConnectionTarget: fc.Arbitrary<AuditCloudConnectionTarget> =
  arbAuditConnection.map(({ id, name }) => ({ type: "cloud-connection", id, name }));

const arbRegionName: fc.Arbitrary<string> = clean(
  fc.oneof(
    {
      arbitrary: fc.constantFrom("us-east-1", "eu-west-2", "westeurope", "sim-region-1"),
      weight: 2,
    },
    { arbitrary: arbAnyText, weight: 1 },
  ),
);

/** The Data_Hall that an applied Layout_Definition or Topology_Definition names (Req 4.1). */
export const arbAuditDataHallTarget: fc.Arbitrary<AuditDataHallTarget> = fc
  .tuple(arbConnectionId, arbRegionName)
  .map(
    ([connectionId, regionName]): AuditDataHallTarget => ({
      type: "data-hall",
      id: dataHallId(connectionId, regionName),
      connectionId,
      regionName,
    }),
  )
  .filter(({ id }) => holdsNoForbiddenFragment(id));

/** The reason of a failed administration change: a fixed reason of Rackwalk or a provider error. */
const arbAdminFailureReason: fc.Arbitrary<string> = fc.oneof(
  {
    arbitrary: fc.constantFrom(
      "The credentials could not be stored.",
      "The Cloud_Connection could not be reached with the new settings.",
      "The stored Layout could not be written.",
      "The Topology_Definition names a kind that no enabled Extension declares.",
    ),
    weight: 1,
  },
  { arbitrary: arbProviderErrorText, weight: 2 },
);

// ---------------------------------------------------------------------------------------------
// Events by type
// ---------------------------------------------------------------------------------------------

type EventOf<T extends AuditEventType> = Extract<AuditEvent, { type: T }>;

const arbSessionBase = fc.record({
  user: arbAuditUserIdentity,
  role: arbRole,
  clientIp: arbClientIp,
});

const arbOptionalCloudIdentity = fc.option(arbCloudIdentityName, { nil: undefined, freq: 3 });

/** `value` under `key`, or nothing, so that an absent optional field is left out. */
function optionalField<K extends string, V>(key: K, value: V | undefined): { [P in K]?: V } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: V };
}

/** The fields of a Cloud_Connection change event, and of its `-failed` event. */
const arbConnectionChange = fc.record({
  user: arbAuditUserIdentity,
  role: arbRole,
  clientIp: arbClientIp,
  target: arbAuditCloudConnectionTarget,
});
const arbConnectionChangeFailed = fc.record({
  user: arbAuditUserIdentity,
  role: arbRole,
  clientIp: arbClientIp,
  target: arbAuditCloudConnectionTarget,
  reason: arbAdminFailureReason,
});

/** The fields of a definition application event, and of its `-failed` event. */
const arbDefinitionApply = fc.record({
  user: arbAuditUserIdentity,
  role: arbRole,
  clientIp: arbClientIp,
  target: arbAuditDataHallTarget,
});
const arbDefinitionApplyFailed = fc.record({
  user: arbAuditUserIdentity,
  role: arbRole,
  clientIp: arbClientIp,
  target: arbAuditDataHallTarget,
  reason: arbAdminFailureReason,
});

const EVENT_ARBITRARIES: { readonly [T in AuditEventType]: fc.Arbitrary<EventOf<T>> } = {
  "cloud-connection-created": arbConnectionChange.map(
    (fields): EventOf<"cloud-connection-created"> => ({
      type: "cloud-connection-created",
      ...fields,
    }),
  ),
  "cloud-connection-create-failed": arbConnectionChangeFailed.map(
    (fields): EventOf<"cloud-connection-create-failed"> => ({
      type: "cloud-connection-create-failed",
      ...fields,
    }),
  ),
  "cloud-connection-changed": arbConnectionChange.map(
    (fields): EventOf<"cloud-connection-changed"> => ({
      type: "cloud-connection-changed",
      ...fields,
    }),
  ),
  "cloud-connection-change-failed": arbConnectionChangeFailed.map(
    (fields): EventOf<"cloud-connection-change-failed"> => ({
      type: "cloud-connection-change-failed",
      ...fields,
    }),
  ),
  "cloud-connection-deleted": arbConnectionChange.map(
    (fields): EventOf<"cloud-connection-deleted"> => ({
      type: "cloud-connection-deleted",
      ...fields,
    }),
  ),
  "cloud-connection-delete-failed": arbConnectionChangeFailed.map(
    (fields): EventOf<"cloud-connection-delete-failed"> => ({
      type: "cloud-connection-delete-failed",
      ...fields,
    }),
  ),
  "layout-definition-applied": arbDefinitionApply.map(
    (fields): EventOf<"layout-definition-applied"> => ({
      type: "layout-definition-applied",
      ...fields,
    }),
  ),
  "layout-definition-apply-failed": arbDefinitionApplyFailed.map(
    (fields): EventOf<"layout-definition-apply-failed"> => ({
      type: "layout-definition-apply-failed",
      ...fields,
    }),
  ),
  "topology-definition-applied": arbDefinitionApply.map(
    (fields): EventOf<"topology-definition-applied"> => ({
      type: "topology-definition-applied",
      ...fields,
    }),
  ),
  "topology-definition-apply-failed": arbDefinitionApplyFailed.map(
    (fields): EventOf<"topology-definition-apply-failed"> => ({
      type: "topology-definition-apply-failed",
      ...fields,
    }),
  ),
  "sign-in": arbSessionBase.map((base): EventOf<"sign-in"> => ({ type: "sign-in", ...base })),
  "sign-in-failed": fc
    .record({
      user: fc.option(arbAuditUserIdentity, { nil: undefined, freq: 2 }),
      clientIp: arbClientIp,
      failure: arbSignInFailure,
    })
    .map(
      ({ user, clientIp, failure }): EventOf<"sign-in-failed"> => ({
        type: "sign-in-failed",
        ...optionalField("user", user),
        clientIp,
        failure,
      }),
    ),
  "sign-out": arbSessionBase.map((base): EventOf<"sign-out"> => ({ type: "sign-out", ...base })),
  "session-timeout": fc
    .tuple(arbSessionBase, fc.constantFrom<SessionTimeoutCause>("idle-timeout", "max-lifetime"))
    .map(
      ([base, cause]): EventOf<"session-timeout"> => ({ type: "session-timeout", ...base, cause }),
    ),
  "session-end": arbSessionBase.map(
    (base): EventOf<"session-end"> => ({ type: "session-end", ...base, cause: "backend-stopped" }),
  ),
  "cloud-sign-in": fc.tuple(arbSessionBase, arbAuditConnection, arbCloudIdentityName).map(
    ([base, connection, cloudIdentity]): EventOf<"cloud-sign-in"> => ({
      type: "cloud-sign-in",
      ...base,
      connection,
      cloudIdentity,
    }),
  ),
  "cloud-sign-in-failed": fc
    .tuple(arbSessionBase, arbAuditConnection, arbOptionalCloudIdentity, arbCloudSignInReason)
    .map(
      ([base, connection, cloudIdentity, reason]): EventOf<"cloud-sign-in-failed"> => ({
        type: "cloud-sign-in-failed",
        ...base,
        connection,
        ...optionalField("cloudIdentity", cloudIdentity),
        reason,
      }),
    ),
  "cloud-identity-disconnected": fc
    .tuple(arbSessionBase, arbAuditConnection, arbOptionalCloudIdentity)
    .map(
      ([base, connection, cloudIdentity]): EventOf<"cloud-identity-disconnected"> => ({
        type: "cloud-identity-disconnected",
        ...base,
        connection,
        ...optionalField("cloudIdentity", cloudIdentity),
      }),
    ),
  "cloud-identity-expired": fc
    .tuple(arbSessionBase, arbAuditConnection, arbOptionalCloudIdentity)
    .map(
      ([base, connection, cloudIdentity]): EventOf<"cloud-identity-expired"> => ({
        type: "cloud-identity-expired",
        ...base,
        connection,
        ...optionalField("cloudIdentity", cloudIdentity),
      }),
    ),
  "cloud-connection-reader-started": fc
    .tuple(arbSessionBase, arbAuditConnection, arbCloudIdentityName)
    .map(
      ([base, connection, cloudIdentity]): EventOf<"cloud-connection-reader-started"> => ({
        type: "cloud-connection-reader-started",
        ...base,
        connection,
        cloudIdentity,
      }),
    ),
  "cloud-connection-reader-stopped": fc
    .tuple(
      arbSessionBase,
      arbAuditConnection,
      arbCloudIdentityName,
      fc.constantFrom<ReaderStopCause>(
        "session-ended",
        "cloud-identity-disconnected",
        "cloud-identity-expired",
        "cloud-connection-deleted",
      ),
    )
    .map(
      ([base, connection, cloudIdentity, cause]): EventOf<"cloud-connection-reader-stopped"> => ({
        type: "cloud-connection-reader-stopped",
        ...base,
        connection,
        cloudIdentity,
        cause,
      }),
    ),
  "azure-ownership-check": fc.tuple(arbSessionBase, arbAuditConnection, arbCloudIdentityName).map(
    ([base, connection, cloudIdentity]): EventOf<"azure-ownership-check"> => ({
      type: "azure-ownership-check",
      ...base,
      connection,
      cloudIdentity,
    }),
  ),
  "azure-ownership-check-failed": fc
    .tuple(
      arbSessionBase,
      arbAuditConnection,
      arbCloudIdentityName,
      fc.constantFrom(
        "AuthorizationFailed",
        "SubscriptionNotFound",
        "InvalidAuthenticationToken",
        "ExpiredAuthenticationToken",
      ),
    )
    .map(
      ([base, connection, cloudIdentity, errorCode]): EventOf<"azure-ownership-check-failed"> => ({
        type: "azure-ownership-check-failed",
        ...base,
        connection,
        cloudIdentity,
        errorCode,
      }),
    ),
  "authorization-error": fc
    .tuple(arbSessionBase, arbAction, fc.option(arbAuditTarget, { nil: undefined, freq: 3 }))
    .map(
      ([base, action, target]): EventOf<"authorization-error"> => ({
        type: "authorization-error",
        ...base,
        action,
        ...optionalField("target", target),
      }),
    ),
};

/** Events of the one event type `type`, without smuggled secrets. */
export function arbAuditEventOfType<T extends AuditEventType>(type: T): fc.Arbitrary<EventOf<T>> {
  return EVENT_ARBITRARIES[type];
}

// ---------------------------------------------------------------------------------------------
// Smuggled secrets
// ---------------------------------------------------------------------------------------------

/** Extra properties that a careless caller could put on an event or on one of its objects. */
type Extras = Readonly<Record<string, unknown>>;

/**
 * One leak shape: what spreading a Session, a pending sign-in, a vault record, resolved
 * Cloud_Sign_In settings, a provider error, or a raw secret into an event would add. A fresh
 * object per value, so no two events share an instance.
 */
const arbLeakShape: fc.Arbitrary<Extras> = fc.oneof(
  fc.constant(null).map(() => ({
    idToken: new SecretText(KNOWN_SECRETS.idToken),
    cookieValue: KNOWN_SECRETS.sessionCookie,
  })),
  fc.constant(null).map(() => ({
    session: {
      idToken: KNOWN_SECRETS.idToken,
      cookieValue: KNOWN_SECRETS.sessionCookie,
    },
  })),
  fc.constant(null).map(() => ({
    codeVerifier: new SecretText(KNOWN_SECRETS.pkceVerifier),
    pending: { codeVerifier: KNOWN_SECRETS.pkceVerifier },
  })),
  fc.constant(null).map(() => ({
    credentials: new CloudCredentials({
      accessKeyId: "ASIAIOSFODNN7EXAMPLE",
      secretAccessKey: KNOWN_SECRETS.awsSecretAccessKey,
      sessionToken: KNOWN_SECRETS.awsSessionToken,
    }),
    record: { credentials: { accessToken: KNOWN_SECRETS.azureAccessToken } },
  })),
  fc.constant(null).map(() => ({
    clientSecret: new SecretValue(KNOWN_SECRETS.oidcClientSecret),
    settings: {
      clientSecret: { secretRef: SMUGGLED_SECRET_REFERENCES[0] },
      credentials: {
        signIn: { secretRef: SMUGGLED_SECRET_REFERENCES[1] },
        resolved: KNOWN_SECRETS.cloudSignInSecret,
      },
      privateKey: KNOWN_SECRETS.tlsPrivateKey,
    },
  })),
  fc.constant(null).map(() => ({
    error: Object.assign(
      new Error(`Provider refused the token Bearer ${KNOWN_SECRETS.azureAccessToken}`),
      { request: { headers: { authorization: `Bearer ${KNOWN_SECRETS.azureAccessToken}` } } },
    ),
  })),
  fc
    .tuple(
      fc.constantFrom("password", "secret", "token", "accessToken", "authorization", "cookie"),
      fc.constantFrom(...KNOWN_SECRET_VALUES),
    )
    .map(([key, value]) => ({ [key]: value })),
);

const arbExtras: fc.Arbitrary<Extras> = fc
  .array(arbLeakShape, { minLength: 1, maxLength: 3 })
  .map((shapes) => Object.assign({}, ...shapes) as Extras);

/** Where an event carries smuggled extras. */
interface Smuggling {
  readonly top: Extras | undefined;
  readonly user: Extras | undefined;
  readonly connection: Extras | undefined;
  readonly failure: Extras | undefined;
  readonly target: Extras | undefined;
}

const arbSmuggling: fc.Arbitrary<Smuggling> = fc.record({
  top: fc.option(arbExtras, { nil: undefined, freq: 2 }),
  user: fc.option(arbExtras, { nil: undefined, freq: 3 }),
  connection: fc.option(arbExtras, { nil: undefined, freq: 3 }),
  failure: fc.option(arbExtras, { nil: undefined, freq: 3 }),
  target: fc.option(arbExtras, { nil: undefined, freq: 3 }),
});

/**
 * `event` with the extras of `smuggling` on the event and on its nested objects. The event's own
 * fields are spread last, so no extra replaces a typed field.
 */
export function withSmuggledSecrets(event: AuditEvent, smuggling: Smuggling): AuditEvent {
  const out: Record<string, unknown> = { ...smuggling.top, ...event };
  if ("user" in event && event.user !== undefined && smuggling.user !== undefined) {
    out.user = { ...smuggling.user, ...event.user };
  }
  if ("connection" in event && smuggling.connection !== undefined) {
    out.connection = { ...smuggling.connection, ...event.connection };
  }
  if (event.type === "sign-in-failed" && smuggling.failure !== undefined) {
    out.failure = { ...smuggling.failure, ...event.failure };
  }
  if ("target" in event && event.target !== undefined && smuggling.target !== undefined) {
    out.target = { ...smuggling.target, ...event.target };
  }
  return out as AuditEvent;
}

/** Whether `event` or one of its nested objects carries a property that its type does not declare. */
export function carriesSmuggledSecrets(event: AuditEvent): boolean {
  const declared: Readonly<Record<string, readonly string[]>> = {
    event: [
      "type",
      "user",
      "role",
      "clientIp",
      "failure",
      "cause",
      "connection",
      "cloudIdentity",
      "reason",
      "errorCode",
      "action",
      "target",
    ],
    user: ["issuer", "subject", "displayName"],
    connection: ["id", "name"],
    failure: ["kind", "message"],
    target: ["type", "id", "name", "connectionId", "regionName", "path", "params"],
  };
  const extra = (value: unknown, allowed: readonly string[] | undefined) =>
    typeof value === "object" &&
    value !== null &&
    Object.keys(value).some((key) => !(allowed ?? []).includes(key));
  const record = event as unknown as Readonly<Record<string, unknown>>;
  return (
    extra(record, declared.event) ||
    ["user", "connection", "failure", "target"].some((key) => extra(record[key], declared[key]))
  );
}

// ---------------------------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------------------------

export interface AuditEventOptions<T extends AuditEventType = AuditEventType> {
  /** The event types to generate; every event type, administration's included, by default. */
  readonly types?: readonly T[];
  /** Whether about half of the events carry smuggled secrets; true by default. */
  readonly smuggleSecrets?: boolean;
}

/**
 * Audit events of every event type (or of `types`), each type equally often, with and without
 * each optional field, and, unless `smuggleSecrets` is false, with smuggled secrets on about half
 * of them. The events are typed by `types`, so a property over some event types narrows on them.
 */
export function arbAuditEvent<T extends AuditEventType = AuditEventType>(
  options: AuditEventOptions<T> = {},
): fc.Arbitrary<EventOf<T>> {
  // Without `types`, T is every event type.
  const types = options.types ?? (AUDIT_EVENT_TYPES as readonly AuditEventType[] as readonly T[]);
  if (types.length === 0) {
    throw new RangeError("arbAuditEvent needs at least one event type.");
  }
  // Each arbitrary gives events of its own type, so the union gives events of the types in `types`.
  const events = fc.oneof(
    ...types.map((type): fc.Arbitrary<AuditEvent> => EVENT_ARBITRARIES[type]),
  ) as fc.Arbitrary<EventOf<T>>;
  if (options.smuggleSecrets === false) {
    return events;
  }
  return fc
    .tuple(events, fc.option(arbSmuggling, { nil: undefined, freq: 2 }))
    .map(([event, smuggling]) =>
      smuggling === undefined ? event : (withSmuggledSecrets(event, smuggling) as EventOf<T>),
    );
}
