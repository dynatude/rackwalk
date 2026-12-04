// The adapter factory (design.md, "Cloud_Adapter", "ConfigLoader and Storage", and Error
// Handling, "Startup faults"; Req 6.2, 9.28). It creates the Cloud_Adapter of each Cloud_Connection
// by its adapter type and puts it behind a read gate of its own (`read-gate.ts`).
//
// Adapter types. The factory holds one constructor per registered adapter type. This spec
// registers `simulated` only (`DEFAULT_ADAPTER_CONSTRUCTORS`). Administration registers the
// Production_Adapters for `aws` and `azure` through `productionAdapterConstructor` of
// `provider-support.ts`, which gives each the Capability_Set that its Provider_Supports cover
// (Req 9.28), and passes the extended constructor list here. A Cloud_Connection whose adapter type
// has no constructor gives an `unregistered-adapter-type` startup fault that names the
// Cloud_Connection and the type; the Backend_Configuration schema already rejects a type outside
// `simulated`, `aws`, and `azure`, so the fault concerns a type that the configuration may name and
// this build does not provide.
//
// Startup. `createCloudAdapters` checks every Cloud_Connection before it creates any adapter, so
// the faults of every Cloud_Connection are reported at once and nothing is started where one is
// found. The faults are startup faults (`StartupFault` of `config/validate-config.ts`), which the
// entry point writes with `startupFaultReport` before it exits. `createCloudAdapter` serves the
// Inventory_Service's registration path for one Cloud_Connection, which administration's saving
// reuses.
//
// Time. The factory takes the clock, the read gate's timers, and the Simulated_Adapter's ticker
// injected (`AdapterRuntime`); `systemAdapterRuntime()` of `runtime.ts` gives the production ones.
//
// Credentials. The Inventory_Service resolves the Secret_References of each Cloud_Connection and
// holds the values in memory (Req 1.17, 1.23, 1.24). It hands each adapter a `CredentialSource` of
// its own Cloud_Connection through `credentialsOf`, which the adapter reads at each request, so
// values that the Inventory_Service reads again reach the adapter without a new adapter. The
// Simulated_Adapter needs none and ignores it.
//
// Cloud_Sign_In flows (access-and-audit design.md, design choice 10; access-and-audit Req 3.1,
// 3.3). Beside its Cloud_Adapter, each Cloud_Connection gets at most one `CloudSignInFlow`: the
// flow registered for its adapter type in `cloudSignInFlows`, or none. This spec registers the
// simulated flow for `simulated` (`DEFAULT_CLOUD_SIGN_IN_FLOWS`); administration adds the flows of
// `aws` and `azure` with their Production_Adapters. The flow is the only way to obtain the
// credentials of a Cloud_Identity, and the adapter's `cloudSignIn` descriptor names it for
// Rackwalk_Clients, so the two always agree: the adapter that the factory returns reports the
// flow's `descriptor`, or `null` where the Cloud_Connection has no flow, whatever the constructed
// adapter reports itself. A Rackwalk_Client therefore never offers a Cloud_Sign_In that the
// Rackwalk_Backend cannot run.

import type { TokenCredential } from "@azure/identity";
import type {
  CloudAdapter,
  CloudAdapterType,
  CloudConnection,
  CloudSignInDescriptor,
  ConnectionId,
} from "@rackwalk/contract";
import type { CloudSignInFlow } from "../auth/cloud-identity/flow.js";
import { SIMULATED_CLOUD_SIGN_IN_FLOW } from "../auth/cloud-identity/simulated-flow.js";
import type { SecretValue } from "../config/secrets.js";
import type { ExtensionRegistry } from "../extensions/registry.js";
import { gateReads, type ReadGate } from "./read-gate.js";
import type { AdapterRuntime } from "./runtime.js";
import { SimulatedAdapter } from "./simulated/simulated-adapter.js";

/**
 * The resolved credentials of one Cloud_Connection, by setting name, as the Inventory_Service last
 * read them. `current()` gives undefined while no read of every Secret_Reference has succeeded.
 * A Production_Adapter reads it at each request and calls `reveal()` only where it hands a value
 * to the provider client; it never logs a value.
 */
export interface CredentialSource {
  current(): Readonly<Record<string, SecretValue>> | undefined;
}

/**
 * A source that announces each change of the Reading_Cloud_Identity of a Quick_Connect
 * Cloud_Connection (keyless-connections design choice 7), so that a provider client drops its
 * cached credentials and SDK clients before the next request.
 */
export interface ReaderChanges {
  /** Calls `listener` at each change of reader; the answer ends the subscription. */
  subscribe(listener: () => void): () => void;
}

/** The AWS read source of a Quick_Connect Cloud_Connection: the reader's role credentials. */
export type ReaderCredentialSource = CredentialSource & ReaderChanges;

/** The Azure read credential of a Quick_Connect Cloud_Connection: the reader's ARM token. */
export type ReaderTokenCredential = TokenCredential & ReaderChanges;

/**
 * The read sources of Quick_Connect Cloud_Connections, which the readers shell
 * (`inventory/quick-connect-readers.ts`) gives: each asks the vault for the Reading_Cloud_Identity's
 * current credentials at each call and copies none.
 */
export interface ReaderSources {
  aws(connectionId: ConnectionId): ReaderCredentialSource;
  azure(connectionId: ConnectionId): ReaderTokenCredential;
}

/** What every adapter constructor receives beside its Cloud_Connection. */
export interface AdapterContext {
  /** The Extension_Registry, which holds the enabled Extensions only. */
  readonly registry: ExtensionRegistry;
  readonly runtime: AdapterRuntime;
  /** Chooses a Simulated_Adapter seed where the settings configure none; random by default. */
  readonly chooseSeed?: () => number;
  /** Receives the error of a Change_Event sink that throws; thrown again later by default. */
  readonly onSinkError?: (error: unknown) => void;
  /** The credentials of the adapter's own Cloud_Connection, where the caller holds them. */
  readonly credentials?: CredentialSource;
  /**
   * The deployment's ExternalId (the ExternalIdStore's `get`), which the AWS Production_Adapter
   * sends with the `AssumeRole` of a saved Cloud_Connection (keyless-connections criterion 2.15).
   * It is called only for a saved Cloud_Connection with a `roleArn`; none by default.
   */
  readonly deploymentExternalId?: () => string;
  /**
   * The read sources of Quick_Connect Cloud_Connections (keyless-connections design choice 7),
   * which the AWS and Azure registrations use in place of `credentials` for a Quick_Connect
   * Cloud_Connection; none by default.
   */
  readonly readerSources?: ReaderSources;
}

/** Creates the Cloud_Adapter of one Cloud_Connection of the constructor's adapter type. */
export type AdapterConstructor = (
  connection: CloudConnection,
  context: AdapterContext,
) => CloudAdapter;

/** The constructor of each registered adapter type. */
export type AdapterConstructors = Readonly<Partial<Record<CloudAdapterType, AdapterConstructor>>>;

/**
 * The Simulated_Adapter's constructor, with the runtime's clock, ticker, and timers; the timers
 * run the Operation_Delay (vm-operations design, "adapters/simulated/").
 */
export const simulatedAdapterConstructor: AdapterConstructor = (connection, context) =>
  new SimulatedAdapter({
    connection,
    registry: context.registry,
    clock: context.runtime.clock,
    ticker: context.runtime.ticker,
    timers: context.runtime.timers,
    ...(context.chooseSeed !== undefined ? { chooseSeed: context.chooseSeed } : {}),
    ...(context.onSinkError !== undefined ? { onSinkError: context.onSinkError } : {}),
  });

/** The adapter types that this spec registers: the Simulated_Adapter only. */
export const DEFAULT_ADAPTER_CONSTRUCTORS: AdapterConstructors = Object.freeze({
  simulated: simulatedAdapterConstructor,
});

/** The Cloud_Sign_In flow of each adapter type that offers one. */
export type CloudSignInFlows = Readonly<Partial<Record<CloudAdapterType, CloudSignInFlow>>>;

/** The Cloud_Sign_In flows that this spec registers: the simulated one only. */
export const DEFAULT_CLOUD_SIGN_IN_FLOWS: CloudSignInFlows = Object.freeze({
  simulated: SIMULATED_CLOUD_SIGN_IN_FLOW,
});

/** The flow registered for the adapter type, or none. */
function flowOf(flows: CloudSignInFlows, adapterType: string): CloudSignInFlow | null {
  return Object.hasOwn(flows, adapterType)
    ? (flows[adapterType as CloudAdapterType] ?? null)
    : null;
}

/**
 * The adapter with `cloudSignIn` reporting `descriptor`. Where the adapter already reports it,
 * the adapter itself; otherwise a proxy that changes that one member and passes every other
 * member, including `in` checks, through unchanged.
 */
function withCloudSignIn<A extends CloudAdapter>(
  adapter: A,
  descriptor: CloudSignInDescriptor | null,
): A {
  if (adapter.cloudSignIn === descriptor) {
    return adapter;
  }
  return new Proxy(adapter, {
    get(target, property) {
      return property === "cloudSignIn" ? descriptor : Reflect.get(target, property, target);
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Faults
// ---------------------------------------------------------------------------------------------

/** A Cloud_Connection whose adapter type this build does not provide. Holds no credential. */
export interface AdapterFactoryFault {
  readonly type: "unregistered-adapter-type";
  /** The Cloud_Connection concerned, by identifier and name. */
  readonly connection: { readonly id: ConnectionId; readonly name: string };
  readonly adapterType: string;
  /** The adapter types that the build provides, in registration order. */
  readonly registeredTypes: readonly string[];
  readonly message: string;
}

/** The registered adapter types, in registration order. */
function registeredTypesOf(constructors: AdapterConstructors): string[] {
  return Object.keys(constructors).filter(
    (type) => constructors[type as CloudAdapterType] !== undefined,
  );
}

function constructorOf(
  constructors: AdapterConstructors,
  adapterType: string,
): AdapterConstructor | undefined {
  return Object.hasOwn(constructors, adapterType)
    ? constructors[adapterType as CloudAdapterType]
    : undefined;
}

function unregisteredTypeFault(
  connection: Pick<CloudConnection, "id" | "name" | "adapterType">,
  constructors: AdapterConstructors,
): AdapterFactoryFault {
  const registeredTypes = registeredTypesOf(constructors);
  const provided =
    registeredTypes.length === 0
      ? "it provides no adapter type"
      : `the adapter ${registeredTypes.length === 1 ? "type it provides is" : "types it provides are"} ${registeredTypes.join(", ")}`;
  return {
    type: "unregistered-adapter-type",
    connection: { id: connection.id, name: connection.name },
    adapterType: connection.adapterType,
    registeredTypes,
    message:
      `The Cloud_Connection ${JSON.stringify(connection.name)} (identifier ` +
      `${JSON.stringify(connection.id)}) has the adapter type ${JSON.stringify(connection.adapterType)}, ` +
      `which this build of the Rackwalk_Backend does not provide; ${provided}`,
  };
}

/**
 * The faults of the Cloud_Connections whose adapter type has no constructor, in the order of the
 * Cloud_Connections.
 */
export function adapterTypeFaults(
  connections: readonly Pick<CloudConnection, "id" | "name" | "adapterType">[],
  constructors: AdapterConstructors = DEFAULT_ADAPTER_CONSTRUCTORS,
): AdapterFactoryFault[] {
  return connections
    .filter((connection) => constructorOf(constructors, connection.adapterType) === undefined)
    .map((connection) => unregisteredTypeFault(connection, constructors));
}

// ---------------------------------------------------------------------------------------------
// Creation
// ---------------------------------------------------------------------------------------------

/** The Cloud_Adapter of one Cloud_Connection, behind its read gate. */
export interface CreatedAdapter {
  readonly connectionId: ConnectionId;
  /** The adapter, whose read requests the gate holds while a rate-limit pause lasts (Req 6.2). */
  readonly adapter: CloudAdapter;
  readonly readGate: ReadGate;
  /**
   * The Cloud_Sign_In flow of the Cloud_Connection, or `null` where its adapter type has none.
   * `adapter.cloudSignIn` is this flow's `descriptor`, or `null` with it.
   */
  readonly cloudSignInFlow: CloudSignInFlow | null;
}

export interface AdapterFactoryOptions extends Omit<AdapterContext, "credentials"> {
  /** The registered adapter types; `DEFAULT_ADAPTER_CONSTRUCTORS` by default. */
  readonly constructors?: AdapterConstructors;
  /** The Cloud_Sign_In flow of each adapter type; `DEFAULT_CLOUD_SIGN_IN_FLOWS` by default. */
  readonly cloudSignInFlows?: CloudSignInFlows;
  /**
   * The credential source of each Cloud_Connection, which its adapter receives as
   * `context.credentials`; none by default.
   */
  readonly credentialsOf?: (connection: CloudConnection) => CredentialSource | undefined;
}

/** The adapter of one Cloud_Connection, or the fault of its unregistered adapter type. */
export type AdapterCreation =
  | { readonly ok: true; readonly created: CreatedAdapter }
  | { readonly ok: false; readonly fault: AdapterFactoryFault };

function create(
  connection: CloudConnection,
  construct: AdapterConstructor,
  options: AdapterFactoryOptions,
): CreatedAdapter {
  const {
    constructors: _constructors,
    cloudSignInFlows = DEFAULT_CLOUD_SIGN_IN_FLOWS,
    credentialsOf,
    ...shared
  } = options;
  const credentials = credentialsOf?.(connection);
  const context: AdapterContext = credentials === undefined ? shared : { ...shared, credentials };
  const { adapter, gate } = gateReads(construct(connection, context), {
    clock: options.runtime.clock,
    timers: options.runtime.timers,
  });
  const cloudSignInFlow = flowOf(cloudSignInFlows, connection.adapterType);
  return {
    connectionId: connection.id,
    adapter: withCloudSignIn(adapter, cloudSignInFlow?.descriptor ?? null),
    readGate: gate,
    cloudSignInFlow,
  };
}

/**
 * Creates the Cloud_Adapter of one Cloud_Connection by its adapter type, behind a read gate of its
 * own. A constructor that throws, which is a fault of the build and not of the configuration,
 * throws through.
 */
export function createCloudAdapter(
  connection: CloudConnection,
  options: AdapterFactoryOptions,
): AdapterCreation {
  const constructors = options.constructors ?? DEFAULT_ADAPTER_CONSTRUCTORS;
  const construct = constructorOf(constructors, connection.adapterType);
  if (construct === undefined) {
    return { ok: false, fault: unregisteredTypeFault(connection, constructors) };
  }
  return { ok: true, created: create(connection, construct, options) };
}

/** The adapters of every Cloud_Connection, or the startup faults of every unregistered type. */
export type AdapterFactoryResult =
  | { readonly ok: true; readonly adapters: readonly CreatedAdapter[] }
  | { readonly ok: false; readonly faults: readonly AdapterFactoryFault[] };

/**
 * Creates the Cloud_Adapters of the Cloud_Connections at startup, in their order. Where any
 * Cloud_Connection has an unregistered adapter type, it creates none and returns the fault of each
 * such Cloud_Connection, which abort startup.
 */
export function createCloudAdapters(
  connections: readonly CloudConnection[],
  options: AdapterFactoryOptions,
): AdapterFactoryResult {
  const constructors = options.constructors ?? DEFAULT_ADAPTER_CONSTRUCTORS;
  const faults = adapterTypeFaults(connections, constructors);
  if (faults.length > 0) {
    return { ok: false, faults };
  }
  return {
    ok: true,
    adapters: connections.map((connection) =>
      create(
        connection,
        constructorOf(constructors, connection.adapterType) as AdapterConstructor,
        options,
      ),
    ),
  };
}
