// The generic Production_Adapter (administration design.md, "ProductionAdapter (backend)" and design
// choices 12 to 14; administration Req 2.2, 2.4, 2.5, 2.10, 2.11, 2.13, 2.23 to 2.25). AWS and Azure
// differ only in their `ProviderClient` and in the Provider_Supports of the enabled Extensions, so
// one class serves both.
//
// Full read. `retrieveInventory` runs the readers in a fixed order, so that each receives the right
// `ProviderReadContext.compute`:
// 1. The Compute_Extension's readers run first, with an empty `ComputeItems`: the Regions, zones,
//    and VMs are what they produce, not what they read. They are the only readers of VMs.
// 2. The adapter forms the `ComputeItems` from the Hosts and VMs that they report and the Regions
//    and Availability_Zones that those carry.
// 3. Every other enabled Extension's readers run with that `ComputeItems`; the adapter folds the
//    `computeRelationships` that they report into the Hosts and VMs.
// The `RawInventory` holds only the Regions and Availability_Zones of the reported entities and
// fallback-kind resources (Req 2.24), the fallback-kind resources that the classifier keeps
// (hall-model Req 9.29, 9.31), and no Hosting_Association (Req 2.4).
//
// Errors. The client classifies a provider error (`ProviderClient.classifyReadError`). A read that
// the provider refuses for lack of permission is no failure: the adapter leaves out that reader's
// items only, completes the retrieval, and adds one `IncompleteRead` per kind of the reader, with
// the Region where the refused request reads one Region (Req 2.25). An authentication error, a
// provider error, and a rate-limit response fail the request as the contract `AdapterFailure`s.
// A successful reader can also report non-failing `incompleteReads`; the adapter keeps one record
// per kind and Region of them (generic-resources design.md, design choice 4; generic-resources
// Req 4.6, 4.7). Fallback-kind resources compare provider identifiers exactly, or without case
// where the registration sets `providerIdComparison` (design choice 10; Req 4.2). An error that the client does not classify, such as a thrown SDK error, becomes a
// `ProviderFailure` whose problem text does not include the error's message, so that no provider
// detail, which might echo a credential, reaches a record. No method rejects.
//
// Read on request. `readOne` reads a VM through the client's `readOne` and an Extension entity,
// Component, Link, or fallback-kind resource by running again the reader that reported it in the
// last full read and selecting the item, because a Provider_Support reader has no single-item read
// (hall-model Req 8.16, 8.17). A key that the last full read did not report is read as a VM.
//
// Left_Out_Check. Each full read and each read on request builds one `buildLeftOutCheck` over the
// Cloud_Connection's `excludedResourceTypes` and gives it as `ProviderReadContext.isLeftOut` to
// every reader that it runs, so that a reader can skip a left-out type as the classifier does
// (generic-resources design choice 20; Req 8.3, 10.4, 10.10).
//
// Console_Links (hall-polish Req 19.5). `consoleLink` calls the builder of the Provider_Support of
// the Extension that declares the target's kind, without a provider request; the Console_Link
// route checks what it returns against `allowedConsoleLink` (Req 19.6).
//
// Change_Events. The class exposes no `subscribeChangeEvents`: neither Production_Adapter emits
// Change_Events, and the full refreshes keep the Inventory current (Req 2.11; design choice 13).
//
// Operations (vm-operations design.md, "adapters/production-adapter.ts"; vm-operations Req 5.13,
// 5.19, 6.1, 6.4, 6.7, 7.1, 7.6, 7.7, 7.9, 7.10). `operations` holds the `operations` entries of the
// enabled Provider_Supports, by Operation name, for the Operations in the Capability_Set, and is
// present exactly where there is one and the registration gives `operationClientFor`. Each
// submission and permission check builds its provider client from the requesting User's
// Cloud_Identity through `operationClientFor`, never from the Cloud_Connection's credentials
// (Req 6.1). `submit` resolves when the entry calls `accepted` or `run` settles, whichever comes
// first, and `completion` settles when `run` does; a rejection is classified by
// `ProviderClient.classifyOperationError` and never retried (Req 7.1). `checkPermissions` answers
// Unknown where an entry has no check, the check rejects, or no client can be built. Operations do
// not pass the `ReadGate`'s pause (Req 7.9): they call the entries directly.
//
// Activity (hall-polish Req 26.5, 26.10). `readActivity` is present exactly where the
// Capability_Set includes an activity feature, which `productionAdapterConstructor` leaves out
// while the Cloud_Connection's Activity_Interval is 0. Each call asks the client for the measured
// values of the Hosts, VMs, and Components of the last full read, for the activity features in the
// Capability_Set, and reports each item through `stepActivity`, given the values it reported
// before. A failure leaves those values as they were; a refused read is a provider error, as in
// `readOne`, and a rate-limit response is the client's classification, as for every other read.
import {
  ACTIVITY_FEATURE_IDS,
  type ActivityFeatureId,
  type ActivityRead,
  type ActivityValues,
  type AdapterFailure,
  type AdapterOperationRequest,
  type AdapterOperations,
  type AdapterResult,
  type AuthResult,
  type AvailabilityZone,
  type CapabilitySet,
  type CloudAdapter,
  type CloudConnection,
  type CloudSignInDescriptor,
  COMPUTE_KINDS,
  type CompletionReport,
  type ComputeEntity,
  type ComputeItems,
  type ConsoleLinkTarget,
  type ErrorCategory,
  type IncompleteRead,
  type ItemKey,
  type KindName,
  type LeftOutCheck,
  type OpaqueCredentials,
  type OperationName,
  type OperationPermission,
  type OperationTarget,
  type ProviderId,
  type ProviderKindReader,
  type ProviderOperationResult,
  type ProviderOperationSupport,
  type ProviderOrder,
  type RawActivity,
  type RawComponent,
  type RawComputeRelationships,
  type RawEntity,
  type RawExtensionItems,
  type RawFallbackResource,
  type RawInventory,
  type RawItem,
  type RawItemCategory,
  type RawLink,
  type ReadResult,
  type Region,
  type SubmitResult,
} from "@rackwalk/contract";
import { entityKey } from "../core/keys.js";
import { COMPUTE_EXTENSION_NAME } from "../extensions/compute-name.js";
import { stepActivity } from "./activity-steps.js";
import { classifyFallbackResources } from "./fallback-classifier.js";
import { buildLeftOutCheck } from "./left-out-check.js";
import type { ProductionAdapterContext } from "./provider-support.js";
import { capabilitySetOperations } from "./simulated/capabilities.js";

// ---------------------------------------------------------------------------------------------
// The provider client
// ---------------------------------------------------------------------------------------------

/** A read request that the provider refused for lack of permission (Req 2.25). */
export interface RefusedRead {
  outcome: "refused";
  /** The Region that the refused request reads, where it reads one Region. */
  region?: string;
  /** What was refused, for Administrators, without any credential value. */
  problem: string;
}

/** A provider error as the client classifies it. */
export type ClassifiedReadError = RefusedRead | AdapterFailure;

/**
 * The provider client of one Production_Adapter, built from the Cloud_Connection's credentials and
 * used for read requests only (Req 2.7). `AwsClient` and `AzureClient` implement it; the
 * Provider_Support readers receive it as their `ProviderReadContext.client`.
 */
export interface ProviderClient {
  /** Authenticates with the Cloud_Connection's credentials (Req 1.4, 2.2). */
  authenticate(): Promise<AuthResult>;
  /**
   * Reads the current state of one VM (hall-model Req 8.16, 8.17): found with its values, or
   * not-found where the provider no longer reports it. `providerId` is the VM's identifier at the
   * provider, from which `key` derives.
   */
  readOne(key: ItemKey, providerId: ProviderId): Promise<AdapterResult<ReadResult>>;
  /**
   * Classifies an error that a read request of this client threw: a refused read, an
   * authentication error, a provider error, or a rate-limit response. `undefined` where the error
   * is none the client recognizes; the adapter then reports a provider error without its message.
   */
  classifyReadError(error: unknown): ClassifiedReadError | undefined;
  /**
   * Classifies an error that a Provider_Support Operation threw, by the Error Handling table of
   * vm-operations design.md (Req 7.6, 7.7, 7.10). The message holds no credential and no text of
   * the provider's message.
   */
  classifyOperationError(error: unknown): ClassifiedOperationError;
  /**
   * Reads the measured, unstepped Activity_Values of the items among `targets` with the
   * Cloud_Connection's credentials (hall-polish Req 26.5). Present where the provider client can
   * read activity; a failed request rejects, and `classifyReadError` classifies the error.
   */
  readActivity?(targets: ActivityTargets): Promise<RawActivity[]>;
}

/** A Component of the last full read whose activity a provider client may read. */
export type ActivityComponent = Pick<RawComponent, "providerId" | "kind" | "entityProviderId">;

/** What a provider client's activity read covers. */
export interface ActivityTargets {
  /** The Hosts and VMs of the last full read; empty before the first one. */
  readonly compute: ComputeItems;
  /**
   * The Components of the last full read, such as Virtual_Interfaces, for `interface-activity`;
   * absent or empty before the first one.
   */
  readonly components?: readonly ActivityComponent[];
  /** The activity features in the Capability_Set; the client reads only these. */
  readonly features: readonly ActivityFeatureId[];
}

/** An Operation failure as the client classifies it. */
export interface ClassifiedOperationError {
  readonly category: ErrorCategory;
  readonly message: string;
}

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

/**
 * The Operation_Permission of an Operation from the answers of the provider's permission check,
 * one per request that the Operation would make (Req 2.10, 2.23; design choice 14): Permitted only
 * where every request is permitted, Refused where one is refused, and Unknown otherwise, also
 * where no check is made (`undefined`) or the check covers no request.
 */
export function aggregatePermission(
  answers: readonly OperationPermission[] | undefined,
): OperationPermission {
  if (answers === undefined || answers.length === 0) {
    return "Unknown";
  }
  if (answers.includes("Refused")) {
    return "Refused";
  }
  return answers.every((answer) => answer === "Permitted") ? "Permitted" : "Unknown";
}

// ---------------------------------------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------------------------------------

const EMPTY_COMPUTE: ComputeItems = Object.freeze({
  regions: Object.freeze([]),
  availabilityZones: Object.freeze([]),
  entities: Object.freeze([]),
});

type Relationships = Pick<RawComputeRelationships, "groupEntities" | "pairAssociations">;

/** Appends the group entities and the other ends of `extra` to `into`, each once. */
function mergeRelationships(into: Relationships, extra: Readonly<Relationships>): void {
  if (extra.groupEntities !== undefined) {
    into.groupEntities ??= [];
    for (const id of extra.groupEntities) {
      if (!into.groupEntities.includes(id)) {
        into.groupEntities.push(id);
      }
    }
  }
  if (extra.pairAssociations !== undefined) {
    into.pairAssociations ??= {};
    for (const [kind, ends] of Object.entries(extra.pairAssociations)) {
      const target = into.pairAssociations[kind as KindName] ?? [];
      into.pairAssociations[kind as KindName] = target;
      for (const id of ends) {
        if (!target.includes(id)) {
          target.push(id);
        }
      }
    }
  }
}

function isComputeEntity(entity: RawEntity): boolean {
  return entity.kind === COMPUTE_KINDS.vm || entity.kind === COMPUTE_KINDS.host;
}

/**
 * The entity with the relationships folded in and without a Hosting_Association, which neither
 * provider reports (Req 2.4).
 */
function withRelationships(entity: RawEntity, extra: Relationships | undefined): RawEntity {
  const relationships: Relationships = {};
  mergeRelationships(relationships, entity);
  if (extra !== undefined) {
    mergeRelationships(relationships, extra);
  }
  const pairs = Object.entries(relationships.pairAssociations ?? {}).filter(
    ([kind]) => kind !== COMPUTE_KINDS.hostingAssociation,
  );
  const { groupEntities: _groups, pairAssociations: _pairs, ...rest } = entity;
  const result: RawEntity = { ...rest };
  if (relationships.groupEntities !== undefined) {
    result.groupEntities = relationships.groupEntities;
  }
  if (pairs.length > 0) {
    result.pairAssociations = Object.fromEntries(pairs) as Record<KindName, ProviderId[]>;
  }
  return result;
}

/** The distinct Regions and Availability_Zones of the located items, in first-seen order. */
function placesOf(items: readonly Pick<RawEntity, "region" | "availabilityZone">[]): {
  regions: Region[];
  availabilityZones: AvailabilityZone[];
} {
  const regions: Region[] = [];
  const zones: AvailabilityZone[] = [];
  const seenRegions = new Set<string>();
  const seenZones = new Set<string>();
  for (const item of items) {
    if (!seenRegions.has(item.region)) {
      seenRegions.add(item.region);
      regions.push({ name: item.region });
    }
    const zone = item.availabilityZone;
    if (zone !== undefined && zone !== "none") {
      const id = JSON.stringify([item.region, zone]);
      if (!seenZones.has(id)) {
        seenZones.add(id);
        zones.push({ name: zone, region: item.region });
      }
    }
  }
  return { regions, availabilityZones: zones };
}

// ---------------------------------------------------------------------------------------------
// The adapter
// ---------------------------------------------------------------------------------------------

/** What one reader's run gives: its items, the records of a refused read, or a failure. */
type ReaderOutcome =
  | { outcome: "ok"; items: RawExtensionItems }
  | { outcome: "refused"; records: IncompleteRead[] }
  | AdapterFailure;

/** Where an item of the last full read came from, so that `readOne` can read it again. */
interface ItemSource {
  readonly category: RawItemCategory;
  /** The index in `context.providerSupports`. */
  readonly support: number;
  /** The index in that Provider_Support's `readers`. */
  readonly reader: number;
}

/** The readers of one stage, each with its place. */
interface StageReader {
  readonly support: number;
  readonly reader: number;
  readonly read: ProviderKindReader<unknown>;
}

/** The items that one stage reports, each with the reader that reported it. */
interface StageItems {
  readonly support: number;
  readonly reader: number;
  readonly items: RawExtensionItems;
}

/** The constructor input of a Production_Adapter. */
export interface ProductionAdapterInput {
  readonly connection: Pick<CloudConnection, "id" | "excludedResourceTypes">;
  readonly context: ProductionAdapterContext;
  /** The `AwsClient` or `AzureClient`, built from the Cloud_Connection's credentials. */
  readonly client: ProviderClient;
  /** The provider's Cloud_Sign_In; the adapter factory overrides it with the flow's descriptor. */
  readonly cloudSignIn: CloudSignInDescriptor;
  /**
   * How `#assemble` compares the provider identifiers of fallback resources with the reported
   * items and with each other: `exact` (default) or `case-insensitive`, which the Azure
   * registration sets because Azure resource ids are case-insensitive (generic-resources
   * design.md, design choice 10).
   */
  readonly providerIdComparison?: "exact" | "case-insensitive";
  /**
   * Builds the provider client of one Operation or permission check from the credentials of the
   * requesting User's Cloud_Identity (vm-operations Req 6.1); throws where they are no credentials
   * of this provider. The AWS and Azure registrations give it; without it the adapter offers no
   * Operations, as in tests that only read.
   */
  readonly operationClientFor?: (credentials: OpaqueCredentials) => unknown;
}

/** The Operation entries of an adapter, by Operation name. */
type OperationEntries = ReadonlyMap<OperationName, ProviderOperationSupport<unknown>>;

/** The Cloud_Adapter of one AWS or Azure Cloud_Connection. */
export class ProductionAdapter implements CloudAdapter {
  readonly capabilitySet: CapabilitySet;
  readonly cloudSignIn: CloudSignInDescriptor | null;
  /** Absent, not undefined, where the adapter offers no Operation (`declare` defines no field). */
  declare readonly operations?: AdapterOperations;
  /**
   * Reads the stepped Activity_Values; present exactly where the Capability_Set includes an
   * activity feature (hall-polish Req 26.5).
   */
  declare readonly readActivity?: () => Promise<AdapterResult<ActivityRead>>;
  /** The stepped values last reported for each item, by category and provider identifier. */
  readonly #reportedActivity = new Map<string, ActivityValues>();
  readonly #connection: ProductionAdapterInput["connection"];
  readonly #context: ProductionAdapterContext;
  readonly #client: ProviderClient;
  /** Whether fallback resources compare provider identifiers without case (design choice 10). */
  readonly #caseInsensitiveProviderIds: boolean;
  /** The provider identifier prefix of this Cloud_Connection's keys. */
  readonly #keyPrefix: string;
  /** The sources of the items of the last full read. */
  #sources = new Map<ProviderId, ItemSource>();
  /** The relationships that other Extensions reported for each Host and VM in the last full read. */
  #relationships = new Map<ProviderId, Relationships>();
  /** The `ComputeItems` of the last full read. */
  #compute: ComputeItems = EMPTY_COMPUTE;
  /** The Components of the last full read, for the activity reads. */
  #activityComponents: readonly ActivityComponent[] = [];

  constructor(input: ProductionAdapterInput) {
    this.#connection = input.connection;
    this.#context = input.context;
    this.#client = input.client;
    this.#caseInsensitiveProviderIds = input.providerIdComparison === "case-insensitive";
    this.capabilitySet = input.context.capabilitySet;
    this.cloudSignIn = input.cloudSignIn;
    this.#keyPrefix = entityKey(input.connection.id, "" as ProviderId);
    const clientFor = input.operationClientFor;
    const entries = this.#operationEntries();
    if (clientFor !== undefined && entries.size > 0) {
      this.operations = Object.freeze({
        submit: (request: AdapterOperationRequest) => this.#submit(entries, clientFor, request),
        checkPermissions: (
          target: OperationTarget,
          operations: readonly OperationName[],
          credentials: OpaqueCredentials,
        ) => this.#checkPermissions(entries, clientFor, target, operations, credentials),
      });
    }
    const activityFeatures = ACTIVITY_FEATURE_IDS.filter((id) => this.capabilitySet.includes(id));
    if (activityFeatures.length > 0) {
      if (input.client.readActivity === undefined) {
        throw new TypeError(
          `The Production_Adapter of the Cloud_Connection ${JSON.stringify(input.connection.id)} ` +
            "has activity features in its Capability_Set and a provider client that reads no activity",
        );
      }
      this.readActivity = () => this.#readActivity(activityFeatures);
    }
  }

  async #readActivity(
    features: readonly ActivityFeatureId[],
  ): Promise<AdapterResult<ActivityRead>> {
    let measured: RawActivity[];
    try {
      measured =
        (await this.#client.readActivity?.({
          compute: this.#compute,
          components: this.#activityComponents,
          features,
        })) ?? [];
    } catch (error) {
      let classified: ClassifiedReadError | undefined;
      try {
        classified = this.#client.classifyReadError(error);
      } catch {
        classified = undefined;
      }
      if (classified === undefined) {
        return {
          outcome: "provider-error",
          problem: "The provider request that reads activity failed",
        };
      }
      return classified.outcome === "refused"
        ? { outcome: "provider-error", problem: classified.problem }
        : classified;
    }
    const items: RawActivity[] = [];
    for (const raw of measured) {
      const key = `${raw.category}\u0000${raw.providerId}`;
      const values = stepActivity(raw, this.#reportedActivity.get(key));
      if (Object.keys(values).length === 0) continue;
      this.#reportedActivity.set(key, values);
      items.push({ ...raw, values });
    }
    return { outcome: "ok", value: { items } };
  }

  /**
   * The first entry of each Operation in the Capability_Set among the enabled Provider_Supports'
   * `operations`, in declaration order.
   */
  #operationEntries(): OperationEntries {
    const offered = new Set(
      capabilitySetOperations(this.#context.registry, this.#context.capabilitySet),
    );
    const entries = new Map<OperationName, ProviderOperationSupport<unknown>>();
    for (const { support } of this.#context.providerSupports) {
      for (const entry of support.operations) {
        if (offered.has(entry.operation) && !entries.has(entry.operation)) {
          entries.set(entry.operation, entry);
        }
      }
    }
    return entries;
  }

  /** The client's classification of an Operation error; Provider_Error where it throws. */
  #classifyOperation(error: unknown): ClassifiedOperationError {
    try {
      return this.#client.classifyOperationError(error);
    } catch {
      return { category: "Provider_Error", message: "The provider request failed" };
    }
  }

  async #submit(
    entries: OperationEntries,
    clientFor: (credentials: OpaqueCredentials) => unknown,
    request: AdapterOperationRequest,
  ): Promise<SubmitResult> {
    const entry = entries.get(request.operation);
    if (entry === undefined) {
      return {
        outcome: "failed",
        category: "Provider_Error",
        message: `The provider does not carry out ${request.operation}`,
      };
    }
    let client: unknown;
    try {
      client = clientFor(request.credentials);
    } catch (error) {
      return { outcome: "failed", ...this.#classifyOperation(error) };
    }
    return new Promise<SubmitResult>((resolve) => {
      let acknowledged = false;
      let settle: (report: CompletionReport) => void = () => {};
      const completion = new Promise<CompletionReport>((resolveCompletion) => {
        settle = resolveCompletion;
      });
      const acknowledge = (requestId: string | undefined): void => {
        if (acknowledged) return;
        acknowledged = true;
        resolve({
          outcome: "accepted",
          ...(requestId !== undefined && requestId !== "" ? { requestId } : {}),
          completion,
        });
      };
      let running: Promise<ProviderOperationResult>;
      try {
        running = entry.run({ client, target: request.target, accepted: acknowledge });
      } catch (error) {
        running = Promise.reject(error);
      }
      running.then(
        (result) => {
          acknowledge(result.requestId);
          settle({ outcome: result.completion === "completed" ? "completed" : "accepted" });
        },
        (error: unknown) => {
          const failure = this.#classifyOperation(error);
          if (acknowledged) {
            settle({ outcome: "failed", ...failure });
          } else {
            acknowledged = true;
            resolve({ outcome: "failed", ...failure });
          }
        },
      );
    });
  }

  async #checkPermissions(
    entries: OperationEntries,
    clientFor: (credentials: OpaqueCredentials) => unknown,
    target: OperationTarget,
    operations: readonly OperationName[],
    credentials: OpaqueCredentials,
  ): Promise<ReadonlyMap<OperationName, OperationPermission>> {
    let client: { value: unknown } | undefined;
    try {
      client = { value: clientFor(credentials) };
    } catch {
      client = undefined;
    }
    const answers = await Promise.all(
      operations.map(async (operation): Promise<[OperationName, OperationPermission]> => {
        const entry = entries.get(operation);
        if (client === undefined || entry?.checkPermission === undefined) {
          return [operation, "Unknown"];
        }
        try {
          return [operation, await entry.checkPermission({ client: client.value, target })];
        } catch {
          return [operation, "Unknown"];
        }
      }),
    );
    return new Map(answers);
  }

  /**
   * The address that the builder of the Provider_Support of the Extension that declares the
   * target's kind returns, or undefined where that Provider_Support has no builder, the kind is
   * of no enabled Extension, or the builder throws or returns no string (hall-polish Req 19.5).
   * Makes no provider request; the caller checks the address against the rules (Req 19.6).
   */
  consoleLink(target: ConsoleLinkTarget): string | undefined {
    const extension = this.#context.registry.kind(target.kind)?.extension;
    if (extension === undefined) return undefined;
    const support = this.#context.providerSupports.find(
      (entry) => entry.extension === extension,
    )?.support;
    if (support?.consoleLink === undefined) return undefined;
    try {
      const address: unknown = support.consoleLink(target);
      return typeof address === "string" ? address : undefined;
    } catch {
      return undefined;
    }
  }

  async authenticate(): Promise<AuthResult> {
    try {
      return await this.#client.authenticate();
    } catch {
      return { outcome: "provider-error", problem: "The provider did not answer the sign-in" };
    }
  }

  async retrieveInventory(): Promise<AdapterResult<RawInventory>> {
    const order = this.#order();
    const supports = this.#context.providerSupports;
    const computeIndex = supports.findIndex((entry) => entry.extension === COMPUTE_EXTENSION_NAME);
    const incompleteReads: IncompleteRead[] = [];
    // One Left_Out_Check per read, given to every reader of both stages (design choice 20).
    const isLeftOut = buildLeftOutCheck(this.#connection.excludedResourceTypes);

    // 1: the Compute_Extension's readers, with an empty ComputeItems.
    const computeStage = await this.#runStage(
      this.#stageReaders((index) => index === computeIndex),
      EMPTY_COMPUTE,
      isLeftOut,
      incompleteReads,
    );
    if (!Array.isArray(computeStage)) {
      return computeStage;
    }
    // 2: the ComputeItems of the reported Hosts and VMs.
    const computeEntities = computeStage.flatMap((stage) =>
      (stage.items.entities ?? []).filter(isComputeEntity),
    );
    const compute: ComputeItems = {
      ...placesOf(computeEntities),
      entities: computeEntities.map(
        (entity): ComputeEntity => ({
          providerId: entity.providerId,
          kind: entity.kind,
          name: entity.name,
          region: entity.region,
          ...(entity.availabilityZone !== undefined
            ? { availabilityZone: entity.availabilityZone }
            : {}),
        }),
      ),
    };
    // 3: every other enabled Extension's readers, with the ComputeItems.
    const otherStage = await this.#runStage(
      this.#stageReaders((index) => index !== computeIndex),
      compute,
      isLeftOut,
      incompleteReads,
    );
    if (!Array.isArray(otherStage)) {
      return otherStage;
    }

    return {
      outcome: "ok",
      value: this.#assemble(order, compute, [...computeStage, ...otherStage], incompleteReads),
    };
  }

  async readOne(key: ItemKey): Promise<AdapterResult<ReadResult>> {
    const order = this.#order();
    const providerId = (
      key.startsWith(this.#keyPrefix) ? key.slice(this.#keyPrefix.length) : key
    ) as ProviderId;
    const source = this.#sources.get(providerId);
    const computeIndex = this.#context.providerSupports.findIndex(
      (entry) => entry.extension === COMPUTE_EXTENSION_NAME,
    );
    if (source === undefined || source.support === computeIndex) {
      return this.#readVm(key, providerId);
    }
    const reader = this.#context.providerSupports[source.support]?.support.readers[source.reader];
    if (reader === undefined) {
      return { outcome: "ok", value: { result: "not-found", key, order } };
    }
    const isLeftOut = buildLeftOutCheck(this.#connection.excludedResourceTypes);
    const outcome = await this.#runReader(reader, this.#compute, isLeftOut);
    if (outcome.outcome === "refused") {
      const problem = outcome.records[0]?.problem ?? "The provider refused the read";
      return { outcome: "provider-error", problem };
    }
    if (outcome.outcome !== "ok") {
      return outcome;
    }
    const item = this.#select(outcome.items, source.category, providerId);
    return {
      outcome: "ok",
      value:
        item === undefined
          ? { result: "not-found", key, order }
          : { result: "found", key, order, item },
    };
  }

  /** The provider order of a read that starts now: the time, in epoch milliseconds. */
  #order(): ProviderOrder {
    return { basis: "timestamp", value: this.#context.runtime.clock.now() };
  }

  /** The readers of the Provider_Supports whose index `include` accepts, in order. */
  #stageReaders(include: (index: number) => boolean): StageReader[] {
    return this.#context.providerSupports.flatMap((entry, support) =>
      include(support)
        ? entry.support.readers.map((read, reader) => ({ support, reader, read }))
        : [],
    );
  }

  /**
   * Runs the readers of one stage at once. Gives their items in reader order, or the first
   * failure in reader order; adds the records of each refused read to `incompleteReads`, one per
   * kind, and the `incompleteReads` that each successful reader reports, one per kind and Region,
   * where an absent Region is a value of its own (generic-resources design.md, design choice 4).
   */
  async #runStage(
    readers: readonly StageReader[],
    compute: ComputeItems,
    isLeftOut: LeftOutCheck,
    incompleteReads: IncompleteRead[],
  ): Promise<StageItems[] | AdapterFailure> {
    const outcomes = await Promise.all(
      readers.map((reader) => this.#runReader(reader.read, compute, isLeftOut)),
    );
    const items: StageItems[] = [];
    for (const [index, outcome] of outcomes.entries()) {
      const reader = readers[index];
      if (reader === undefined) {
        continue;
      }
      if (outcome.outcome === "ok") {
        items.push({ support: reader.support, reader: reader.reader, items: outcome.items });
        for (const record of outcome.items.incompleteReads ?? []) {
          if (
            !incompleteReads.some(
              (existing) => existing.kind === record.kind && existing.region === record.region,
            )
          ) {
            incompleteReads.push(record);
          }
        }
      } else if (outcome.outcome === "refused") {
        for (const record of outcome.records) {
          if (!incompleteReads.some((existing) => existing.kind === record.kind)) {
            incompleteReads.push(record);
          }
        }
      } else {
        return outcome;
      }
    }
    return items;
  }

  /** Runs one reader and classifies what it throws. */
  async #runReader(
    reader: ProviderKindReader<unknown>,
    compute: ComputeItems,
    isLeftOut: LeftOutCheck,
  ): Promise<ReaderOutcome> {
    try {
      const items = await reader.read({ client: this.#client, compute, isLeftOut });
      return { outcome: "ok", items };
    } catch (error) {
      return this.#classify(error, reader.kinds);
    }
  }

  #classify(error: unknown, kinds: readonly KindName[]): Exclude<ReaderOutcome, { outcome: "ok" }> {
    let classified: ClassifiedReadError | undefined;
    try {
      classified = this.#client.classifyReadError(error);
    } catch {
      classified = undefined;
    }
    if (classified === undefined) {
      return {
        outcome: "provider-error",
        problem: `The provider request that reads ${kinds.length > 0 ? kinds.join(", ") : "the inventory"} failed`,
      };
    }
    if (classified.outcome !== "refused") {
      return classified;
    }
    const base = {
      ...(classified.region !== undefined ? { region: classified.region } : {}),
      problem: classified.problem,
    };
    const records: IncompleteRead[] =
      kinds.length > 0 ? kinds.map((kind) => ({ kind, ...base })) : [base];
    return { outcome: "refused", records };
  }

  /** Builds the RawInventory of one full read and keeps what `readOne` needs. */
  #assemble(
    order: ProviderOrder,
    compute: ComputeItems,
    stages: readonly StageItems[],
    incompleteReads: IncompleteRead[],
  ): RawInventory {
    const sources = new Map<ProviderId, ItemSource>();
    const note = (providerId: ProviderId, source: ItemSource): void => {
      if (!sources.has(providerId)) {
        sources.set(providerId, source);
      }
    };
    const entities: RawEntity[] = [];
    const components: RawComponent[] = [];
    const links: RawLink[] = [];
    const candidates: RawFallbackResource[] = [];
    // The first source of each candidate's provider identifier, so that each kept fallback
    // resource finds its reader in constant time (design choice 15).
    const candidateSources = new Map<ProviderId, ItemSource>();
    const relationships = new Map<ProviderId, Relationships>();
    for (const { support, reader, items } of stages) {
      for (const entity of items.entities ?? []) {
        entities.push(entity);
        note(entity.providerId, { category: "entity", support, reader });
      }
      for (const component of items.components ?? []) {
        components.push(component);
        note(component.providerId, { category: "component", support, reader });
      }
      for (const link of items.links ?? []) {
        links.push(link);
        note(link.providerId, { category: "link", support, reader });
      }
      for (const resource of items.fallbackResources ?? []) {
        candidates.push(resource);
        if (!candidateSources.has(resource.providerId)) {
          candidateSources.set(resource.providerId, {
            category: "fallback-resource",
            support,
            reader,
          });
        }
      }
      for (const extra of items.computeRelationships ?? []) {
        const into = relationships.get(extra.providerId) ?? {};
        mergeRelationships(into, extra);
        relationships.set(extra.providerId, into);
      }
    }
    // Fold the relationships of other Extensions into the Hosts and VMs, without a
    // Hosting_Association (Req 2.4).
    const computeIds = new Set(compute.entities.map((entity) => entity.providerId));
    const folded = entities.map((entity) =>
      isComputeEntity(entity) && computeIds.has(entity.providerId)
        ? withRelationships(entity, relationships.get(entity.providerId))
        : entity,
    );
    const reported = new Set<ProviderId>([
      ...folded.map((entity) => entity.providerId),
      ...components.map((component) => component.providerId),
      ...links.map((link) => link.providerId),
    ]);
    const fallbackResources = classifyFallbackResources({
      resources: candidates,
      reportedProviderIds: reported,
      excludedResourceTypes: this.#connection.excludedResourceTypes,
      caseInsensitiveProviderIds: this.#caseInsensitiveProviderIds,
    });
    for (const resource of fallbackResources) {
      const source = candidateSources.get(resource.providerId);
      if (source !== undefined) {
        note(resource.providerId, source);
      }
    }

    this.#sources = sources;
    this.#relationships = relationships;
    this.#compute = compute;
    this.#activityComponents = components.map(({ providerId, kind, entityProviderId }) => ({
      providerId,
      kind,
      entityProviderId,
    }));
    return {
      order,
      ...placesOf([...folded, ...fallbackResources]),
      entities: folded,
      components,
      links,
      fallbackResources,
      incompleteReads,
    };
  }

  /** Reads one VM through the client, with the relationships of the last full read folded in. */
  async #readVm(key: ItemKey, providerId: ProviderId): Promise<AdapterResult<ReadResult>> {
    let result: AdapterResult<ReadResult>;
    try {
      result = await this.#client.readOne(key, providerId);
    } catch (error) {
      const classified = this.#classify(error, [COMPUTE_KINDS.vm]);
      if (classified.outcome === "refused") {
        const problem = classified.records[0]?.problem ?? "The provider refused the read";
        return { outcome: "provider-error", problem };
      }
      return classified;
    }
    if (
      result.outcome !== "ok" ||
      result.value.result !== "found" ||
      result.value.item.category !== "entity"
    ) {
      return result;
    }
    const { category: _category, ...entity } = result.value.item;
    const item: RawItem = {
      ...withRelationships(entity, this.#relationships.get(entity.providerId)),
      category: "entity",
    };
    return { outcome: "ok", value: { ...result.value, item } };
  }

  /** The item with the provider identifier among the items of one category, where reported. */
  #select(
    items: RawExtensionItems,
    category: RawItemCategory,
    providerId: ProviderId,
  ): RawItem | undefined {
    switch (category) {
      case "entity": {
        const entity = items.entities?.find((item) => item.providerId === providerId);
        return entity === undefined ? undefined : { ...entity, category };
      }
      case "component": {
        const component = items.components?.find((item) => item.providerId === providerId);
        return component === undefined ? undefined : { ...component, category };
      }
      case "link": {
        const link = items.links?.find((item) => item.providerId === providerId);
        return link === undefined ? undefined : { ...link, category };
      }
      case "fallback-resource": {
        const resource = items.fallbackResources?.find((item) => item.providerId === providerId);
        if (resource === undefined) {
          return undefined;
        }
        const [kept] = classifyFallbackResources({
          resources: [resource],
          reportedProviderIds: [],
          excludedResourceTypes: this.#connection.excludedResourceTypes,
        });
        return kept === undefined ? undefined : { ...kept, category };
      }
    }
  }
}
