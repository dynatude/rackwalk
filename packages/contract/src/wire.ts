// The hall data that the Rackwalk_Backend serves to Rackwalk_Clients (design.md, Data Models,
// "Wire contract"; Requirement 8): the Data_Hall list, the Layout and state of one Data_Hall, the
// State_Sync updates, the search records, the message through which a client reports its open
// Data_Halls, and the HTTP routes and WebSocket path that carry them.
//
// Relationships travel in two ways (Req 8.21, 9.21). A membership in a group entity travels per
// member, in the member's `groupEntities`. A relationship of a pair Association_Kind, the
// Hosting_Association among them (design choice 14), travels once, as an `AssociationRel` in the
// `associations` of a Layout and state or a `hall` part, so the entity and Component records of
// the wire leave out `pairAssociations`. Every type here except the Zod schema is JSON data;
// compile-time checks at the end of this file keep it so.
import { z } from "zod";
import {
  CLOUD_IDENTITIES_MESSAGE_TYPE,
  CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE,
  CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE,
  type CloudIdentitiesMessage,
  type CloudSignInProgressMessage,
  type CloudSignInResultMessage,
} from "./access.js";
import type { CapabilitySet } from "./capability.js";
import type { CloudConnectionStatus } from "./connection.js";
import type { ExtensionDeclarationPublic, PanelFace, ProductionAdapterType } from "./extension.js";
import type { HealthReason, HealthState } from "./health.js";
import {
  COMPUTE_KINDS,
  type Component,
  type Entity,
  type FieldValues,
  type Link,
} from "./inventory.js";
import type { ExpectTrue, IsJson } from "./json.js";
import type {
  ComponentKey,
  ConnectionId,
  DataHallId,
  EntityKey,
  ItemKey,
  KindName,
  LinkKey,
  ProviderId,
  RackId,
  RowId,
} from "./keys.js";
import type { DataHall, EquipmentPlacement, Rack, Row } from "./layout.js";
import {
  type ActiveOperation,
  OPERATION_UPDATE_MESSAGE_TYPE,
  type OperationId,
  type OperationUpdateMessage,
} from "./operations.js";

// ---------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------

/**
 * The HTTP routes of the hall data, in the route syntax of Fastify. The backend registers them and
 * every Rackwalk_Client requests them, so both use these constants.
 */
export const HALL_DATA_ROUTES = {
  /** GET: the Data_Hall list with the public Extension_Declaration parts (`DataHallListResponse`). */
  dataHallList: "/api/data-halls",
  /** GET: the Layout and state of one Data_Hall (`LayoutAndState`); 404 for an unknown identifier. */
  layoutAndState: "/api/data-halls/:dataHallId",
  /**
   * GET: one page of the search records that match the term in `SEARCH_QUERY_PARAMETER`, ordered
   * with the current Data_Hall in `SEARCH_HALL_PARAMETER` and continued after the cursor in
   * `SEARCH_CURSOR_PARAMETER` (`SearchResponse`).
   */
  search: "/api/search",
  /**
   * GET: the Console_Link of the entity or Component whose key is in
   * `CONSOLE_LINK_KEY_PARAMETER` (`ConsoleLinkResponse`; hall-polish Req 19.5).
   */
  consoleLink: "/api/console-link",
} as const;

/** The query-string parameter of the Console_Link route that holds the entity or Component key. */
export const CONSOLE_LINK_KEY_PARAMETER = "key";

/** The query-string parameter of the search route that holds the search term. */
export const SEARCH_QUERY_PARAMETER = "q";

/**
 * The optional query-string parameter of the search route that holds the identifier of the
 * current Data_Hall, whose matches come before those of other Data_Halls (hall-view Req 2.10).
 */
export const SEARCH_HALL_PARAMETER = "dataHall";

/**
 * The optional query-string parameter of the search route that holds the continuation cursor, as
 * `encodeSearchCursor` writes it: the `nextCursor` of the previous page (hall-view Req 2.11).
 */
export const SEARCH_CURSOR_PARAMETER = "cursor";

/** The most search records that one page of the search route holds (hall-view Req 2.6, 2.11). */
export const SEARCH_PAGE_SIZE = 100;

/**
 * The path of the State_Sync WebSocket. The client sends `OpenDataHallsMessage`s on it and receives
 * an `OpenDataHallsAck` for each of them and `StateSyncUpdate`s, each as one JSON text message
 * (`StateSyncServerMessage`).
 */
export const STATE_SYNC_PATH = "/api/state-sync";

/**
 * The path of the Layout and state of one Data_Hall. The identifier is percent-encoded, because a
 * DataHallId holds `:` and may hold `%25` and `%3A` (Req 2.7), which a server would otherwise
 * decode into a different identifier.
 */
export function layoutAndStatePath(dataHallId: DataHallId): string {
  return `${HALL_DATA_ROUTES.dataHallList}/${encodeURIComponent(dataHallId)}`;
}

// ---------------------------------------------------------------------------------------------
// Health_States
// ---------------------------------------------------------------------------------------------

/**
 * One Health_State with its recorded reason. A Degraded, Critical, or Unknown Health_State always
 * carries its reason (Req 4.11, 8.5); a Healthy one carries none.
 */
export type HealthEntry =
  | { state: "Healthy"; reason?: never }
  | { state: Exclude<HealthState, "Healthy">; reason: HealthReason };

/**
 * The Health_States of one Data_Hall and of everything in it (Req 8.5). An Equipment item has a
 * Health_State of its own, apart from its entity's (Req 4.4), so the two are kept in separate maps,
 * although both use the entity's key.
 */
export interface HallHealth {
  /** The Data_Hall itself. */
  dataHall: HealthEntry;
  /** Every Row of the Data_Hall. */
  rows: Record<RowId, HealthEntry>;
  /** Every Rack of the Data_Hall. */
  racks: Record<RackId, HealthEntry>;
  /** Every Equipment item of the Data_Hall, by the key of the entity that it represents. */
  equipment: Record<EntityKey, HealthEntry>;
  /** Every entity, Component, and Link of the Data_Hall. */
  items: Record<ItemKey, HealthEntry>;
}

// ---------------------------------------------------------------------------------------------
// Records of the wire
// ---------------------------------------------------------------------------------------------

/**
 * A Host, VM, or Extension entity as the wire carries it: the Inventory record without
 * `pairAssociations`, whose relationships travel in `associations`. `isVm` and `isHost` apply to
 * it. `hostKeyOf` does not, because it reads `pairAssociations`: use `hostKeyIn`.
 */
export type WireEntity = Omit<Entity, "pairAssociations">;

/** A Component as the wire carries it, without `pairAssociations` (see `WireEntity`). */
export type WireComponent = Omit<Component, "pairAssociations">;

/** A Row as a `hall` part carries it: without its Racks, each of which names its Row. */
export type WireRow = Omit<Row, "racks">;

/** A Rack as a `hall` part carries it: without its placements, and with the Row that holds it. */
export interface WireRack extends Omit<Rack, "placements"> {
  row: RowId;
}

/** The placement of one Equipment item as a `hall` part carries it, with the Rack that holds it. */
export interface WirePlacement extends EquipmentPlacement {
  rack: RackId;
}

/**
 * One relationship of a pair Association_Kind and both of its ends (Req 8.21, 9.32), such as one
 * Hosting_Association. The holder's key comes first. An Equipment item is given by the key of the
 * entity that it represents, so the Hosting_Association of a VM is `[vmKey, hostKey]`.
 */
export interface AssociationRel {
  associationKind: KindName;
  keys: [ItemKey, ItemKey];
}

/**
 * The key of the Host in a VM's Hosting_Association, read from the `associations` of the wire, or
 * undefined where the list holds no Hosting_Association with the VM at the holder end: no Host is
 * reported for the VM (Req 8.3). The State_Sync sends at most one such entry per VM (design choice
 * 14); were there more, the first would count. The function scans the list once per call, so a
 * client that looks up many VMs indexes the list once instead.
 */
export function hostKeyIn(
  associations: readonly AssociationRel[],
  vmKey: EntityKey,
): EntityKey | undefined {
  const entry = associations.find(
    (rel) => rel.associationKind === COMPUTE_KINDS.hostingAssociation && rel.keys[0] === vmKey,
  );
  return entry?.keys[1] as EntityKey | undefined;
}

// ---------------------------------------------------------------------------------------------
// The Data_Hall list and the Layout and state of one Data_Hall
// ---------------------------------------------------------------------------------------------

/** One entry of the Data_Hall list (Req 8.1). */
export interface DataHallSummary {
  id: DataHallId;
  regionName: string;
  connectionId: ConnectionId;
  /** The name of the Cloud_Connection, which a `data-hall-list` part sends again when it changes (Req 8.9). */
  connectionName: string;
  health: HealthState;
  /**
   * Present, and true, only for a Data_Hall of the read-only demo Cloud_Connection shown in a
   * Personal_Workspace (personal-workspaces design choice 6). Absent in the Workspace_Mode Shared.
   */
  demo?: true;
}

/** The response of the Data_Hall list route (Req 8.1, 8.23). */
export interface DataHallListResponse {
  /** Every Data_Hall of every Cloud_Connection. */
  dataHalls: DataHallSummary[];
  /** The public parts of the Extension_Declaration of every enabled Extension. */
  extensions: ExtensionDeclarationPublic[];
}

/**
 * The complete Layout and state of one Data_Hall (Req 8.2 to 8.6, 8.19 to 8.22). It holds a
 * relationship only while the state holds both of its ends.
 */
export interface LayoutAndState {
  /**
   * The Racks_Per_Row in effect for the Data_Hall, a whole number from 1 to 50 (Req 8.2): the
   * value of the Layout_Definition in effect where it is allowed, else the Backend_Configuration's
   * value, else the default 20. It is the limit that the Layout_Mapper applied to every Row.
   */
  racksPerRow: number;
  /** The Rows, Racks, and placements of the Data_Hall (Req 8.2). */
  dataHall: DataHall;
  /**
   * The Hosts, VMs, and Extension entities of the Data_Hall in one list, told apart by their kind
   * (Req 8.3, 8.4, 8.22; design choice 14), each with its declared fields and, where it is a
   * member, its `groupEntities` (Req 9.21).
   */
  entities: WireEntity[];
  /** The Components of the Data_Hall with their declared fields and `groupEntities` (Req 8.19). */
  components: WireComponent[];
  /** The Links of the Data_Hall with their declared fields (Req 8.20). */
  links: Link[];
  /**
   * Every relationship of a pair Association_Kind with an end in the Data_Hall, including those
   * whose other end lies in another Data_Hall of the same Cloud_Connection (Req 8.21). The
   * Hosting_Associations are among them; `hostKeyIn` reads a VM's Host here (Req 8.3).
   * Memberships in group entities are not here: they travel per member in `groupEntities`.
   */
  associations: AssociationRel[];
  /** The Health_State of the Data_Hall and of everything in it, with reasons (Req 8.5). */
  health: HallHealth;
  /** The Capability_Set of the Data_Hall's Cloud_Connection (Req 8.6). */
  capabilitySet: CapabilitySet;
  /** The Cloud_Connection_Status of the Data_Hall's Cloud_Connection (Req 8.6, 8.7). */
  connectionStatus: CloudConnectionStatus;
  /** The Submitted and In_Progress Operations whose targets are in the Data_Hall (vm-operations Req 5.17). */
  operations: ActiveOperation[];
}

// ---------------------------------------------------------------------------------------------
// State_Sync updates
// ---------------------------------------------------------------------------------------------

/**
 * One change to the Layout and state of one Data_Hall (Req 8.8). A change without `-removed` adds
 * the record or replaces the one with the same identifier whole; a `-removed` change removes it.
 * Nothing is removed implicitly: the removal of an entity comes with the removal of its placement,
 * its Components, and their Links, each as its own change. A removal also removes the Health_State
 * of what it removes, and every Row, Rack, Equipment item, entity, Component, and Link that a part
 * adds comes with its Health_State in the same part. A membership change is a change of the
 * member's record, whose `groupEntities` it replaces (Req 9.21).
 *
 * The State_Sync lists the changes of one part so that applying them in order never leaves a
 * reference unresolved: additions and replacements of Rows, Racks, entities, placements,
 * Components, and Links, in that order; then the active Operations that started or changed and
 * those that ended (vm-operations Req 5.17); then removals of Links, Components, placements,
 * entities, Racks, and Rows, in that order; then Health_States, the Cloud_Connection_Status,
 * then the Capability_Set, then the Racks_Per_Row.
 */
export type HallChange =
  | { change: "row"; row: WireRow }
  | { change: "row-removed"; id: RowId }
  | { change: "rack"; rack: WireRack }
  | { change: "rack-removed"; id: RackId }
  | { change: "entity"; entity: WireEntity }
  | { change: "entity-removed"; key: EntityKey }
  /** The placement of an entity's Equipment item, which a moved Equipment item replaces. */
  | { change: "placement"; placement: WirePlacement }
  | { change: "placement-removed"; entityKey: EntityKey }
  | { change: "component"; component: WireComponent }
  | { change: "component-removed"; key: ComponentKey }
  | { change: "link"; link: Link }
  | { change: "link-removed"; key: LinkKey }
  /** A Submitted or In_Progress Operation on a target in the Data_Hall, added or replaced. */
  | { change: "operation"; operation: ActiveOperation }
  /** The removal of an active Operation that reached a terminal Operation_Status. */
  | { change: "operation-ended"; id: OperationId }
  | { change: "data-hall-health"; health: HealthEntry }
  | { change: "row-health"; id: RowId; health: HealthEntry }
  | { change: "rack-health"; id: RackId; health: HealthEntry }
  /** The Health_State of an Equipment item, by the key of the entity that it represents. */
  | { change: "equipment-health"; entityKey: EntityKey; health: HealthEntry }
  /** The Health_State of an entity, Component, or Link. */
  | { change: "item-health"; key: ItemKey; health: HealthEntry }
  | { change: "connection-status"; status: CloudConnectionStatus }
  | { change: "capability-set"; capabilitySet: CapabilitySet }
  | { change: "racks-per-row"; racksPerRow: number };

/** The kind of a HallChange. */
export type HallChangeKind = HallChange["change"];

/**
 * The pair Association_Kind relationships with an end in one Data_Hall that were added or removed
 * since the previous update (Req 5.6, 5.7, 8.21). A relationship has no fields of its own, so a
 * changed one travels as a removal and an addition. The relationships that a removal removes
 * travel in the same update as the removal.
 */
export interface AssociationChanges {
  added: AssociationRel[];
  removed: AssociationRel[];
}

/** Changes to the Data_Hall list of one Cloud_Connection (Req 8.9), sent to every client (Req 8.12). */
export interface DataHallListPart {
  kind: "data-hall-list";
  added: DataHallSummary[];
  removed: DataHallId[];
  /** Summaries whose Health_State or Cloud_Connection name changed, each sent whole. */
  changed: DataHallSummary[];
}

/**
 * Changes to the Layout and state of one Data_Hall (Req 8.8). A client that has the Data_Hall open
 * receives the part whole; any other client receives only its `data-hall-health` change (Req 8.12,
 * 8.13).
 */
export interface HallPart {
  kind: "hall";
  dataHall: DataHallId;
  changes: HallChange[];
  associations: AssociationChanges;
}

/**
 * The change of one Equipment item's Health_State to Critical (Req 8.14), sent to every client,
 * also those that do not have the Data_Hall open (Req 8.13).
 */
export interface CriticalEquipmentPart {
  kind: "critical-equipment";
  dataHall: DataHallId;
  equipmentKind: KindName;
  /** The name of the entity that the Equipment item represents. */
  entityName: string;
  rack: RackId;
  reason: HealthReason;
}

/** One part of a State_Sync update. */
export type StateSyncPart = DataHallListPart | HallPart | CriticalEquipmentPart;

/**
 * The changes of one full refresh, or of one one-second grouping window of Change_Events, of one
 * Cloud_Connection (Req 8.10, 8.11). It holds parts for every Data_Hall of the Cloud_Connection that
 * changed: at most one `data-hall-list` part, at most one `hall` part per Data_Hall, and one
 * `critical-equipment` part per Equipment item that turned Critical. Each client receives its
 * projection of it (Req 8.12 to 8.14).
 */
export interface StateSyncUpdate {
  connectionId: ConnectionId;
  parts: StateSyncPart[];
}

// ---------------------------------------------------------------------------------------------
// Search records
// ---------------------------------------------------------------------------------------------

/** What every search record holds. */
export interface SearchRecordBase {
  /** The kind of the entity (Host, VM, or an Extension entity kind) or the Component_Kind. */
  kind: KindName;
  name: string;
  /** The identifier that the Cloud_Adapter reports or the Topology_Definition gives. */
  providerId: ProviderId;
  dataHall: DataHallId;
  /**
   * The values of the search fields that the Extension_Declaration names for the kind, by field
   * name, as the displayed state holds them (Req 8.15, 8.24, 9.22). Empty for a kind without any.
   */
  searchFields: FieldValues;
}

/** The search record of one entity (Req 8.15). */
export interface EntitySearchRecord extends SearchRecordBase {
  category: "entity";
  key: EntityKey;
  /** The Row, Rack, and Rack_Slots of the entity's Equipment; absent for an entity without Equipment. */
  row?: RowId;
  rack?: RackId;
  /** The first and the last Rack_Slot that the Equipment occupies, both included. */
  slots?: [number, number];
}

/** The search record of one Component (Req 8.24). */
export interface ComponentSearchRecord extends SearchRecordBase {
  category: "component";
  key: ComponentKey;
  /** The entity that the Component belongs to. */
  entityKey: EntityKey;
  /**
   * The name of the entity that the Component belongs to, as the index holds it now (hall-view
   * Req 2.6), so that a result in a Data_Hall that the client does not have open is labelled with
   * it. Not matched against the term and not part of the sort key.
   */
  entityName: string;
  panelFace: PanelFace;
}

/** One record of the Search_Service index (Req 8.15, 8.24). */
export type SearchRecord = EntitySearchRecord | ComponentSearchRecord;

/**
 * The continuation cursor of the search route (hall-view design choice 24): the full sort key of
 * the last result on a page. The next page holds the matches whose sort key is strictly greater,
 * so a record that is present and unchanged before and after an index change between two requests
 * is neither repeated nor skipped. The sort key orders by `equalsTerm` (true first), then by
 * `inCurrentDataHall` (true first), then by `name`, then by `providerId`, and last by `key`, each
 * string in code-unit order, which makes the order total (hall-view Req 2.10).
 */
export interface SearchCursor {
  /** Whether the record's folded name, identifier, or a search field value equals the folded term. */
  equalsTerm: boolean;
  /** Whether the record lies in the current Data_Hall of the request. */
  inCurrentDataHall: boolean;
  /** The record's name, folded for search. */
  name: string;
  /** The record's `providerId`, folded for search. */
  providerId: string;
  /** The record's key, which tells apart records whose other parts are equal. */
  key: SearchRecord["key"];
}

/**
 * The Zod schema of a decoded `SearchCursor`, with which the server validates the cursor of a
 * request. It rejects any property that `SearchCursor` does not declare.
 */
export const searchCursorSchema = z.strictObject({
  equalsTerm: z.boolean(),
  inCurrentDataHall: z.boolean(),
  name: z.string(),
  providerId: z.string(),
  key: z
    .string()
    .min(1)
    .transform((value) => value as SearchRecord["key"]),
});

/** The cursor as the text of `SEARCH_CURSOR_PARAMETER`: JSON with the properties in a fixed order. */
export function encodeSearchCursor(cursor: SearchCursor): string {
  return JSON.stringify({
    equalsTerm: cursor.equalsTerm,
    inCurrentDataHall: cursor.inCurrentDataHall,
    name: cursor.name,
    providerId: cursor.providerId,
    key: cursor.key,
  });
}

/**
 * The cursor that the text of `SEARCH_CURSOR_PARAMETER` holds, or undefined where the text is no
 * JSON or no valid `SearchCursor`. It never throws, so a server can answer an invalid cursor with
 * a fixed message.
 */
export function decodeSearchCursor(text: string): SearchCursor | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = searchCursorSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * The response of the search route: one page of the records that match the term, in the order of
 * hall-view Req 2.10, and the count of all matches (hall-view Req 2.6, 2.11, 2.12).
 */
export interface SearchResponse {
  /** At most `SEARCH_PAGE_SIZE` records. */
  results: SearchRecord[];
  /** The count of all matches of the term, on every page. */
  total: number;
  /**
   * The cursor of the last record in `results`, present exactly when more matches follow this
   * page; the client sends it, encoded, to request the next page.
   */
  nextCursor?: SearchCursor;
}

// ---------------------------------------------------------------------------------------------
// The Console_Link
// ---------------------------------------------------------------------------------------------

/**
 * The response of the Console_Link route (hall-polish Req 19.5): the address at the provider's
 * console, with the Production_Adapter type and Region against which the client checks it again
 * with `allowedConsoleLink` (Req 19.11), or the statement that the item has no Console_Link.
 */
export type ConsoleLinkResponse =
  | { consoleLink: { address: string; adapterType: ProductionAdapterType; region: string } }
  | { consoleLink: null };

// ---------------------------------------------------------------------------------------------
// The message that reports the open Data_Halls
// ---------------------------------------------------------------------------------------------

/** The `type` of the OpenDataHallsMessage. */
export const OPEN_DATA_HALLS_MESSAGE_TYPE = "open-data-halls";

/** The most Data_Halls that one OpenDataHallsMessage may list. */
export const MAX_OPEN_DATA_HALLS = 1_000;

/** The longest Data_Hall identifier, in UTF-16 code units, that an OpenDataHallsMessage may hold. */
export const MAX_DATA_HALL_ID_LENGTH = 1_024;

/**
 * The client-to-server message on the State_Sync WebSocket that reports every Data_Hall the client
 * has open (design choice 7). Each message replaces the set that the previous one reported, so an
 * empty list closes every Data_Hall. A repeated identifier counts once, and an identifier of no
 * current Data_Hall opens nothing.
 */
export interface OpenDataHallsMessage {
  type: typeof OPEN_DATA_HALLS_MESSAGE_TYPE;
  dataHalls: DataHallId[];
}

const dataHallIdSchema = z
  .string()
  .min(1)
  .max(MAX_DATA_HALL_ID_LENGTH)
  .transform((value) => value as DataHallId);

/**
 * The Zod schema with which the server validates each message that a client sends on the State_Sync
 * WebSocket, after parsing it as JSON. It rejects any property that `OpenDataHallsMessage` does not
 * declare.
 */
export const openDataHallsMessageSchema = z.strictObject({
  type: z.literal(OPEN_DATA_HALLS_MESSAGE_TYPE),
  dataHalls: z.array(dataHallIdSchema).max(MAX_OPEN_DATA_HALLS),
});

/** The `type` of the OpenDataHallsAck. */
export const OPEN_DATA_HALLS_ACK_TYPE = "open-data-halls-ack";

/**
 * The server-to-client message on the State_Sync WebSocket that acknowledges one
 * `OpenDataHallsMessage`. It lists the Data_Halls that the client has open from now on: the
 * identifiers of the message that are current Data_Halls, in code-unit order.
 *
 * Every `StateSyncUpdate` that the client receives after this message holds every change to the
 * Layout and state of each listed Data_Hall (Req 8.12). A client therefore requests the Layout and
 * state of a Data_Hall only after the acknowledgement that lists it, and applies to that response
 * every update that it received after the acknowledgement, in the order of receipt. A change that
 * the response already holds is then applied a second time without effect, because each change
 * replaces a record whole or removes it. A client that requests the Layout and state before the
 * acknowledgement can miss the changes of an update that the server sent in between.
 */
export interface OpenDataHallsAck {
  type: typeof OPEN_DATA_HALLS_ACK_TYPE;
  dataHalls: DataHallId[];
}

/**
 * One message that the server sends on the State_Sync WebSocket. A `StateSyncUpdate` has no
 * `type` property, which tells it from the other messages, each of which has one: the
 * acknowledgement (`isOpenDataHallsAck`) and the session messages of access-and-audit, which carry
 * the Cloud_Identity status of the Session (`isCloudIdentitiesMessage`, access-and-audit Req 3.9)
 * and the result of a Cloud_Sign_In (`isCloudSignInResultMessage`, access-and-audit Req 3.11),
 * the progress of a Cloud_Sign_In that waits at the provider (`isCloudSignInProgressMessage`,
 * keyless-connections design choice 2),
 * and the status change of one of the Session's Operations (`isOperationUpdateMessage`,
 * vm-operations Req 5.22).
 */
export type StateSyncServerMessage =
  | StateSyncUpdate
  | OpenDataHallsAck
  | CloudIdentitiesMessage
  | CloudSignInResultMessage
  | CloudSignInProgressMessage
  | OperationUpdateMessage;

/** Whether a server message is the acknowledgement of an `OpenDataHallsMessage`. */
export function isOpenDataHallsAck(message: StateSyncServerMessage): message is OpenDataHallsAck {
  return "type" in message && message.type === OPEN_DATA_HALLS_ACK_TYPE;
}

/** Whether a server message carries the Cloud_Identity status of the Session (access-and-audit Req 3.9). */
export function isCloudIdentitiesMessage(
  message: StateSyncServerMessage,
): message is CloudIdentitiesMessage {
  return "type" in message && message.type === CLOUD_IDENTITIES_MESSAGE_TYPE;
}

/** Whether a server message carries the result of a Cloud_Sign_In (access-and-audit Req 3.11). */
export function isCloudSignInResultMessage(
  message: StateSyncServerMessage,
): message is CloudSignInResultMessage {
  return "type" in message && message.type === CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE;
}

/**
 * Whether a server message carries the progress of a Cloud_Sign_In that waits at the provider
 * (keyless-connections design choice 2).
 */
export function isCloudSignInProgressMessage(
  message: StateSyncServerMessage,
): message is CloudSignInProgressMessage {
  return "type" in message && message.type === CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE;
}

/** Whether a server message carries the status change of one Operation (vm-operations Req 5.22). */
export function isOperationUpdateMessage(
  message: StateSyncServerMessage,
): message is OperationUpdateMessage {
  return "type" in message && message.type === OPERATION_UPDATE_MESSAGE_TYPE;
}

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

// The responses, updates, and messages are JSON data.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type DataHallListIsJson = ExpectTrue<IsJson<DataHallListResponse>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type LayoutAndStateIsJson = ExpectTrue<IsJson<LayoutAndState>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type UpdateIsJson = ExpectTrue<IsJson<StateSyncUpdate>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SearchResponseIsJson = ExpectTrue<IsJson<SearchResponse>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ConsoleLinkResponseIsJson = ExpectTrue<IsJson<ConsoleLinkResponse>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type OpenMessageIsJson = ExpectTrue<IsJson<OpenDataHallsMessage>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type OpenAckIsJson = ExpectTrue<IsJson<OpenDataHallsAck>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ServerMessageIsJson = ExpectTrue<IsJson<StateSyncServerMessage>>;
// Every server message other than a StateSyncUpdate has a `type`, and the types differ, so the
// guards tell the messages apart.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type UpdateHasNoType = ExpectTrue<"type" extends keyof StateSyncUpdate ? false : true>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ServerMessageTypesDiffer = ExpectTrue<
  [
    OpenDataHallsAck["type"],
    CloudIdentitiesMessage["type"],
    CloudSignInResultMessage["type"],
    CloudSignInProgressMessage["type"],
    OperationUpdateMessage["type"],
  ] extends [
    Exclude<
      OpenDataHallsAck["type"],
      | CloudIdentitiesMessage["type"]
      | CloudSignInResultMessage["type"]
      | CloudSignInProgressMessage["type"]
      | OperationUpdateMessage["type"]
    >,
    Exclude<
      CloudIdentitiesMessage["type"],
      | CloudSignInResultMessage["type"]
      | CloudSignInProgressMessage["type"]
      | OperationUpdateMessage["type"]
    >,
    Exclude<
      CloudSignInResultMessage["type"],
      CloudSignInProgressMessage["type"] | OperationUpdateMessage["type"]
    >,
    Exclude<CloudSignInProgressMessage["type"], OperationUpdateMessage["type"]>,
    OperationUpdateMessage["type"],
  ]
    ? true
    : false
>;
// Entity and Component records of the wire carry no `pairAssociations`, so each relationship
// travels once, in `associations`.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type WireEntityHasNoPairs = ExpectTrue<"pairAssociations" extends keyof WireEntity ? false : true>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type WireComponentHasNoPairs = ExpectTrue<
  "pairAssociations" extends keyof WireComponent ? false : true
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SearchCursorIsJson = ExpectTrue<IsJson<SearchCursor>>;
// The cursor schema's output is exactly the SearchCursor.
type SearchCursorOutput = z.output<typeof searchCursorSchema>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SchemaMatchesCursor = ExpectTrue<
  [SearchCursorOutput] extends [SearchCursor]
    ? [SearchCursor] extends [SearchCursorOutput]
      ? true
      : false
    : false
>;
// The schema's output is exactly the OpenDataHallsMessage.
type OpenMessageOutput = z.output<typeof openDataHallsMessageSchema>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SchemaMatchesMessage = ExpectTrue<
  [OpenMessageOutput] extends [OpenDataHallsMessage]
    ? [OpenDataHallsMessage] extends [OpenMessageOutput]
      ? true
      : false
    : false
>;
