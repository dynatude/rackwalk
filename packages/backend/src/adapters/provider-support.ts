// Provider_Support coverage and the registration path of the Production_Adapters (design.md,
// "Cloud_Adapter" and "Extension_Declaration"; Req 9.28; shared glossary, "Provider_Support" and
// "Capability_Set"). The coverage rule is pure; `productionAdapterConstructor` turns the
// registration of one Production_Adapter into the constructor that the adapter factory holds.
//
// The Capability_Set of an adapter type other than `simulated` holds:
// - `change-events` where the Production_Adapter's registration states that it emits
//   Change_Events, because no Extension declares that feature;
// - each feature of an enabled Extension that the Extension's Provider_Support for the adapter
//   type covers: its readers report every kind, and its Operations include every Operation, that
//   the Extension's declaration assigns to the feature, the pair Association_Kinds that name the
//   feature and the Operations that name it included (Req 9.28). An Extension without a
//   Provider_Support for the adapter type covers none of its features;
// - minus each item that the Backend_Configuration removes for the Cloud_Connection, as for the
//   Simulated_Adapter (Req 1.12);
// - minus the activity features `vm-activity` and `interface-activity` while the Cloud_Connection's
//   Activity_Interval is 0, its default, because the adapter then reads no Activity_Values
//   (hall-polish Req 26.5).
// Rules where the requirements leave a choice open:
// - Where several enabled Extensions declare one feature, it enters only where the Provider_Support
//   of each of them covers that Extension's part of the feature.
// - A feature to which a declaration assigns no kind and no Operation is covered only where the
//   Extension's Provider_Support for the adapter type lists the feature's id in
//   `ProviderSupport.features`, the way a Provider_Support claims such a feature (administration
//   design choice 13). `host-maintenance`, `enter-maintenance`, and `exit-maintenance` are such
//   features, and so are the Operation features of the Compute_Extension until vm-operations
//   declares its Operations; a Provider_Support that lists none of them leaves them out. A feature
//   with kinds or Operations is covered by its readers and Operations alone, and listing it in
//   `features` changes nothing.
// - The result lists each item once: Change_Events first, then the features in the order of the
//   registry's declarations and of each declaration's features.
//
// A Production_Adapter receives the Capability_Set in its context and exposes exactly it, with
// `subscribeChangeEvents` present exactly where it holds Change_Events; the constructor checks both
// and throws where an adapter does otherwise, which is a fault of the build. Its reads use the
// Cloud_Connection's credentials, and the Operations and permission checks of each
// Provider_Support use the User's Cloud_Identity (administration Req 2.7, 2.8).
import {
  ACTIVITY_FEATURE_IDS,
  type CapabilitySet,
  CHANGE_EVENTS_FEATURE,
  type CloudAdapter,
  type CloudConnection,
  type FeatureId,
  type ProductionAdapterType,
  type ProviderSupport,
} from "@rackwalk/contract";
import {
  declarationFeatures,
  type ExtensionRegistry,
  type ResolvedDeclaration,
  type ResolvedFeature,
} from "../extensions/registry.js";
import type { AdapterConstructor, AdapterContext } from "./factory.js";

/** The Provider_Support of one enabled Extension for one adapter type. */
export interface ExtensionProviderSupport {
  /** The Extension's name. */
  readonly extension: string;
  readonly support: ProviderSupport;
}

/**
 * Whether `support` covers the part of a feature that one declaration gives: the kinds and the
 * Operations that the declaration assigns to the feature (Req 9.28). A part with no kind and no
 * Operation is covered only where `support` lists the feature's id in `features`
 * (administration design choice 13). The kinds of a reader that lists `features` count toward
 * those features only; the kinds of a reader without `features` count toward every feature
 * (network-topology design choice 17).
 */
export function coversFeature(
  support: ProviderSupport,
  part: Pick<ResolvedFeature, "id" | "kinds" | "operations">,
): boolean {
  if (part.kinds.length === 0 && part.operations.length === 0) {
    return support.features?.includes(part.id) ?? false;
  }
  // A reader that lists `features` serves those features only (network-topology design choice 17).
  const readKinds = new Set(
    support.readers.flatMap((reader) =>
      reader.features === undefined || reader.features.includes(part.id) ? reader.kinds : [],
    ),
  );
  const operations = new Set(support.operations.map((operation) => operation.operation));
  return (
    part.kinds.every((kind) => readKinds.has(kind)) &&
    part.operations.every((operation) => operations.has(operation))
  );
}

/** The Extension's Provider_Support for the adapter type, where its module has one. */
function supportOf(
  declaration: ResolvedDeclaration,
  adapterType: ProductionAdapterType,
): ProviderSupport | undefined {
  const supports = declaration.module.providerSupports;
  return Object.hasOwn(supports, adapterType) ? supports[adapterType] : undefined;
}

/** The Provider_Supports of the enabled Extensions for the adapter type, in declaration order. */
export function providerSupportsFor(
  registry: Pick<ExtensionRegistry, "declarations">,
  adapterType: ProductionAdapterType,
): ExtensionProviderSupport[] {
  return registry.declarations.flatMap((declaration) => {
    const support = supportOf(declaration, adapterType);
    return support === undefined ? [] : [{ extension: declaration.name, support }];
  });
}

/** The parts of a Cloud_Connection and of a registration that decide the Capability_Set. */
export interface ProviderCapabilityOptions {
  /** Whether the Production_Adapter emits Change_Events. */
  readonly changeEvents: boolean;
  /** The Capability_Set items that the Backend_Configuration removes (Req 1.12). */
  readonly capabilityRemovals: readonly FeatureId[];
  /**
   * The Cloud_Connection's Activity_Interval in milliseconds. The activity features enter only
   * while it is above 0; absent is the Production_Adapters' default of 0 (hall-polish Req 26.5).
   */
  readonly activityInterval?: number;
}

/**
 * The Capability_Set of a Cloud_Adapter of `adapterType`, by the rules of the file comment
 * (Req 9.28).
 */
export function providerCapabilitySet(
  registry: Pick<ExtensionRegistry, "declarations">,
  adapterType: ProductionAdapterType,
  options: ProviderCapabilityOptions,
): CapabilitySet {
  // Whether every Extension that declares the feature covers its part, by feature, in order.
  const covered = new Map<FeatureId, boolean>();
  for (const declaration of registry.declarations) {
    const support = supportOf(declaration, adapterType);
    for (const part of declarationFeatures(declaration.declaration)) {
      const ownCover = support !== undefined && coversFeature(support, part);
      covered.set(part.id, (covered.get(part.id) ?? true) && ownCover);
    }
  }
  const removed = new Set<FeatureId>(options.capabilityRemovals);
  if (!((options.activityInterval ?? 0) > 0)) {
    for (const id of ACTIVITY_FEATURE_IDS) removed.add(id);
  }
  const items: FeatureId[] = options.changeEvents ? [CHANGE_EVENTS_FEATURE] : [];
  for (const [id, isCovered] of covered) {
    if (isCovered && !items.includes(id)) {
      items.push(id);
    }
  }
  return Object.freeze(items.filter((item) => !removed.has(item)));
}

// ---------------------------------------------------------------------------------------------
// The registration path of the Production_Adapters
// ---------------------------------------------------------------------------------------------

/** What a Production_Adapter receives when the factory creates it. */
export interface ProductionAdapterContext extends AdapterContext {
  /** The Capability_Set that the adapter exposes, exactly (Req 9.28). */
  readonly capabilitySet: CapabilitySet;
  /** The Provider_Supports of the enabled Extensions for the adapter type, in declaration order. */
  readonly providerSupports: readonly ExtensionProviderSupport[];
}

/** How administration registers one Production_Adapter. */
export interface ProductionAdapterRegistration {
  readonly adapterType: ProductionAdapterType;
  /** Whether the adapter emits Change_Events (Req 1.13, 5.2). */
  readonly changeEvents: boolean;
  create(connection: CloudConnection, context: ProductionAdapterContext): CloudAdapter;
}

function sameItems(a: CapabilitySet, b: CapabilitySet): boolean {
  const set = new Set(a);
  return set.size === new Set(b).size && b.every((item) => set.has(item));
}

/**
 * The adapter factory's constructor for one Production_Adapter: it gives the adapter the
 * Capability_Set that the Provider_Supports cover, and checks that the adapter exposes exactly it.
 */
export function productionAdapterConstructor(
  registration: ProductionAdapterRegistration,
): AdapterConstructor {
  return (connection, context) => {
    if (connection.adapterType !== registration.adapterType) {
      throw new TypeError(
        `The ${registration.adapterType} Production_Adapter cannot serve the Cloud_Connection ` +
          `${JSON.stringify(connection.id)} of the adapter type ${connection.adapterType}`,
      );
    }
    const capabilitySet = providerCapabilitySet(context.registry, registration.adapterType, {
      changeEvents: registration.changeEvents,
      capabilityRemovals: connection.capabilityRemovals,
      ...(connection.activityInterval !== undefined
        ? { activityInterval: connection.activityInterval }
        : {}),
    });
    const adapter = registration.create(connection, {
      ...context,
      capabilitySet,
      providerSupports: providerSupportsFor(context.registry, registration.adapterType),
    });
    if (!sameItems(adapter.capabilitySet, capabilitySet)) {
      throw new TypeError(
        `The ${registration.adapterType} Production_Adapter of the Cloud_Connection ` +
          `${JSON.stringify(connection.id)} does not expose the Capability_Set that its ` +
          "Provider_Supports cover",
      );
    }
    const changeEvents = capabilitySet.includes(CHANGE_EVENTS_FEATURE);
    if (changeEvents !== (adapter.subscribeChangeEvents !== undefined)) {
      throw new TypeError(
        `The ${registration.adapterType} Production_Adapter of the Cloud_Connection ` +
          `${JSON.stringify(connection.id)} must offer subscribeChangeEvents exactly where its ` +
          "Capability_Set includes Change_Events",
      );
    }
    return adapter;
  };
}
