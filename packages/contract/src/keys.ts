// Branded keys and identifiers of the shared contract (design.md, Data Models, "Keys and identity").
// The types are opaque strings: a value of one brand is not assignable to another brand or from a
// bare string, so a key is only ever produced by the code that derives it. Key derivation lives in
// the backend (`packages/backend/src/core/keys.ts`), not here.

declare const brand: unique symbol;

/** An opaque subtype of `T` tagged with the name `B`. */
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** The identifier of a Cloud_Connection, from the Backend_Configuration or administration (Req 1.29). */
export type ConnectionId = Brand<string, "ConnectionId">;

/**
 * The identifier that a Cloud_Adapter reports or a Topology_Definition gives for a Host, VM,
 * Extension entity, Component, or Link. Unique within its Cloud_Connection across all of those.
 * A plain string, as the design gives it: it is provider data, not a Rackwalk key.
 */
export type ProviderId = string;

/**
 * The key of a Host, VM, or Extension entity: `${connectionId}:${providerId}`, with `%` and `:`
 * inside the Cloud_Connection identifier percent-encoded as `%25` and `%3A`, so the first
 * unencoded `:` separates the two parts (Req 2.7).
 */
export type EntityKey = Brand<string, "EntityKey">;

/** The key of a Component, formed as an EntityKey is. */
export type ComponentKey = Brand<string, "ComponentKey">;

/** The key of a Link, formed as an EntityKey is. */
export type LinkKey = Brand<string, "LinkKey">;

/** The key of any Inventory item that has a Health_State of its own. */
export type ItemKey = EntityKey | ComponentKey | LinkKey;

/** The identifier of a Data_Hall: `${connectionId}:${regionName}`, encoded as an EntityKey is. */
export type DataHallId = Brand<string, "DataHallId">;

/** The identifier of a Row, stable in stored Layouts. */
export type RowId = Brand<string, "RowId">;

/** The identifier of a Rack, stable in stored Layouts. */
export type RackId = Brand<string, "RackId">;

/** The name of a kind (entity kind, Equipment_Kind, Rack_Kind, ...), unique across all kinds (Req 9.3). */
export type KindName = Brand<string, "KindName">;

/** The identifier of a configured or default Health_Rule, which a HealthReason records. */
export type HealthRuleId = Brand<string, "HealthRuleId">;

/**
 * The identifier of a Capability_Set feature: `change-events`, or a feature that an
 * Extension_Declaration declares, such as `hosts` or `network-interfaces` (Req 9.9).
 */
export type FeatureId = Brand<string, "FeatureId">;

/**
 * The name of an Operation that an Extension_Declaration declares, such as Power_On of the
 * Compute_Extension or Connect_Interface of the Network_Extension.
 */
export type OperationName = Brand<string, "OperationName">;
