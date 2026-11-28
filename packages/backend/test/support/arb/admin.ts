// fast-check arbitraries for administration (administration tasks.md, task 3.6; design.md,
// "SavedConnectionStore, DefinitionStore, and the cipher", Testing Strategy, and Properties 5, 6,
// 8, and 9; Req 1.6, 1.9, 1.10, 1.17).
//
// - `arbCredentialValue` gives credential values for the cipher round trip (Property 5): the empty
//   value, short ASCII values, non-ASCII values (combining marks, emoji, right-to-left text, CJK),
//   values of 1,000 code units and more, and, unless `wellFormed` is set, values with an unpaired
//   surrogate.
// - `arbKey` gives 32-byte credential keys, the all-zero and all-0xff keys at times.
//   `arbKeyPair` gives a key with a different 32-byte key, one bit apart at times, and
//   `arbWrongLengthKey` a key of any other length up to 64 bytes. `arbTamper` with `applyTamper`
//   changes the IV, the tag, or the ciphertext of an encrypted value by flipping bits, dropping a
//   byte, or adding a byte, so the result always differs from the input.
// - `arbSavedConnection` gives one saved Cloud_Connection of each adapter type (simulated, AWS,
//   Azure) as the `SavedConnectionStore.save` arguments: its settings and its credential and
//   Cloud_Sign_In secret values. The AWS and Azure secrets use the setting names of design
//   choice 18; the simulated ones use arbitrary names. Every secret value starts with
//   `SECRET_MARKER` followed by an arbitrary well-formed credential value, so it is never empty
//   (the SavedSecretResolver refuses an empty value) and never a substring of other JSON by
//   chance, which Property 6 needs to search a response for it. `leakForms` gives the forms in
//   which a leaked value would appear in serialized JSON.
// - `arbCreateDeleteSequence` gives a sequence of creates, changes, and deletes for Properties 8
//   and 9, with Backend_Configuration identifiers: the identifiers to record as used before the
//   sequence, change and delete steps that name one of them at times (which administration
//   rejects, Req 1.8), and the UUIDs that the allocator draws, which repeat the Backend_Configuration
//   identifiers and each other so that a draw hits a used, a saved, or a deleted identifier.
// - `arbAdminStoreState` gives the stores of several Cloud_Connections for Property 9: saved and
//   Backend_Configuration Cloud_Connections, each with Data_Halls, stored Layouts, uploaded
//   Layout_Definitions and Topology_Definitions by uploading Session, and at most one applied
//   definition of each kind per Data_Hall. Region names repeat across Cloud_Connections, so two
//   Data_Halls of different Cloud_Connections share a Region name often.
//
// The generated Topology_Definitions carry the Cloud_Connection identifier and the Region name with
// empty entry lists, because Property 9 concerns which Data_Hall a definition names, not its
// entries; `arbTopologyDefinitionFile` (task 2.4) gives files with entries.
import { randomUUID } from "node:crypto";
import {
  type CloudAdapterType,
  COMPUTE_KINDS,
  type ConnectionId,
  type ConnectionView,
  type DataHall,
  type DataHallId,
  type FeatureId,
  type KindName,
  type LayoutDefinition,
  type LayoutDefinitionEntry,
  type LayoutDefinitionRack,
  type LayoutDefinitionRow,
  type Rack,
  type Row,
} from "@rackwalk/contract";
import fc from "fast-check";
import {
  CREDENTIAL_KEY_BYTES,
  type EncryptedValue,
} from "../../../src/administration/credential-cipher.js";
import type {
  SavedConnectionSettings,
  SavedSecretValues,
  SignInOptions,
} from "../../../src/administration/saved-connection-store.js";
import { dataHallId, entityKey, rackId, rowId } from "../../../src/core/keys.js";
import { FIXTURE_REGISTRY } from "./inventory.js";
import { arbSimSettings, removalCandidates } from "./sim-settings.js";

// ---------------------------------------------------------------------------------------------
// Credential values
// ---------------------------------------------------------------------------------------------

export interface CredentialValueOptions {
  /** Leave out the empty value. */
  readonly nonEmpty?: boolean;
  /** Leave out values with an unpaired surrogate, which `encodeURIComponent` and JSON alter. */
  readonly wellFormed?: boolean;
}

/** The length from which a generated value counts as long. */
export const LONG_CREDENTIAL_LENGTH = 1_000;

/** Values that a credential may hold and that exercise encodings. */
const NOTABLE_VALUES = [
  "0",
  " ",
  "\t\n",
  "\u0000",
  "AKIAIOSFODNN7EXAMPLE",
  "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  '{"secret":"x\\"y"}',
  "é",
  "e\u0301",
  "🔑",
  "👩‍👩‍👧",
  "東京-パスワード",
  "\u202eRTL",
  "\ufeffBOM",
] as const;

const LONE_SURROGATES = ["\ud800", "\udbff", "\udc00", "\udfff"] as const;

/** Whether a string holds no unpaired surrogate. */
export function isWellFormed(value: string): boolean {
  return !/\p{Cs}/u.test(value);
}

/** A long value: a short grapheme string repeated to at least `LONG_CREDENTIAL_LENGTH` code units. */
const arbLongValue: fc.Arbitrary<string> = fc
  .tuple(fc.string({ unit: "grapheme", minLength: 1, maxLength: 8 }), fc.nat({ max: 20 }))
  .map(([part, extra]) => part.repeat(Math.ceil(LONG_CREDENTIAL_LENGTH / part.length) + extra));

/** A value with an unpaired surrogate between two short strings. */
const arbIllFormedValue: fc.Arbitrary<string> = fc
  .tuple(
    fc.string({ maxLength: 4 }),
    fc.constantFrom(...LONE_SURROGATES),
    fc.string({ maxLength: 4 }),
  )
  .map(([before, surrogate, after]) => `${before}${surrogate}${after}`);

/**
 * A credential value: empty, notable, ASCII, non-ASCII, long, or, unless `wellFormed` is set, with
 * an unpaired surrogate.
 */
export function arbCredentialValue(options: CredentialValueOptions = {}): fc.Arbitrary<string> {
  const arbitraries: fc.WeightedArbitrary<string>[] = [
    { arbitrary: fc.constantFrom(...NOTABLE_VALUES), weight: 2 },
    { arbitrary: fc.string({ minLength: 1, maxLength: 64 }), weight: 3 },
    { arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 32 }), weight: 3 },
    { arbitrary: arbLongValue, weight: 1 },
  ];
  if (options.nonEmpty !== true) {
    arbitraries.push({ arbitrary: fc.constant(""), weight: 1 });
  }
  if (options.wellFormed !== true) {
    arbitraries.push({ arbitrary: arbIllFormedValue, weight: 1 });
  }
  const values = fc.oneof(...arbitraries);
  return options.wellFormed === true ? values.filter(isWellFormed) : values;
}

/** The start of every secret value of `arbSavedConnection`, which no other generated JSON holds. */
export const SECRET_MARKER = "§secret§";

/** A secret value of a saved Cloud_Connection: the marker, a number, and an arbitrary value. */
export const arbSecretValue: fc.Arbitrary<string> = fc
  .tuple(fc.nat({ max: 9_999 }), arbCredentialValue({ wellFormed: true }))
  .map(([n, value]) => `${SECRET_MARKER}${n}:${value}`);

/**
 * The forms in which a leaked value appears in serialized JSON: the value itself, and the value as
 * `JSON.stringify` escapes it inside a string.
 */
export function leakForms(value: string): string[] {
  const escaped = JSON.stringify(value).slice(1, -1);
  return escaped === value ? [value] : [value, escaped];
}

// ---------------------------------------------------------------------------------------------
// Keys and tampering
// ---------------------------------------------------------------------------------------------

/** A 32-byte credential key; the all-zero and the all-0xff keys at times. */
export const arbKey: fc.Arbitrary<Uint8Array> = fc.oneof(
  {
    arbitrary: fc
      .constantFrom(0x00, 0xff)
      .map((byte) => new Uint8Array(CREDENTIAL_KEY_BYTES).fill(byte)),
    weight: 1,
  },
  {
    arbitrary: fc.uint8Array({ minLength: CREDENTIAL_KEY_BYTES, maxLength: CREDENTIAL_KEY_BYTES }),
    weight: 6,
  },
);

/** Whether two byte arrays hold the same bytes. */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.byteLength === b.byteLength && a.every((byte, index) => byte === b[index]);
}

/** A key and a different 32-byte key, the wrong key for a decryption. */
export interface KeyPair {
  readonly key: Uint8Array;
  readonly wrongKey: Uint8Array;
}

/** A key with a wrong key: independent of it, or one bit apart at times. */
export const arbKeyPair: fc.Arbitrary<KeyPair> = fc
  .record({
    key: arbKey,
    other: arbKey,
    oneBitApart: fc.boolean(),
    index: fc.nat({ max: CREDENTIAL_KEY_BYTES - 1 }),
    bit: fc.nat({ max: 7 }),
  })
  .map(({ key, other, oneBitApart, index, bit }) => {
    if (!oneBitApart) {
      return { key, wrongKey: other };
    }
    const wrongKey = new Uint8Array(key);
    wrongKey[index] = (wrongKey[index] ?? 0) ^ (1 << bit);
    return { key, wrongKey };
  })
  .filter(({ key, wrongKey }) => !sameBytes(key, wrongKey));

/** A key of any length from 0 to 64 bytes other than 32. */
export const arbWrongLengthKey: fc.Arbitrary<Uint8Array> = fc
  .uint8Array({ maxLength: 2 * CREDENTIAL_KEY_BYTES })
  .filter((key) => key.byteLength !== CREDENTIAL_KEY_BYTES);

/** The parts of an encrypted value that a tamper changes. */
export const CIPHERTEXT_PARTS = ["iv", "tag", "ciphertext"] as const;

export type CiphertextPart = (typeof CIPHERTEXT_PARTS)[number];

/**
 * One change to an encrypted value: `flip` XORs one byte with a non-zero mask, `drop` removes one
 * byte, and `add` inserts one byte. `index` is taken modulo the part's length. A `flip` or a `drop`
 * of an empty part adds a byte instead, so every tamper changes the value.
 */
export interface Tamper {
  readonly part: CiphertextPart;
  readonly kind: "flip" | "drop" | "add";
  readonly index: number;
  readonly mask: number;
  readonly byte: number;
}

export const arbTamper: fc.Arbitrary<Tamper> = fc.record({
  part: fc.constantFrom(...CIPHERTEXT_PARTS),
  kind: fc.oneof(
    { arbitrary: fc.constant("flip" as const), weight: 4 },
    { arbitrary: fc.constantFrom("drop" as const, "add" as const), weight: 1 },
  ),
  index: fc.nat(),
  mask: fc.integer({ min: 1, max: 0xff }),
  byte: fc.integer({ min: 0, max: 0xff }),
});

function tamperBytes(bytes: Uint8Array, tamper: Tamper): Uint8Array {
  if (bytes.byteLength === 0 || tamper.kind === "add") {
    const at = tamper.index % (bytes.byteLength + 1);
    const out = new Uint8Array(bytes.byteLength + 1);
    out.set(bytes.subarray(0, at), 0);
    out[at] = tamper.byte;
    out.set(bytes.subarray(at), at + 1);
    return out;
  }
  const at = tamper.index % bytes.byteLength;
  if (tamper.kind === "drop") {
    const out = new Uint8Array(bytes.byteLength - 1);
    out.set(bytes.subarray(0, at), 0);
    out.set(bytes.subarray(at + 1), at);
    return out;
  }
  const out = new Uint8Array(bytes);
  out[at] = (out[at] ?? 0) ^ tamper.mask;
  return out;
}

/** The encrypted value with one part changed by the tamper; the input is left unchanged. */
export function applyTamper(encrypted: EncryptedValue, tamper: Tamper): EncryptedValue {
  return { ...encrypted, [tamper.part]: tamperBytes(encrypted[tamper.part], tamper) };
}

// ---------------------------------------------------------------------------------------------
// Saved Cloud_Connections
// ---------------------------------------------------------------------------------------------

export const ADAPTER_TYPES = [
  "simulated",
  "aws",
  "azure",
] as const satisfies readonly CloudAdapterType[];

/** One saved Cloud_Connection as the `SavedConnectionStore.save` arguments, without its identifier. */
export interface SavedConnectionDraft {
  readonly settings: SavedConnectionSettings;
  /** Every credential and Cloud_Sign_In secret of the Cloud_Connection, each with a value. */
  readonly secrets: SavedSecretValues;
  /** Every value of `secrets`, for the checks that no response holds one (Property 6). */
  readonly secretValues: readonly string[];
}

/** One saved Cloud_Connection with its identifier. */
export interface SavedConnectionCase extends SavedConnectionDraft {
  readonly id: ConnectionId;
}

export interface SavedConnectionOptions {
  /** The adapter types to draw from; all three by default. */
  readonly adapterTypes?: readonly CloudAdapterType[];
}

/** A version-4 UUID as a Cloud_Connection identifier. */
export const arbConnectionUuid: fc.Arbitrary<ConnectionId> = fc
  .uuid({ version: 4 })
  .map((uuid) => uuid as ConnectionId);

const arbNonBlank = (maxLength: number): fc.Arbitrary<string> =>
  fc.string({ unit: "grapheme", minLength: 1, maxLength }).filter((value) => value.trim() !== "");

const arbConnectionName: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("Production AWS", "Lab ☁️", "東京リージョン", "a", "Azure (sovereign)"),
  arbNonBlank(24),
);

/** A credential or Cloud_Sign_In setting name of a simulated Cloud_Connection. */
const arbSettingName: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("token", "apiKey", "password", "client secret", "ключ", "a/b%c"),
  arbNonBlank(12),
);

/** Secrets under distinct arbitrary setting names. */
function arbNamedSecrets(maxLength: number): fc.Arbitrary<Record<string, string>> {
  return fc
    .uniqueArray(fc.tuple(arbSettingName, arbSecretValue), {
      maxLength,
      selector: ([name]) => name,
    })
    .map((entries) => Object.fromEntries(entries));
}

const arbSignInOptionValue: fc.Arbitrary<string | number | boolean> = fc.oneof(
  fc.string({ maxLength: 16 }),
  fc.integer(),
  fc.boolean(),
);

const arbSimulatedSignInOptions: fc.Arbitrary<SignInOptions> = fc
  .uniqueArray(fc.tuple(arbSettingName, arbSignInOptionValue), {
    maxLength: 3,
    selector: ([name]) => name,
  })
  .map((entries) => Object.fromEntries(entries));

function arbExcludedResourceTypes(adapterType: CloudAdapterType): fc.Arbitrary<string[]> {
  const known =
    adapterType === "aws"
      ? ["AWS::EC2::Volume", "AWS::S3::Bucket", "AWS::RDS::DBInstance"]
      : adapterType === "azure"
        ? ["Microsoft.Compute/disks", "Microsoft.Network/loadBalancers"]
        : ["disk", "database"];
  return fc.uniqueArray(fc.oneof(fc.constantFrom(...known), arbNonBlank(16)), { maxLength: 3 });
}

const arbRemovals: fc.Arbitrary<FeatureId[]> = fc.subarray(removalCandidates(FIXTURE_REGISTRY), {
  maxLength: 3,
});

/** The fields that every adapter type shares. */
function arbCommon(adapterType: CloudAdapterType) {
  return fc.record({
    name: arbConnectionName,
    capabilityRemovals: arbRemovals,
    excludedResourceTypes: arbExcludedResourceTypes(adapterType),
  });
}

/** The Cloud_Sign_In of a draft: its options and its secrets, or none. */
interface SignInDraft {
  readonly options: SignInOptions;
  readonly secrets: Record<string, string>;
}

function draftOf(
  settings: SavedConnectionSettings,
  credentials: Record<string, string>,
  signIn: SignInDraft | undefined,
): SavedConnectionDraft {
  const withSignIn: SavedConnectionSettings =
    signIn === undefined ? settings : { ...settings, cloudSignInOptions: signIn.options };
  return {
    settings: withSignIn,
    secrets: {
      credentials,
      ...(signIn !== undefined ? { cloudSignIn: signIn.secrets } : {}),
    },
    secretValues: [...Object.values(credentials), ...Object.values(signIn?.secrets ?? {})],
  };
}

const arbSimulatedDraft: fc.Arbitrary<SavedConnectionDraft> = fc
  .record({
    common: arbCommon("simulated"),
    sim: arbSimSettings({ registry: FIXTURE_REGISTRY }),
    endpoint: fc.option(fc.constantFrom("https://sim.example.test", "sim://lab"), {
      nil: undefined,
    }),
    credentials: arbNamedSecrets(3),
    signIn: fc.option(
      fc.record({ options: arbSimulatedSignInOptions, secrets: arbNamedSecrets(2) }),
      { nil: undefined },
    ),
  })
  .map(({ common, sim, endpoint, credentials, signIn }) =>
    draftOf(
      {
        ...common,
        adapterType: "simulated",
        simSettings: sim.settings,
        ...(endpoint !== undefined ? { endpoint } : {}),
      },
      credentials,
      signIn,
    ),
  );

const arbAccountId: fc.Arbitrary<string> = fc
  .array(fc.integer({ min: 0, max: 9 }), { minLength: 12, maxLength: 12 })
  .map((digits) => digits.join(""));

/** The AWS read credentials of design choice 18: an access key or a role to assume. */
const arbAwsCredentials: fc.Arbitrary<Record<string, string>> = fc.oneof(
  fc.record(
    { accessKeyId: arbSecretValue, secretAccessKey: arbSecretValue, sessionToken: arbSecretValue },
    { requiredKeys: ["accessKeyId", "secretAccessKey"] },
  ),
  fc.record({ roleArn: arbSecretValue }),
);

const arbAwsSignIn: fc.Arbitrary<SignInDraft> = fc.record({
  options: fc.record(
    {
      region: fc.constantFrom("eu-west-1", "us-east-1", "ap-northeast-1"),
      issuerUrl: fc.constantFrom(
        "https://d-1234567890.awsapps.com/start",
        "https://example.awsapps.com/start/",
      ),
      accountId: arbAccountId,
    },
    { requiredKeys: [] },
  ),
  secrets: fc.record({ clientSecret: arbSecretValue }, { requiredKeys: [] }),
});

const arbAwsDraft: fc.Arbitrary<SavedConnectionDraft> = fc
  .record({
    common: arbCommon("aws"),
    credentials: arbAwsCredentials,
    signIn: fc.option(arbAwsSignIn, { nil: undefined }),
  })
  .map(({ common, credentials, signIn }) =>
    draftOf({ ...common, adapterType: "aws" }, credentials, signIn),
  );

/** The Azure read credentials of design choice 18: the service principal and the subscription. */
const arbAzureCredentials: fc.Arbitrary<Record<string, string>> = fc.record({
  tenantId: arbSecretValue,
  clientId: arbSecretValue,
  clientSecret: arbSecretValue,
  subscriptionId: arbSecretValue,
});

const arbAzureSignIn: fc.Arbitrary<SignInDraft> = fc.record({
  options: fc.record(
    { tenantId: fc.uuid({ version: 4 }), clientId: fc.uuid({ version: 4 }) },
    { requiredKeys: [] },
  ),
  secrets: fc.record({ clientSecret: arbSecretValue }, { requiredKeys: [] }),
});

const arbAzureDraft: fc.Arbitrary<SavedConnectionDraft> = fc
  .record({
    common: arbCommon("azure"),
    endpoint: fc.option(
      fc.constantFrom(
        "https://management.usgovcloudapi.net",
        "https://management.chinacloudapi.cn",
      ),
      { nil: undefined },
    ),
    credentials: arbAzureCredentials,
    signIn: fc.option(arbAzureSignIn, { nil: undefined }),
  })
  .map(({ common, endpoint, credentials, signIn }) =>
    draftOf(
      { ...common, adapterType: "azure", ...(endpoint !== undefined ? { endpoint } : {}) },
      credentials,
      signIn,
    ),
  );

const DRAFTS: Readonly<Record<CloudAdapterType, fc.Arbitrary<SavedConnectionDraft>>> = {
  simulated: arbSimulatedDraft,
  aws: arbAwsDraft,
  azure: arbAzureDraft,
};

/** A saved Cloud_Connection of one of the adapter types, without its identifier. */
export function arbSavedConnectionDraft(
  options: SavedConnectionOptions = {},
): fc.Arbitrary<SavedConnectionDraft> {
  const types = options.adapterTypes ?? ADAPTER_TYPES;
  return fc.oneof(...types.map((type) => DRAFTS[type]));
}

/** A saved Cloud_Connection of one of the adapter types under a version-4 UUID. */
export function arbSavedConnection(
  options: SavedConnectionOptions = {},
): fc.Arbitrary<SavedConnectionCase> {
  return fc
    .tuple(arbConnectionUuid, arbSavedConnectionDraft(options))
    .map(([id, draft]) => ({ id, ...draft }));
}

// ---------------------------------------------------------------------------------------------
// Create, change, and delete sequences
// ---------------------------------------------------------------------------------------------

/**
 * The Cloud_Connection that a change or a delete names: with `configured`, one of the
 * Backend_Configuration identifiers, else one of the saved Cloud_Connections at that step, the
 * `pick`-th modulo their count. `targetOf` resolves it.
 */
export interface StepTarget {
  readonly configured: boolean;
  readonly pick: number;
}

export type AdminConnectionStep =
  | { readonly kind: "create"; readonly draft: SavedConnectionDraft }
  | {
      readonly kind: "change";
      readonly target: StepTarget;
      readonly name: string;
      /** Where present, the new value of the target's first credential (`changeOf`). */
      readonly secretValue?: string;
    }
  | { readonly kind: "delete"; readonly target: StepTarget };

export interface CreateDeleteCase {
  /** The Backend_Configuration identifiers, recorded as used before the first step. */
  readonly configuredIds: readonly ConnectionId[];
  readonly steps: readonly AdminConnectionStep[];
  /**
   * The UUIDs that the allocator draws, in order (`uuidSourceOf`). They repeat each other and the
   * Backend_Configuration identifiers that are UUIDs, so later draws hit used identifiers.
   */
  readonly uuidDraws: readonly string[];
}

/** Backend_Configuration identifiers that are not UUIDs. */
const NAMED_CONFIGURED_IDS = ["sim-1", "prod-aws", "Lab Azure"] as const;

const arbStepTarget: fc.Arbitrary<StepTarget> = fc.record({
  configured: fc.oneof(
    { arbitrary: fc.constant(false), weight: 3 },
    { arbitrary: fc.constant(true), weight: 1 },
  ),
  pick: fc.nat(),
});

const arbStep: fc.Arbitrary<AdminConnectionStep> = fc.oneof(
  {
    arbitrary: arbSavedConnectionDraft().map((draft) => ({ kind: "create" as const, draft })),
    weight: 3,
  },
  {
    arbitrary: fc
      .record(
        { target: arbStepTarget, name: arbConnectionName, secretValue: arbSecretValue },
        { requiredKeys: ["target", "name"] },
      )
      .map((change) => ({ kind: "change" as const, ...change })),
    weight: 2,
  },
  {
    arbitrary: arbStepTarget.map((target) => ({ kind: "delete" as const, target })),
    weight: 2,
  },
);

/** Creates, changes, and deletes of saved Cloud_Connections among Backend_Configuration ones. */
export function arbCreateDeleteSequence(): fc.Arbitrary<CreateDeleteCase> {
  return fc.uniqueArray(fc.uuid({ version: 4 }), { minLength: 1, maxLength: 6 }).chain((pool) =>
    fc.record({
      configuredIds: fc
        .tuple(
          fc.subarray(pool, { maxLength: Math.min(2, pool.length) }),
          fc.subarray([...NAMED_CONFIGURED_IDS], { maxLength: 2 }),
        )
        .map(([uuids, named]) => [...uuids, ...named] as ConnectionId[]),
      steps: fc.array(arbStep, { minLength: 1, maxLength: 12 }),
      uuidDraws: fc.array(fc.constantFrom(...pool), { maxLength: 24 }),
    }),
  );
}

/**
 * The `randomUuid` of a `SavedConnectionStore` for a case: the case's draws in order, then fresh
 * random UUIDs.
 */
export function uuidSourceOf(c: Pick<CreateDeleteCase, "uuidDraws">): () => string {
  let next = 0;
  return () => {
    const drawn = c.uuidDraws[next];
    next += 1;
    return drawn ?? randomUUID();
  };
}

/** The identifier that a step names, or `undefined` where it names a list that is empty. */
export function targetOf(
  target: StepTarget,
  savedIds: readonly ConnectionId[],
  configuredIds: readonly ConnectionId[],
): ConnectionId | undefined {
  const ids = target.configured ? configuredIds : savedIds;
  return ids.length === 0 ? undefined : ids[target.pick % ids.length];
}

/**
 * The `SavedConnectionStore.save` arguments of a change step for the Cloud_Connection that `view`
 * shows: the settings with the step's name, and, where the step gives a value and the Cloud_Connection
 * holds a credential, that value for its first credential. Every other secret is left out, so the
 * store keeps it (Req 1.3).
 */
export function changeOf(
  step: Extract<AdminConnectionStep, { kind: "change" }>,
  view: ConnectionView,
): { settings: SavedConnectionSettings; secrets: SavedSecretValues } {
  const settings: SavedConnectionSettings = {
    name: step.name,
    adapterType: view.adapterType,
    capabilityRemovals: [...view.capabilityRemovals],
    excludedResourceTypes: [...view.excludedResourceTypes],
    ...(view.endpoint !== undefined ? { endpoint: view.endpoint } : {}),
    ...(view.simSettings !== undefined ? { simSettings: structuredClone(view.simSettings) } : {}),
    ...(view.cloudSignIn !== undefined
      ? { cloudSignInOptions: { ...view.cloudSignIn.options } }
      : {}),
  };
  const first = view.credentialNames[0];
  const secrets: SavedSecretValues =
    step.secretValue !== undefined && first !== undefined
      ? { credentials: { [first]: step.secretValue } }
      : {};
  return { settings, secrets };
}

// ---------------------------------------------------------------------------------------------
// Store states across several Cloud_Connections
// ---------------------------------------------------------------------------------------------

/** The number of Sessions that upload definitions in an `AdminStoreState`. */
export const ADMIN_STORE_UPLOADERS = 3;

/** A definition that one Session uploaded, by the Session's index below `ADMIN_STORE_UPLOADERS`. */
export interface UploadedDefinition<T> {
  readonly uploader: number;
  readonly definition: T;
}

/** A Topology_Definition that names its Data_Hall and holds no entries. */
export interface EmptyTopologyDefinition {
  readonly connectionId: ConnectionId;
  readonly regionName: string;
  readonly entities: never[];
  readonly components: never[];
  readonly links: never[];
  readonly memberships: never[];
}

/** The stores of one Cloud_Connection. */
export interface AdminStoreConnection {
  readonly id: ConnectionId;
  /** Whether administration saved the Cloud_Connection or the Backend_Configuration defines it. */
  readonly origin: "saved" | "configured";
  /** The saved Cloud_Connection, present exactly when `origin` is `saved`; its `id` is `id`. */
  readonly saved?: SavedConnectionCase;
  /** The Region names of its Data_Halls, distinct. */
  readonly regionNames: readonly string[];
  /** The stored Layouts, at most one per Data_Hall. */
  readonly storedLayouts: readonly DataHall[];
  readonly uploadedLayoutDefinitions: readonly UploadedDefinition<LayoutDefinition>[];
  /** At most one per Data_Hall. */
  readonly appliedLayoutDefinitions: readonly LayoutDefinition[];
  readonly uploadedTopologyDefinitions: readonly UploadedDefinition<EmptyTopologyDefinition>[];
  /** At most one per Data_Hall. */
  readonly appliedTopologyDefinitions: readonly EmptyTopologyDefinition[];
}

export interface AdminStoreState {
  /** At least two Cloud_Connections with distinct identifiers, the first of them saved. */
  readonly connections: readonly AdminStoreConnection[];
  /** Which saved Cloud_Connection to delete, modulo their count (`deleteTargetOf`). */
  readonly deletePick: number;
}

/** The Data_Hall identifiers of one Cloud_Connection of a state. */
export function dataHallIdsOf(connection: AdminStoreConnection): DataHallId[] {
  return connection.regionNames.map((region) => dataHallId(connection.id, region));
}

/** The saved Cloud_Connection that a state deletes. */
export function deleteTargetOf(state: AdminStoreState): AdminStoreConnection {
  const saved = state.connections.filter((connection) => connection.origin === "saved");
  const target = saved[state.deletePick % saved.length];
  if (target === undefined) {
    throw new Error("An AdminStoreState holds at least one saved Cloud_Connection.");
  }
  return target;
}

/** Region names, often shared across Cloud_Connections, with `/`, `:`, and non-ASCII at times. */
const arbRegionName: fc.Arbitrary<string> = fc.oneof(
  {
    arbitrary: fc.constantFrom("us-east-1", "eu-west-1", "westeurope", "region/a", "a:b", "東京"),
    weight: 4,
  },
  { arbitrary: arbNonBlank(12), weight: 1 },
);

/** The size of a generated Layout or Layout_Definition of one Data_Hall. */
interface HallShape {
  readonly rows: number;
  readonly racksPerRow: number;
  readonly entries: number;
  readonly racksPerRowOption?: number;
}

const arbHallShape: fc.Arbitrary<HallShape> = fc.record(
  {
    rows: fc.integer({ min: 0, max: 2 }),
    racksPerRow: fc.integer({ min: 0, max: 2 }),
    entries: fc.integer({ min: 0, max: 3 }),
    racksPerRowOption: fc.integer({ min: 1, max: 50 }),
  },
  { requiredKeys: ["rows", "racksPerRow", "entries"] },
);

const RACK_KINDS: readonly { rackKind: KindName; equipmentKind: KindName; slots: number }[] = [
  { rackKind: COMPUTE_KINDS.vmRack, equipmentKind: COMPUTE_KINDS.vmServer, slots: 40 },
  { rackKind: COMPUTE_KINDS.hostRack, equipmentKind: COMPUTE_KINDS.hostServer, slots: 20 },
];

function rackKindAt(position: number): (typeof RACK_KINDS)[number] {
  return RACK_KINDS[position % RACK_KINDS.length] as (typeof RACK_KINDS)[number];
}

function positions(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index + 1);
}

function zoneOf(region: string, rowPosition: number): string | null {
  return rowPosition === 2 ? null : `${region}-az${rowPosition}`;
}

/** A Layout_Definition of one Data_Hall: its entries fill the first Rack of the first Row. */
function layoutDefinitionOf(
  connectionId: ConnectionId,
  regionName: string,
  shape: HallShape,
): LayoutDefinition {
  const rows: LayoutDefinitionRow[] = positions(shape.rows).map((position) => ({
    position,
    availabilityZone: zoneOf(regionName, position),
  }));
  const racks: LayoutDefinitionRack[] = rows.flatMap((row) =>
    positions(shape.racksPerRow).map((position) => ({
      rowPosition: row.position,
      position,
      rackKind: rackKindAt(row.position + position).rackKind,
    })),
  );
  const first = racks[0];
  const entries: LayoutDefinitionEntry[] =
    first === undefined
      ? []
      : positions(shape.entries).map((slot) => ({
          providerId: `${regionName}-item-${slot}`,
          equipmentKind: rackKindAt(first.rowPosition + first.position).equipmentKind,
          rowPosition: first.rowPosition,
          rackPosition: first.position,
          firstSlot: slot,
        }));
  return {
    connectionId,
    regionName,
    ...(shape.racksPerRowOption !== undefined
      ? { options: { racksPerRow: shape.racksPerRowOption } }
      : {}),
    rows,
    racks,
    entries,
  };
}

/** A stored Layout of one Data_Hall: its Equipment fills the first Rack of the first Row. */
function storedHallOf(connectionId: ConnectionId, regionName: string, shape: HallShape): DataHall {
  const hall = dataHallId(connectionId, regionName);
  const rows: Row[] = positions(shape.rows).map((rowPosition) => {
    const row = rowId(hall, rowPosition);
    const racks: Rack[] = positions(shape.racksPerRow).map((position) => {
      const kind = rackKindAt(rowPosition + position);
      const filled = rowPosition === 1 && position === 1;
      return {
        id: rackId(row, position),
        position,
        rackKind: kind.rackKind,
        slotCount: kind.slots,
        placements: filled
          ? positions(shape.entries).map((slot) => ({
              entityKey: entityKey(connectionId, `${regionName}-item-${slot}`),
              equipmentKind: kind.equipmentKind,
              firstSlot: slot,
              slotSpan: 1,
            }))
          : [],
      };
    });
    return {
      id: row,
      position: rowPosition,
      availabilityZone: zoneOf(regionName, rowPosition),
      racks,
    };
  });
  return { id: hall, connectionId, regionName, rows };
}

function topologyDefinitionOf(
  connectionId: ConnectionId,
  regionName: string,
): EmptyTopologyDefinition {
  return { connectionId, regionName, entities: [], components: [], links: [], memberships: [] };
}

const arbUploader: fc.Arbitrary<number> = fc.nat({ max: ADMIN_STORE_UPLOADERS - 1 });

/** What one Data_Hall holds in the stores. */
const arbHallState = fc.record({
  storedLayout: fc.option(arbHallShape, { nil: undefined }),
  appliedLayout: fc.option(arbHallShape, { nil: undefined }),
  appliedTopology: fc.boolean(),
  uploadedLayouts: fc.array(fc.tuple(arbUploader, arbHallShape), { maxLength: 2 }),
  uploadedTopologies: fc.array(arbUploader, { maxLength: 2 }),
});

function arbStoreConnection(
  id: ConnectionId,
  origin: AdminStoreConnection["origin"],
): fc.Arbitrary<AdminStoreConnection> {
  return fc
    .record({
      draft:
        origin === "saved"
          ? arbSavedConnectionDraft().map((draft): SavedConnectionDraft | undefined => draft)
          : fc.constant(undefined),
      halls: fc.uniqueArray(fc.tuple(arbRegionName, arbHallState), {
        maxLength: 3,
        selector: ([region]) => region,
      }),
    })
    .map(({ draft, halls }): AdminStoreConnection => {
      const regionNames = halls.map(([region]) => region);
      return {
        id,
        origin,
        ...(draft !== undefined ? { saved: { id, ...draft } } : {}),
        regionNames,
        storedLayouts: halls.flatMap(([region, hall]) =>
          hall.storedLayout === undefined ? [] : [storedHallOf(id, region, hall.storedLayout)],
        ),
        uploadedLayoutDefinitions: halls.flatMap(([region, hall]) =>
          hall.uploadedLayouts.map(([uploader, shape]) => ({
            uploader,
            definition: layoutDefinitionOf(id, region, shape),
          })),
        ),
        appliedLayoutDefinitions: halls.flatMap(([region, hall]) =>
          hall.appliedLayout === undefined
            ? []
            : [layoutDefinitionOf(id, region, hall.appliedLayout)],
        ),
        uploadedTopologyDefinitions: halls.flatMap(([region, hall]) =>
          hall.uploadedTopologies.map((uploader) => ({
            uploader,
            definition: topologyDefinitionOf(id, region),
          })),
        ),
        appliedTopologyDefinitions: halls.flatMap(([region, hall]) =>
          hall.appliedTopology ? [topologyDefinitionOf(id, region)] : [],
        ),
      };
    });
}

/**
 * The stores of two to four Cloud_Connections, the first saved and each other one saved or defined
 * in the Backend_Configuration, with the Cloud_Connection to delete.
 */
export function arbAdminStoreState(): fc.Arbitrary<AdminStoreState> {
  return fc
    .record({
      ids: fc.uniqueArray(arbConnectionUuid, { minLength: 2, maxLength: 4 }),
      configured: fc.array(fc.boolean(), { minLength: 4, maxLength: 4 }),
      deletePick: fc.nat(),
    })
    .chain(({ ids, configured, deletePick }) =>
      fc
        .tuple(
          ...ids.map((id, index) =>
            arbStoreConnection(
              id,
              index > 0 && configured[index] === true ? "configured" : "saved",
            ),
          ),
        )
        .map((connections): AdminStoreState => ({ connections, deletePick })),
    );
}
