# Design Document: hall-model

## Overview

The hall-model is the Rackwalk_Backend core. It turns the data of each Cloud_Connection into a set of Data_Halls and keeps them current for every connected Rackwalk_Client. This design covers only the backend side and the shared contract that hall-view, vm-operations, access-and-audit, administration, fallback-view, network-topology, and generic-resources consume. It does not design 3D or 2D rendering.

The design rests on three ideas:

1. **A pure, deterministic core.** The Layout_Mapper, the Health_Aggregator, and the State_Sync state transitions are pure functions of their inputs. The Layout is a function of the Inventory, the Layout_Definition, the Previous_Layout, and the layout options; the Health_State map is a function of the Inventory, the Layout, and the Health_Rules; the displayed state after a refresh or a Change_Event is a function of the prior state and the event. Nothing in the core reads a clock, a socket, or the filesystem. This makes the determinism, stability, exactly-once, order-independence, idempotence, convergence, and conservative-extension requirements directly testable with fast-check, and it keeps the Requirement 7 response assembly fast because the costly results are computed once and cached.

2. **An Extension registry that the core never special-cases.** Every Extension is a compiled code module (per `rackwalk-tech.md`) that supplies an `ExtensionDeclaration` as data plus the code the declaration names: the Health_Rule condition functions, the simulation generator, one `ProviderSupport` per Production_Adapter, and the client appearances. At startup the registry loads and validates the declarations of the enabled Extensions (Requirement 9) and then serves them to the Layout_Mapper, the Health_Aggregator, the Inventory_Service, the Simulated_Adapter, and the hall-data contract. The kinds Host, VM, Host_Server, VM_Server, Host_Rack, VM_Rack, and Hosting_Association belong to the Compute_Extension, an Extension like every other (design choice 16), so that the same generic code paths carry them, and a future Extension such as storage or power cabling needs no change to core code. Hosts and VMs also share the data shape of every other entity (design choice 14), and a Cloud_Connection without VMs or Hosts is an ordinary case (design choice 15).

3. **The Cloud_Adapter boundary.** Everything provider-specific sits behind the `CloudAdapter` interface. This spec ships the Simulated_Adapter; the Production_Adapters for AWS and Azure arrive with administration. The Inventory_Service, the State_Sync, and the Health_Aggregator work only against the interface and against normalized Inventory, so they are provider-independent.

### Scope and non-goals

In scope: the Cloud_Adapter interface and the Simulated_Adapter; loading Cloud_Connections from the Backend_Configuration with Secret_Reference resolution and range checks; Inventory retrieval and keying; the Extension registry and declaration validation; the Layout_Mapper; the Health_Aggregator; the backend side of live updates (refresh, Change_Events, retries, rate limits, Unavailable mark); the hall data served to Rackwalk_Clients and the Search_Service; durable storage of the Previous_Layout; and the performance budget.

Out of scope here (owned by later specs): any rendering or client interaction; Cloud_Connection management screens and the Production_Adapters (administration); Operations and the pending values (vm-operations); sign-in, Roles, Cloud_Identities, and the Audit_Log (access-and-audit); the 2D Fallback_View (fallback-view); and the concrete Network_Extension and Generic_Extension declarations (network-topology, generic-resources). The contract types and extension points for all of these are designed here so the later specs plug in.

## Architecture

### Component map

```mermaid
flowchart TB
  subgraph Client[Rackwalk_Client - designed elsewhere]
    HV[hall-view / fallback-view]
  end

  subgraph Backend[Rackwalk_Backend]
    CFG[ConfigLoader]
    REG[Extension_Registry]
    INV[Inventory_Service]
    MAP[Layout_Mapper - pure]
    HAG[Health_Aggregator - pure]
    SYN[State_Sync]
    HDS[HallDataService]
    SRCH[Search_Service]
    WS[HTTP + WebSocket server]
    DB[(SQLite via Storage)]
    subgraph Adapters
      SIM[Simulated_Adapter]
      PROD[Production_Adapters - administration]
    end
  end

  CFG --> REG
  CFG --> INV
  REG --> INV
  REG --> MAP
  REG --> HAG
  REG --> HDS
  INV --> SIM
  INV --> PROD
  INV --> MAP
  MAP --> HAG
  INV --> SYN
  MAP --> SYN
  HAG --> SYN
  SYN --> HDS
  HDS --> SRCH
  MAP <--> DB
  HDS --> WS
  SYN --> WS
  WS <--> HV
```

### Request and update flows

A client first asks for the Data_Hall list and the public Extension_Declaration parts. It then reports over the WebSocket which Data_Halls it opens, waits for the `OpenDataHallsAck` that lists the Data_Halls now open, and asks over HTTP for each one's Layout and state, applying to each response every update it received after the ack (Requirement 8, criterion 12). Thereafter it receives State_Sync updates over the WebSocket for the Data_Halls it has open, plus Data_Hall-list changes and Critical-equipment changes for Data_Halls it does not have open.

```mermaid
sequenceDiagram
  participant C as Rackwalk_Client
  participant WS as HTTP/WS server
  participant HDS as HallDataService
  participant SYN as State_Sync
  participant INV as Inventory_Service
  participant AD as Cloud_Adapter

  C->>WS: GET Data_Hall list (+ public declarations)
  WS->>HDS: read snapshot
  HDS-->>C: Data_Hall list + ExtensionDeclarationsPublic
  C->>WS: WebSocket open message (open Data_Halls = D)
  WS->>WS: keep the open set of this socket
  WS-->>C: OpenDataHallsAck (Data_Halls now open = D)
  C->>WS: HTTP GET Layout and state of D
  WS->>HDS: read kept response of D
  HDS-->>C: LayoutAndState(D)
  Note over C: applies to the response every update received after the ack
  loop every Refresh_Interval (per connection)
    INV->>AD: retrieve Inventory
    AD-->>INV: Inventory (+ Change_Events if supported)
    INV->>SYN: new Inventory snapshot
    SYN->>SYN: remap Layout, recompute Health, diff
    SYN-->>C: StateSyncUpdate for open Data_Halls
  end
```

### The hall snapshot and the computation pipeline

The backend holds, per Cloud_Connection, a `WorldState`: the current normalized Inventory, the mapped Layout of each Data_Hall, and the computed Health_State map with recorded reasons. The pipeline that produces it is pure:

```
normalize(rawReports, topology) -> Inventory
mapLayout(Inventory, layoutDef, previousLayout, options) -> Layout + skipped records
computeHealth(Inventory, Layout, rules) -> HealthMap + reasons
buildSnapshot(Inventory, Layout, HealthMap) -> served hall data
```

Each stage recomputes only when its inputs change. The Layout is stored (Requirement 3, criterion 18) and reloaded as the Previous_Layout after a restart (criterion 19). The served snapshot is cached and, for large Data_Halls, pre-serialized (and optionally pre-compressed) so a Requirement 7 request is a copy, not a recomputation.

### Deployment shape

One Node.js process runs the Rackwalk_Backend: the Fastify HTTP server, the WebSocket endpoint, the per-connection refresh loops (timers), and the SQLite handle. State is in memory (the `WorldState` of every Cloud_Connection) plus the durable SQLite store for the Previous_Layout of each Data_Hall (and, in later specs, Rackwalk_Settings, saved Cloud_Connections, and the Audit_Log). The scale target fits comfortably in the memory of one process; horizontal scaling is not required by Requirement 7 and is not designed here.

### Design choices

These numbered choices are the points that `requirements.md` and the spec's `decisions.md` left to design. Other specs cite them as "`design.md`, design choice N"; the numbers are stable.

1. **Config format and Secret_Reference shape.** The Backend_Configuration is a JSON file (comments tolerated) validated by a Zod schema. A credential field is either a Secret_Reference object (`{ "secretRef": { "env": "NAME" } }` or `{ "secretRef": { "store": "path" } }`) or, if given as a bare string, a plain-text credential, which aborts startup (Requirement 1, criterion 18). The same Zod schemas produce the published layout and topology JSON schemas, so parsing and range-checking share one source of truth.
2. **The Search_Service runs in the Rackwalk_Backend** (closes `decisions.md` item 13). It indexes the displayed state of every Data_Hall, so search spans Data_Halls a client does not have open. The client sends a query and receives ordered results.
3. **Durable storage is SQLite** (`better-sqlite3`) behind a `Storage` interface. This spec persists the Previous_Layout of each Data_Hall as one row per Data_Hall (identifier, serialized Layout, schema version). Later specs add tables through the same interface.
4. **Extensions are compiled modules registered at startup.** The registry holds the declaration of each enabled Extension, the Compute_Extension's among them (design choice 16). Enabling or disabling an Extension is a Backend_Configuration setting; a disabled Extension's module has no effect.
5. **An empty Rack stays in the Layout** while no Layout_Definition lists Rows and Racks (closes `decisions.md` item 61). A Rack that loses its last Equipment item keeps its position, so the hall is stable; when a Layout_Definition lists Rows and Racks, administration Requirement 3, criterion 28 prunes unlisted empty Racks and Rows. Exception: while a Cloud_Connection's `hostsAbsent` flag is set, the Layout_Mapper leaves out every Host_Rack of its Data_Halls, including Host_Racks that a Layout_Definition lists, and each Row that would hold only Host_Racks, and keeps every other Rack at its position (Requirement 3, criterion 35).
6. **A new Row is appended after the last Row of the Data_Hall** (closes `decisions.md` item 24). When the Layout_Mapper must add a Row (a new Availability_Zone, or overflow past Racks_Per_Row, or a new Extension Rack_Kind that needs a Row without an Availability_Zone), it places the new Row after the current last Row, in a deterministic order described in the Layout_Mapper section.
7. **State_Sync transport and scoping.** One WebSocket per Rackwalk_Client. The client reports which Data_Halls it has open; the server keeps a per-connection subscription set and sends full Layout-and-state changes only for open Data_Halls, plus Data_Hall-list changes and Equipment-to-Critical changes for every Data_Hall (Requirement 8, criteria 12 to 14).
8. **The core is pure and deterministic.** The Layout_Mapper, Health_Aggregator, and State_Sync reducers are pure functions; all ordering is made deterministic by sorting on stable keys before iteration, so the determinism and order-independence properties hold by construction.
9. **A configured Health_Rule lists the kinds it applies to** (closes `decisions.md` item 28). Each Health_Rule in the Backend_Configuration names the entity kinds, Component_Kinds, or Link_Kinds it may match, so a rule written for one kind never matches another kind's Health_Signals. The default Health_Rules of each Extension_Declaration apply to that Extension's kinds only.
10. **How an Extension_Declaration names the Rows for Equipment of no single Availability_Zone** (closes `decisions.md` item 22). An Equipment_Kind's placement field is one of `rows-without-availability-zone` (the default) or `rows-of-availability-zones`. Network_Rack and Generic_Rack both take the default, so their multi-zone Equipment goes in a Row that holds no Availability_Zone.
11. **The Simulated_Adapter fault mix is three in ten Critical** (closes `decisions.md` item 6). Of the faults the Simulated_Adapter injects per Fault_Rate, 30% set Health_Signals that the default Health_Rules map to Critical and 70% to Degraded.
12. **Fault_Rate sharing across kinds** (elaborates `decisions.md` item 42). The Simulated_Adapter builds a weighted pool of fault types from the simulation definition of every enabled Extension, the Host status and the VM status of the Compute_Extension among them, weighting each kind by the count of faultable items it currently generates. Each due fault is drawn from the pool by weight, so faults spread across Hosts, VMs, Extension entities, Components, and Links in proportion to how many of each exist, and the choice stays seed-reproducible. Amended by generic-resources `design.md`, design choice 6: an item is faultable, and enters the pool, only where it reports at least one of the Health_Signals that the `degraded` or `critical` values of its kind's fault type name, so that no fault gives health to an item that reports none, such as a Generic_Resource without a status or an uncabled port. The weighting by kind counts the items in the pool. Amended by network-topology `design.md`, design choice 8: where a Component kind's fault declares `criticalSpreadsAlong`, a Critical fault on a Component of that kind also sets the `critical` values on each other Component that a Link of a named Link_Kind connects to the faulted Component and that reports at least one of the signals those values name, such as the far port of a Network_Cable. The `degraded` values never spread. The fault records the prior Health_Signals of every Component it touched, and its recovery restores them all, so that the fault's item and each touched Component get their Health_Signals from before the fault back wherever no other fault touches them meanwhile (Property 4). A touched Component counts as faulted while any fault touches it, so no fault is drawn for it then. Where a Critical fault spreads to a Component whose own fault or another spread runs, the faults that set one signal on it keep the value from before the first of them, a recovery while another of them still sets the signal leaves the value of the latest remaining one, and the last recovery restores the signals from before the first fault. The schedule reports each touched Component's change as a change of its own (`spread` after the fault, `spread-recovery` after the recovery) with its own Change_Event. Amended by network-topology `design.md`, design choice 19 (2026-12-02): the pool never holds an item whose provider identifier `isDerivedProviderId` accepts, such as an access port that mirrors a Virtual_Interface, and a Critical fault never spreads to such an item, because a fault on a derived item would show a failure that no reported item has.
13. **Change_Event ordering and grouping are provider-timestamp based.** State_Sync keeps, per entity/Component/Link, the provider timestamp or sequence number of the last applied value and discards any event that is not newer (Requirement 5, criterion 3). It buffers Change_Events of one Cloud_Connection for a 1-second window from the first buffered event before sending one State_Sync update (Requirement 8, criterion 11).
14. **One entity shape for every kind** (added 2026-11-26). Hosts, VMs, and Extension entities are all `Entity` records with a `kind`, and their kind-specific values are in `fields`, which the Compute_Extension's declaration declares for Host and VM as every Extension_Declaration declares them for its kinds. `VM` and `Host` are typed views of `Entity` with typed `fields`, and `isVm`, `isHost`, and `hostKeyOf` in the contract give typed access, so the code that works on VMs keeps compile-time checks. The raw report has the same shape (`RawEntity`, with the typed views `RawVm` and `RawHost`), and each Host and VM reports the Health_Signal `status` among its `healthSignals` (Requirement 2, criterion 9). The Hosting_Association is a pair Association_Kind of the Compute_Extension's declaration, with the VM_Server as holder and the Host_Server as other end, carried in the VM's `pairAssociations` like every other pair relationship, so the reverse index, the cascading removal, the diff, and the wire contract have one path for every pair relationship. The declaration marks it `atMostOneOtherEnd`, because each VM has at most one Hosting_Association: where a holder reports more than one relationship of such an Association_Kind, the Inventory_Service skips all of them and records each as a skipped pair relationship with the reason `more-than-one-other-end`, as Requirement 9, criterion 32 states for the Hosting_Association (`decisions.md` item 75). Every entity carries `pairAssociations`, so a pair Association_Kind of another Extension may have Host_Server or VM_Server at its holder end; the code of that Extension reports such relationships of Hosts and VMs in `computeRelationships`, which the Cloud_Adapter folds into the Host's or VM's report. The fold is part of every report of that Host or VM, also a Change_Event and a read on request, because the newest report of a holder replaces its relationships whole. The condition of a default Health_Rule receives the item's `fields` beside its input Health_Signals, so that the Compute_Extension's rule that rates a Stopped VM Healthy reads `powerState` (Requirement 4, criterion 3).
15. **An Inventory without VMs or Hosts is ordinary** (added 2026-11-26; `decisions.md` item 74). A Cloud_Connection may hold no VM, for example an account with only serverless functions, databases, and storage, and no code path assumes a Host or a VM. The Inventory_Service adds the Region of every entity and the Availability_Zone of every entity that belongs to one to the Regions and Availability_Zones that the Cloud_Adapter reports (Requirement 2, criterion 10), so every Region that holds an entity of any kind gets a Data_Hall. The Simulated_Adapter counts of Regions, Availability_Zones, Hosts, and VMs are whole numbers from 0 with no upper bound, because the shared glossary gives them no range (administration Additions to Confirm, item 12). With 0 Hosts or 0 VMs per Availability_Zone, the Simulated_Adapter generates a Cloud_Connection without Hosts or without VMs, VMs in an Availability_Zone without Hosts have no Hosting_Association, and the test generators include such Cloud_Connections.
16. **No built-in kinds: the Compute_Extension declares Hosts and VMs** (added 2026-11-26; `decisions.md` items 76 and 77). Rackwalk has no kinds of its own, and every Extension can be disabled. The Compute_Extension is an ordinary `ExtensionModule`, `src/extensions/compute.ts` in the backend package, listed first in `src/extensions/modules.ts` and enabled unless the Backend_Configuration disables it (Requirement 9, criterion 33). Its declaration declares the kinds Host, VM, Host_Server, VM_Server, Host_Rack, VM_Rack, and Hosting_Association, the fields of Host and VM, their Health_Signal `status`, the default Health_Rules of Requirement 4, criteria 3 and 23, and the Rack position `middle` for Host_Rack and VM_Rack (Requirement 3, criterion 36), with the slot counts 20 and 40, in place of which the Backend_Configuration sets Host_Slots_Per_Rack and VM_Slots_Per_Rack. Its features gate its kinds as the features of every Extension do (Requirement 9, criteria 9 and 10): `virtual-machines` holds VM, and `hosts` holds Host and the Hosting_Association. A Cloud_Adapter exposes Hosts exactly when its Capability_Set includes `hosts`: the hide-Hosts setting leaves it out (Requirement 1, criterion 14), and so do the Production_Adapters. `host-maintenance` and one feature for each Operation on VMs and Hosts are its other features, and vm-operations adds the Operation declarations. The contract's `COMPUTE_KINDS` and `COMPUTE_FEATURES` name the kinds and features for every package, because the Layout_Mapper (Requirement 3, criteria 9 and 35), the Health_Aggregator (Requirement 4, criterion 6), and the Simulated_Adapter name them where the criteria do; each of these rules has no effect while the registry holds no such kind. The declaration has a simulation definition with no counts and with the fault values of `status` for Host and VM, so the fault pool of design choice 12 and the Capability_Set of Requirement 1, criterion 12 treat the Compute_Extension as every other Extension. Its generator returns no items, because the Simulated_Adapter itself generates the Hosts and VMs from its settings, first and only while the Compute_Extension is enabled (Requirement 1, criteria 5, 7, and 14), and passes them to the generators of the other Extensions as `compute` items. While the Compute_Extension is disabled, the registry holds none of its kinds: the adapters report no Host and no VM (Requirement 9, criterion 34), normalization would drop them as items of undeclared kinds, no Capability_Set holds its features (criterion 35), the virtual machines of a provider pass the fallback-kind classifier as resources reported as nothing else, and an enabled Extension whose declaration names one of its kinds stops startup (criterion 4). With no Extension enabled, the Layout holds no Rack (criterion 36). A Rack_Kind declares the position `first`, `middle`, or `last` (Requirement 3, criteria 32 to 34), and `last` is the default.
17. **Records that a Cloud_Adapter makes for Administrators travel with the full read** (added 2026-11-26). A Cloud_Adapter records for Administrators that data it reads from the provider is or may be incomplete: where the provider refuses a read for lack of permission (administration Requirement 2, criterion 25) or the provider's list of resources is incomplete (generic-resources Requirement 4, criterion 6). Such a read does not fail the retrieval, so the record cannot be an `AdapterFailure`. `RawInventory.incompleteReads` carries one `IncompleteRead` for each record, with the kind and the Region where the record names them and a problem text without credential values. Normalization turns each into an `incomplete-data` recorded problem of the Cloud_Connection, which administration shows (administration Requirement 1, criterion 18). The `incomplete-data` problems of one full read replace those of the full read before, so a record stands until a full read no longer carries it, and a failed retrieval keeps the records of the last successful one. The Simulated_Adapter reports none. Change_Events and reads on request carry none, because each gives one item and not the list of a kind.
18. **The Racks_Per_Row in effect travels with the hall data and is derived, not stored** (added 2026-12-02; `decisions.md` item 83, user decision). The Layout and state of a Data_Hall begins with `racksPerRow`, the Racks_Per_Row in effect for the Data_Hall (Requirement 8, criterion 2), which hall-view needs to fix the width of each side of the cross aisle (hall-view Requirement 11, criteria 20 to 22). The value is the one with which the Layout_Mapper mapped the Data_Hall: `withLayoutDefinitionOptions(settings.layoutOptions, definition, declarations).racksPerRow`, where `definition` is the Layout_Definition in effect for the Data_Hall, the first of the WorldSettings' `layoutDefinitions` of the same Cloud_Connection that names it, or null. So it is the Layout_Definition's value where it sets an allowed one (Requirement 3, criterion 22; a value outside 1 to 50 counts as not set, `isAllowedRacksPerRow`), else the Backend_Configuration's (Requirement 1, criterion 19), else the default 20 of the shared glossary, as `resolveLayoutOptions` gives it. One pure function, `racksPerRowOf(settings, connectionId, dataHallId)` in `packages/backend/src/layout/options.ts`, computes it, and the choice of the Layout_Definition in effect moves out of `mapLayout` into an exported `layoutDefinitionFor(definitions, connectionId, dataHallId)` that both use, so the served value and the mapping cannot disagree. The value is a field of the served `LayoutAndState` and of `HallContents`, not of the contract's `DataHall`: the Layout, the stored Previous_Layout, and the `stored_layout` table keep their shape, `STORED_LAYOUT_SCHEMA_VERSION` stays, and nothing is migrated. A change of the value travels as a `racks-per-row` change of the Data_Hall's `hall` part (Requirement 8, criterion 8), which is also what drops the HallDataService's kept response. The value changes only through the State_Sync's `definitions` step, when administration applies or removes a Layout_Definition that sets another value, and across a restart with another Backend_Configuration value, after which every client loads the Layout and state again.

## Components and Interfaces

All interfaces live in `@rackwalk/contract` unless noted; implementations live in `@rackwalk/backend`. Types are branded; fields are elided for brevity and given fully in Data Models.

### Cloud_Adapter

The provider boundary. The Simulated_Adapter implements it here; the Production_Adapters implement it in administration. Reads use the Cloud_Connection's credentials; Operations (vm-operations) use the User's Cloud_Identity and are added to this interface there.

```ts
interface CloudAdapter {
  readonly capabilitySet: CapabilitySet;           // Req 1.2, 1.3, 1.12; what the provider can do
  authenticate(): Promise<AuthResult>;             // Req 1.4, 1.15, 1.16, 1.25
  retrieveInventory(): Promise<RawInventory>;      // Req 2.1-2.6, 2.9, 9.9, 9.12, 9.20, 9.29, 9.31
  readOne(key: ItemKey): Promise<ReadResult>;      // Req 8.16, 8.17 (current state or not-found)
  subscribeChangeEvents?(sink: (e: ChangeEvent) => void): Unsubscribe; // Req 1.13, 5.2; only where supported
  readonly cloudSignIn: CloudSignInDescriptor;     // used by access-and-audit
}
```

`RawInventory` is what the adapter reports before keying and structure validation: Regions, Availability_Zones, the entities of every kind (Hosts and VMs, each VM with its Hosting_Association in `pairAssociations`, and the Extension entities of the features the adapter's Capability_Set includes), and the Components, Links, and memberships of those features (design choice 14). Any kind may be missing; a Cloud_Connection may report no Host and no VM (design choice 15). The report also carries, in `incompleteReads`, the records that the adapter makes for Administrators where data of the read is or may be incomplete (design choice 17). `CapabilitySet` is a set of feature identifiers: `"change-events"` and the features that Extensions declare, such as `"virtual-machines"`, `"hosts"`, `"host-maintenance"`, and one feature for each Operation of the Compute_Extension, or `"network-interfaces"`; an Extension feature is present only where a real adapter's `ProviderSupport` covers it (Requirement 9, criterion 28). The Simulated_Adapter derives its Capability_Set from the enabled Extensions that have a simulation definition, minus anything the Backend_Configuration removes (Requirement 1, criterion 12).

### Simulated_Adapter

A pure seeded generator wrapped in the adapter interface. Determinism (Requirement 1, criterion 6) comes from `pure-rand` seeded per Cloud_Connection and from splitting the stream into independent sub-streams (one per Region, zone, and generated kind) by `jump`, so adding a kind does not shift another kind's numbers.

```ts
function generateWorld(settings: SimSettings, decls: SimulationDefinition[], seed: number): SimWorld;
```

`SimWorld` holds the Regions and zones, the Hosts and VMs of the Compute_Extension while it is enabled (design choice 16), and, for each other enabled Extension that supplies a simulation definition, the generated Extension entities, Components, Links, and memberships (Requirement 1, criterion 26). A simulation definition can also generate relationships of its Extension's pair Association_Kinds: it sets them on the `pairAssociations` of the holders it generates and draws them from the same seeded sub-streams as the rest of its data, so the same seed reproduces them (Requirement 1, criterion 6). A deterministic event schedule drives migrations (Migration_Rate, within one Availability_Zone, Requirement 1 criterion 7), faults and recoveries (Fault_Rate / Fault_Duration, Requirement 1 criteria 8, 9; fault mix per design choices 11 and 12), read failures (Read_Failure_Percentage), rate-limit responses (Rate_Limit_Rate), and the Authentication_Failure_Period. The schedule is a function of the seed and the request sequence, so the same seed and request sequence reproduce the same sequence of effects. The hide-Hosts setting suppresses Hosts, their Components, and their Links, and reports every VM without a Hosting_Association (Requirement 1, criterion 14; `decisions.md` item 43). Every count may be 0 (design choice 15): an Availability_Zone with VMs and no Hosts gets VMs without a Hosting_Association, and a migration needs two Hosts in the VM's Availability_Zone, so none happens in a zone with fewer. Each change the Simulated_Adapter makes emits a Change_Event when its Capability_Set includes Change_Events (Requirement 1, criterion 13). Simulated Operations (delay, failure percentage, and the per-Operation data change) are added in vm-operations but call the same generator.

### Extension_Registry

Loads the declaration of each enabled Extension, the Compute_Extension's among them, validates them (Requirement 9, criteria 3 to 8, 23, 30), reads the Extension settings and the Extension Rack_Slot counts from the Backend_Configuration with their ranges (Requirement 9, criteria 2, 6, 7, 25, 26), and exposes the declarations to the rest of the backend.

```ts
interface ExtensionRegistry {
  readonly declarations: ResolvedDeclaration[];     // the enabled Extensions
  kind(name: KindName): ResolvedKind | undefined;   // lookup across all kinds
  healthRulesFor(kind: KindName): HealthRule[];      // default rules, with setting values bound
  rackKindSlots(kind: RackKindName): number;         // Req 3.29 precedence: config else declared
  publicParts(): ExtensionDeclarationPublic[];       // Req 8.23 (sent to clients)
  fallbackKind(): KindName | undefined;              // Req 9.29, 9.30 (at most one)
}
```

Validation runs at startup and aborts the process with a structured, secret-free message on any violation: a duplicate or undeclared kind name; a Component_Kind/Link_Kind/Association_Kind/Equipment_Kind/Rack_Kind naming an undeclared counterpart; an Equipment_Kind and Rack_Kind that disagree on membership; a Rack_Slot count outside 1..48; an Equipment_Kind height that exceeds every holding Rack_Kind's slot count after config values apply; a Rack position other than first, middle, or last; more than one fallback kind; a membership Association_Kind named among the Health_Signal inputs of a Component_Kind or an entity kind; and any Extension setting or simulation count outside its declared range (Requirement 9, criteria 3 to 8, 23, 26, 30, 37; Requirement 1, criterion 28).

### Inventory_Service

Owns the Cloud_Connections and produces normalized Inventory from each adapter.

```ts
interface InventoryService {
  loadConnections(config: BackendConfig): LoadReport;   // Req 1.1, 1.17-1.24, 1.29, 1.30
  retrieve(connId: ConnectionId): Promise<Inventory>;   // Req 2.1, 2.8
  readonly connections: ReadonlyMap<ConnectionId, ConnectionRuntime>;
}
```

Responsibilities: assign each Host, VM, Extension entity, Component, and Link a key `${connectionId}:${providerId}` that is unique across all Cloud_Connections (Requirement 2, criterion 7); add to the reported Regions and Availability_Zones the Region of every entity and the Availability_Zone of every entity that belongs to one, Topology_Definition entities included (Requirement 2, criterion 10); merge Topology_Definition entries into the Inventory, with a reported item superseding a matching entry (administration Requirement 5, criteria 12, 13); run the structure validation that keeps each Component in exactly one valid entity and each Link between two distinct Components of one Data_Hall, skipping and recording the rest (Requirement 9, criteria 11, 13 to 16, 24); normalize each pair Association_Kind relationship a Cloud_Adapter reports by keying each related provider identifier, and skip and record for Administrators the Association_Kind, the keys of the two Hall_Items, and the problem for any relationship whose holder is not of a holder kind the Association_Kind allows, or whose other end is not in the Cloud_Connection's Inventory or is not of a kind the Association_Kind allows at that end, where the other end may lie in another Data_Hall of the same Cloud_Connection (Requirement 9, criterion 32), and skip and record every relationship of an `atMostOneOtherEnd` Association_Kind, such as the Hosting_Association, whose holder reports more than one (design choice 14); keep only kinds that enabled Extension_Declarations declare (Requirement 9, criterion 11); and mark a Cloud_Connection Unavailable on authentication failure or an unreadable Secret_Reference, recording the error for Administrators and retrying once per Refresh_Interval (Requirement 1, criteria 4, 15, 16, 23, 24). Normalization skips any item whose provider identifier repeats one already in the Cloud_Connection's Inventory and records it for Administrators, so a key never names two items (Requirement 2, criterion 7). Inventory retrieval for one Cloud_Connection never blocks another (Requirement 2, criterion 8).

The group-entity membership rule (Requirement 9, criterion 21) is handled here: the adapter and Topology_Definitions report, for each member Hall_Item, the set of Group_Entities it belongs to; the Inventory_Service carries those per-member lists rather than materializing pairwise relationships, which keeps the data linear in the number of members (`decisions.md` item 48). The hall data and the State_Sync updates carry memberships the same way, per member in each member's `groupEntities` and in place of pairs (Requirement 9, criterion 21); a Rackwalk_Client derives the pairs of a membership from those lists, and the `associations` list of the wire contract carries only the relationships of pair Association_Kinds.

A pure fallback-kind classifier takes the resources that a Cloud_Adapter read for the fallback kind, each with its provider identifier and provider type, together with the provider identifiers that the adapter already reports as Hosts, VMs, or items of other kinds and the Cloud_Connection's `excludedResourceTypes`, and returns as entities of the fallback kind exactly the resources that are neither already reported nor of an excluded type. The Simulated_Adapter uses it now, the Production_Adapters reuse it in later specs, and Property 31 tests it.

### Layout_Mapper (pure)

```ts
function mapLayout(input: {
  inventory: Inventory;
  layoutDefinition: LayoutDefinition | null;   // administration supplies it; null here
  previousLayout: Layout;                      // empty when none stored (Req 3.20)
  options: LayoutOptions;                      // slot counts, Racks_Per_Row, per-rack-kind slots
  declarations: ResolvedDeclaration[];
  hostsAbsent: boolean;                        // design choice 5 exception (Req 3.35)
}): { layout: Layout; skipped: SkippedEntry[] };
```

A pure function (design choice 8) that realizes Requirement 3 in full:

- One Data_Hall per Region per Cloud_Connection (criterion 1); each Row assigned to one Availability_Zone or to none; a Row holds the Equipment of no other Availability_Zone (criterion 2).
- Placement validity: the Equipment of each entity occupies consecutive Rack_Slots of exactly one Rack of a listed Rack_Kind, within the entity's allowed Rows, in slots numbered 1..N(rack-kind), at most one item per slot, at most the kind's capacity per Rack and Racks_Per_Row per Row (criteria 3 to 10, 24, 25, 26, 27, 28).
- Stability: Equipment the Previous_Layout holds in an allowed Row keeps its Rack_Slots, except where a Layout_Definition entry, a shrunk slot/rack range, or administration's Layout_Definition pruning overrides it (criteria 11 to 14, 21, 23, 30 to 34; `decisions.md` items 4, 5, 23, 24, 25, 52, 53, 61).
- Determinism: for equal inputs the Layout is identical (criterion 11); all placement of new or displaced Equipment iterates entities and Racks in stable key order, new Racks append after a Row's existing Racks and new Rows append after the last Row (design choice 6), and the new Racks of a Row stand in the order of the positions that their Rack_Kinds declare (first, middle, last) and then alphabetically by Rack_Kind name, whichever Racks the Row holds (criteria 32 to 34 and 36; `decisions.md` items 68 and 76).
- Layout_Definition entries that cannot be honored (missing entity, out-of-zone Row, wrong Rack_Kind, past the last slot, overlapping another entry) are skipped, the Equipment placed as if the entry were absent, and the entry recorded for Administrators (criteria 15 to 17, 31).

The mapper returns skipped entries and unmatched identifiers so the Inventory_Service can expose them to administration (administration Requirement 3, criteria 15, 16, 25). The `hostsAbsent` input applies the exception of design choice 5, so the mapper stays a pure function of its inputs.

### Health_Aggregator (pure)

```ts
function computeHealth(input: {
  inventory: Inventory;
  layout: Layout;
  configuredRules: HealthRule[];     // ordered; each lists its kinds (design choice 9)
  declarations: ResolvedDeclaration[];
  now: number; lastSignalAt: Map<ItemKey, number>;  // for the Staleness_Threshold
}): { states: Map<ItemKey, HealthState>; reasons: Map<ItemKey, HealthReason> };
```

Each configured Health_Rule has an identifier (the `HealthRuleId` that a `HealthReason` records), the kinds it applies to (design choice 9), conditions on named input Health_Signals, and the resulting Health_State. A rule matches an item of one of its kinds when all of its conditions hold. The condition function of a default Health_Rule also receives the item's `fields`, which the Compute_Extension's rule for a Stopped VM reads (Requirement 4, criterion 3; design choice 14).

The Inventory_Service stamps each Health_Signal's `reportedAt` with its receipt time when it normalizes the item, and `lastSignalAt` is derived from those stamps. The State_Sync scheduler recomputes health on every tick, so an item turns Unknown once the Staleness_Threshold passes, even when no new data arrives (Requirement 4, criterion 9).

Realizes Requirement 4:

- One Health_State per VM, Host, Extension entity, Component, Link, Equipment item, Rack, Row, and Data_Hall (criterion 1).
- Entity/Component/Link states come from input Health_Signals through the configured rules (first match, in config order) then the default rules, per kind (criteria 2, 12, 13, 23; design choice 9). Related-Hall_Item signals are added to the inputs only as own Health_Signals of the related items, never their states, so no state depends on itself and faults do not propagate along chains (criteria 17 to 20; `decisions.md` items 46, 47, 51). A Component_Kind or an entity kind names no membership Association_Kind among its inputs, because that would give every member the signals of every other member of its group entities; a group entity takes its members' signals instead (criterion 20; Requirement 9, criterion 37; `decisions.md` item 78). Host inputs never include VM signals (criterion 6).
- Equipment state is the worst, by Severity_Order, of its entity's state and its counted Components' states (criteria 4, 5, 14). Rack/Row/Data_Hall states are the worst of their contents, with empty containers and the "no-data" opt-outs handled so a Rack is Healthy when it holds only opted-out or no-Equipment items (criteria 7, 15, 16, 21, 22; `decisions.md` items 45, 56, 65). Links count toward no Equipment or Rack (criterion 15).
- Unknown is assigned when no input Health_Signal arrived within the Staleness_Threshold or when no rule matches, and the unmatched values are recorded (criteria 9, 10). Every Degraded/Critical/Unknown state records its reason (criterion 11).
- Worst-wins is commutative and associative, so the result is independent of processing order (criterion 8) — guaranteed by folding over a stable Severity_Order lattice.

### State_Sync

Splits into a pure reducer core and an impure transport/scheduler shell.

```ts
// pure core
function applyRefresh(state: WorldState, refresh: Inventory): WorldState;       // Req 5.1
function applyChangeEvent(state: WorldState, e: ChangeEvent): WorldState;        // Req 5.2-5.4, 5.6, 5.7
function applyReadResult(state: WorldState, r: ReadResult): WorldState;          // Req 8.18
function diff(prev: WorldState, next: WorldState): StateSyncUpdate;              // Req 8.8-8.11
```

The reducer is idempotent per Change_Event and converges to the full-refresh result (Requirement 5, criteria 4, 5), because it keyed-merges by provider timestamp and discards non-newer events (criterion 3; design choice 13), and because removing an entity or Component removes, in the same step, that entity's Components and every dependent Link and membership (criterion 7; `decisions.md` item 41). After each reducer step the Layout is remapped and the Health recomputed from the same pure functions, so the whole `WorldState` transition is pure. The full-refresh reducer sets a per-Cloud_Connection `hostsAbsent` flag when a full refresh reports no Host, and clears it when a full refresh or an applied Change_Event reports a Host (Requirement 3, criterion 35).

Pair Association_Kind relationships, the Hosting_Association among them (design choice 14), are part of their holder's state. A Change_Event of a holder carries the holder's `pairAssociations` among its new values, and a full refresh or an applied Change_Event of the holder replaces those sets whole instead of merging them, so a relationship that the report leaves out is removed. The holder's newest report therefore decides its relationships, and the per-item ordering of design choice 13 also orders them: a Change_Event of the holder that is not newer is discarded together with its relationships. Idempotence and convergence follow for relationships as they do for fields, and each added, changed, or removed relationship reaches the displayed state (Requirement 5, criteria 4 to 6).

Each Hall_Item that a removal removes takes with it the relationships it holds and, in the same update, every relationship whose other end it was (Requirement 5, criterion 7); a removed Host thus leaves its VMs without a Hosting_Association. A reverse index in the `WorldState`, from each key to the holders that name it, lets the reducer delete the removed key from those holders' sets in the same step, and lets the hall data of a Data_Hall include the relationships whose holder lies in another Data_Hall (Requirement 8, criterion 21). A reported key whose item the state does not hold, for example because the Change_Event that adds the item has not arrived yet, stays in the holder's set, and the relationship goes out to clients once the item arrives.

The shell runs one refresh timer per Cloud_Connection (skipping a refresh that is still running, Requirement 5 criterion 8), buffers Change_Events for the 1-second grouping window (Requirement 8, criterion 11) and applies a window as one step that maps the Layout and computes the Health_States once, applies retries/backoff and rate-limit pauses (Requirement 6), and fans each `StateSyncUpdate` out to the connected Rackwalk_Clients, scoped per design choice 7 (Requirement 8, criteria 12 to 14).

A window that closes before the first full refresh of the Cloud_Connection has been applied is not applied but held, in order of receipt, up to 100,000 Change_Events for the Cloud_Connection (`MAX_HELD_CHANGE_EVENTS` in `packages/backend/src/sync/state-sync.ts`; `decisions.md` item 80). Right after the first full refresh is applied, the shell applies the held Change_Events on top of it as one `change-events` step and one update, so each update still holds the changes of one full refresh or of one group of Change_Events (Requirement 8, criteria 10 and 11). The reducers discard each held Change_Event that is not newer than the state that the refresh gave (Requirement 5, criterion 3) and keep each one that the provider sent after taking the refresh's snapshot, so a Change_Event received while the first full read runs is not lost. Beyond the cap, the shell drops the oldest held Change_Events and records a `change-events-dropped` problem, and the next full refresh gives the state of what they concerned. The shell stores no Layout before the first full refresh, so neither the displayed state nor the stored Previous_Layout is ever built from single Change_Events alone (Requirement 3, criteria 12 and 19). Item 80 records the two exceptions to Requirement 5, criterion 2 that this rule makes: a held Change_Event waits for the first full refresh, which can take longer than the bound of that criterion, and a Change_Event dropped beyond the cap is not applied.

The `hall` part of a Data_Hall carries a `racks-per-row` change where the Racks_Per_Row in effect for the Data_Hall differs between the two states, and in the part of every Data_Hall that the update adds (design choice 18; Requirement 8, criterion 8). The projection keeps it only for clients that have the Data_Hall open, because it keeps nothing of another Data_Hall's part but its `data-hall-health` change (Requirement 8, criteria 12 and 13).

The pending Power_State and Operation pending values that vm-operations layers on top are applied after the reducer, on the served view only, so the idempotence/convergence properties compare provider-reported values (`decisions.md` item 20).

### HallDataService and Search_Service

`HallDataService` serves the Requirement 8 contract from the cached snapshot: the Data_Hall list (criterion 1), the Layout-and-state response (criteria 2 to 6, 19 to 22), the Cloud_Connection_Status (criteria 7), and the public Extension_Declaration parts (criterion 23). The Layout-and-state response begins with the Racks_Per_Row in effect for the Data_Hall, which it reads from the Data_Hall's `HallContents` as `diff` does (design choice 18). The response carries memberships per member, in each member's `groupEntities` and in place of pairs (Requirement 9, criterion 21); a Rackwalk_Client derives the pairs of a membership from those lists, and the response's `associations` list carries only the relationships of pair Association_Kinds (Requirement 8, criterion 21). The `Search_Service` (design choice 2) indexes every entity and Component of every Data_Hall with the declared search fields (criteria 15, 24) and answers client queries; ordering and result shaping are hall-view's, but the indexed data and its currency are owned here.

### ConfigLoader and Storage

`ConfigLoader` reads the Backend_Configuration from the file that the `--config` argument names, by default `rackwalk.config.json` in the working directory. The file is JSON and may contain comments. Besides the Cloud_Connections and the core and Extension settings, the configuration holds the server host, the port, and the SQLite file path. Simulated_Adapter counts are given per Region and per Availability_Zone. `ConfigLoader` validates the file with Zod, resolves each Secret_Reference, and performs the range checks for the core settings the shared glossary bounds (Requirement 1, criteria 17 to 24, 28, 29, 30; `decisions.md` item 8). An `env` Secret_Reference names an environment variable, and a `store` Secret_Reference names a file in the configured secrets directory. `ConfigLoader` aborts startup with a secret-free message on any violation, including an unknown adapter type and an enabled Extension whose module is not compiled into the build.

`Storage` wraps SQLite (design choice 3) and persists the Previous_Layout of each Data_Hall across restarts (Requirement 3, criteria 18, 19).

### HTTP and WebSocket server

Fastify 5 serves the hall-data HTTP requests and hosts the `@fastify/websocket` endpoint for State_Sync. The client reports its open Data_Halls over the socket; the server keeps the subscription set per connection and acknowledges each report with the Data_Halls that are now open (`OpenDataHallsAck`). A client requests the Layout and state of a Data_Hall after that acknowledgement and applies to the response every update that it received after the acknowledgement, so that no change falls between the response and the subscription (Requirement 8, criterion 12). Each Data_Hall's Layout-and-state response is kept serialized together with a gzip copy, rebuilt once after each change of the Data_Hall, and the gzip copy is served when the request accepts gzip. The State_Sync socket uses permessage-deflate for updates (performance budget below).

## Data Models

Types below are the shared contract (`@rackwalk/contract`). They are the authoritative shapes that hall-view, vm-operations, administration, fallback-view, network-topology, and generic-resources build against. `?` marks an optional field; `Brand` marks an opaque string id.

### Keys and identity

```ts
type ConnectionId = Brand<string, "ConnectionId">;   // Backend_Configuration or administration (Req 1.29)
type ProviderId   = string;                          // the id the adapter reports / topology gives
type EntityKey    = Brand<string, "EntityKey">;      // `${ConnectionId}:${ProviderId}` (Req 2.7)
type ComponentKey = Brand<string, "ComponentKey">;
type LinkKey      = Brand<string, "LinkKey">;
type ItemKey      = EntityKey | ComponentKey | LinkKey;
type DataHallId   = Brand<string, "DataHallId">;     // `${ConnectionId}:${RegionName}`
type KindName     = Brand<string, "KindName">;       // unique across all kinds (Req 9.3)
```

Every key of a Host, VM, Extension entity, Component, or Link is `${connectionId}:${providerId}`, and every DataHallId is `${connectionId}:${regionName}`. In both, `%` and `:` inside the Cloud_Connection identifier are percent-encoded as `%25` and `%3A`, so the first unencoded `:` separates the two parts, and two different pairs never give the same key (Requirement 2, criterion 7) or the same DataHallId. The provider identifier and the Region name are not encoded; a provider identifier may contain `:`, as AWS ARNs do. A Cloud_Adapter reports provider identifiers that are unique within its Cloud_Connection across Hosts, VMs, Extension entities, Components, and Links, and composes an identifier where the provider's own identifiers repeat. For example, every Host has a NIC named `vmnic0`, so the adapter identifies each Host's NIC by the Host's identifier together with the NIC name.

### Inventory

```ts
interface Inventory {
  connectionId: ConnectionId;
  regions: Region[];                                    // reported, plus the Region of every entity (Req 2.10)
  availabilityZones: AvailabilityZone[];                // reported, plus the zone of every entity in one (Req 2.10)
  entities: Entity[];                                   // Hosts, VMs, and Extension entities alike (design choice 14);
                                                        //   any kind may be missing, VMs included (design choice 15)
  components: Component[];
  links: Link[];
  // group memberships carried per member (decisions.md item 48), not as pairs;
  // pair Association_Kind relationships, the Hosting_Association among them, carried on each holder (Req 8.21)
}

type HealthStatus = "ok" | "warning" | "fault";      // values of the Health_Signal `status` (Req 2.9, 4.23)
type PowerState = "Running" | "Stopped" | "Suspended" | "Pending" | "Unknown";
type FieldValues = Record<string, FieldValue>;

interface Entity<F extends FieldValues = FieldValues> { // one shape for every kind (design choice 14)
  key: EntityKey; providerId: ProviderId; kind: KindName; name: string;
  region: string;
  availabilityZone?: string | "none";                  // Req 9.12 (entities with Equipment); always a zone for Hosts and VMs
  healthSignals: HealthSignal[];                       // `status` among them for Hosts and VMs (Req 2.9)
  fields: F;                                           // declared by the Extension_Declaration of the kind
  groupEntities?: EntityKey[];                          // where this entity is itself a member
  pairAssociations?: Record<KindName, ItemKey[]>;       // per pair Association_Kind this item holds, the related keys (Req 8.21)
}

type VmFields = {                                      // Req 2.2
  powerState: PowerState;                              // provider-reported (decisions.md item 20)
  vcpuCount: number; memoryBytes: number; ipAddresses: string[];
  lastPowerChange: number; canSuspend?: boolean;       // canSuspend where Suspend is in the Capability_Set
};
type HostFields = {
  maintenanceMode?: boolean;                           // Req 2.5 (where host-maintenance)
  cpuUtilization?: number; memoryUtilization?: number; // Req 2.6
};

interface VM extends Entity<VmFields> { kind: "VM"; availabilityZone: string; }       // typed views; the contract
interface Host extends Entity<HostFields> { kind: "Host"; availabilityZone: string; } //   brands the kinds as KindName
// isVm(entity), isHost(entity), and hostKeyOf(vm), which returns the one key of the VM's
// pairAssociations.Hosting_Association or undefined where no Host is reported (Req 2.3, 8.3)

interface Component {
  key: ComponentKey; providerId: ProviderId; kind: KindName; name: string;
  entityKey: EntityKey;                                 // belongs to exactly one entity (Req 9.13)
  panelFace: "front" | "rear";
  healthSignals: HealthSignal[];
  fields: Record<string, FieldValue>;
  groupEntities: EntityKey[];                           // memberships (Req 9.21)
  pairAssociations?: Record<KindName, ItemKey[]>;       // per pair Association_Kind this item holds, the related keys (Req 8.21)
}

interface Link {
  key: LinkKey; providerId: ProviderId; kind: KindName;
  endpoints: [ComponentKey, ComponentKey];              // two distinct, same Data_Hall (Req 9.14)
  healthSignals: HealthSignal[];                        // the Link's own, as its Link_Kind declares them (Req 4.2, 9.9)
  fields: Record<string, FieldValue>;
  groupEntities?: EntityKey[];                          // memberships (Req 9.24)
}

interface HealthSignal { name: string; value: FieldValue; reportedAt: number; }
```

A pair Association_Kind — an Association_Kind not declared as membership in a group entity — is carried on its holder end rather than as a top-level list: each Hall_Item of a holder kind carries, per pair Association_Kind, the set of keys of the Hall_Items it relates to, and for an Equipment item the key of the entity it represents stands for it (Requirement 8, criterion 21). The raw report carries the same sets with provider identifiers in place of keys. The Hosting_Association is the pair Association_Kind of the Compute_Extension: the VM_Server holds it and the Host_Server is the other end, so a VM's `pairAssociations.Hosting_Association` holds the key of its Host, and the declaration's `atMostOneOtherEnd` keeps that set to at most one key (design choice 14).

### Health

```ts
type HealthState = "Healthy" | "Degraded" | "Critical" | "Unknown";
const SEVERITY_ORDER = ["Critical", "Degraded", "Unknown", "Healthy"] as const; // most to least severe

interface HealthReason {                               // Req 4.11; for Degraded/Critical/Unknown
  rule?: HealthRuleId;
  inputs: { itemKey: ItemKey; signal: string; value: FieldValue }[];
  determinedBy?: ItemKey;                               // the item that set an aggregated state
}
```

### Layout

```ts
interface Layout {
  dataHalls: DataHall[];
}
interface DataHall { id: DataHallId; connectionId: ConnectionId; regionName: string; rows: Row[]; }
interface Row {
  id: RowId; position: number;                          // order within the Data_Hall
  availabilityZone: string | null;                      // null = holds no Availability_Zone (Req 8.2)
  racks: Rack[];
}
interface Rack {
  id: RackId; position: number;                         // order within the Row
  rackKind: KindName; slotCount: number;                // in-effect slot count (Req 3.29, 8.2)
  placements: EquipmentPlacement[];
}
interface EquipmentPlacement {
  entityKey: EntityKey; equipmentKind: KindName;
  firstSlot: number; slotSpan: number;                  // consecutive slots (Req 3.24)
}
```

The Previous_Layout is a `Layout` (empty `dataHalls` when none stored). It is serialized to SQLite per Data_Hall and reloaded at startup (Requirement 3, criteria 18 to 20).

`DataHall` holds no Racks_Per_Row. The Racks_Per_Row in effect for a Data_Hall follows from the WorldSettings at every mapping and is served beside the `DataHall` in `LayoutAndState.racksPerRow` (design choice 18), so a stored Layout written before the change reads as it did.

```ts
interface LayoutDefinition {                            // read by the Layout_Mapper
  connectionId: ConnectionId; regionName: string;       // the named Data_Hall
  options?: Partial<LayoutOptions>;                     // slot counts, Racks_Per_Row
  rows: {
    position: number;                                   // order within the Data_Hall
    availabilityZone: string | null;                    // null = holds no Availability_Zone
  }[];
  racks: {
    rowPosition: number; position: number;              // the listed Row; order within it
    rackKind: KindName;
  }[];
  entries: {                                            // each places one entity's Equipment
    providerId: ProviderId;                             // the entity's provider identifier
    equipmentKind: KindName;                            // the Equipment_Kind of the entity's Equipment
    rowPosition: number; rackPosition: number;          // the listed Rack
    firstSlot: number;                                  // first of the consecutive Rack_Slots; the Equipment_Kind's height gives how many (Req 3.15, 3.24)
  }[];
}
```

`LayoutDefinition` is the minimal form of a Layout_Definition that the Layout_Mapper reads, following administration's description. Administration owns parsing and validation and supplies the parsed `LayoutDefinition`; in this spec the Layout_Mapper receives `null`.

### Extension_Declaration

The declaration is data; the code it names (Health_Rule conditions, simulation generator, Provider_Supports, appearances) lives in the same module and is wired by reference.

```ts
interface ExtensionDeclaration {
  name: string; enabledByDefault: boolean;
  entityKinds: EntityKindDecl[];
  equipmentKinds: EquipmentKindDecl[];      // name, height, holding Rack_Kinds, appearanceId,
                                            //   rowPlacement (design choice 10)
  rackKinds: RackKindDecl[];                // name, declaredSlotCount, held Equipment_Kinds,
                                            //   position?: "first" | "middle" | "last" (absent means last),
                                            //   overviewAppearanceId
  componentKinds: ComponentKindDecl[];      // name, Equipment_Kinds, panelFace, countsTowardEquipment,
                                            //   noDataOptOut, fields, healthSignals, healthInputs
  linkKinds: LinkKindDecl[];                // name, connectable Component_Kinds, fields, route, healthInputs
  associationKinds: AssociationKindDecl[];  // name; group membership: membershipGroupEntityKind + memberKinds;
                                            //   pair Association_Kind: holderKinds + otherEndKinds (the kinds allowed at
                                            //   the holder end and at the other end), its Capability_Set feature, and
                                            //   atMostOneOtherEnd? (design choice 14)
  fields: Record<KindName, FieldDecl[]>;    // label, forDisplay, searchField
  healthRules: DefaultHealthRuleDecl[];     // condition fn ref + resulting HealthState, per kind
  settings: SettingDecl[];                  // range + default; may be named by healthRules
  operations: OperationDecl[];              // targets, validity table, disruptive, confirm, pending, feature
  capabilityFeatures: FeatureDecl[];        // feature -> kinds + operations (Req 9.9)
  topologyEntries: TopologyEntryDecl[];     // kinds admins may add, with per-field "cloud-adapter-only"
  fallbackKind?: KindName;                  // at most one across all extensions (Req 9.29, 9.30)
  simulation?: SimulationDefinition;        // optional (decisions.md item 42)
  viewLayer?: string;                       // optional (decisions.md item 64)
}
```

A pair Association_Kind names the kinds allowed at its holder end and at its other end and the Capability_Set feature it belongs to; Requirement 9, criterion 4 aborts startup for an Association_Kind that names a kind no declaration declares.

`ResolvedDeclaration` is the registry's post-validation form with cross-references resolved and setting values bound. The Compute_Extension's declaration is an `ExtensionDeclaration` like every other (design choice 16), so the same code paths carry Host/VM/Server/Rack and the Hosting_Association. It declares the fields of Host and VM (`HostFields`, `VmFields`), their Health_Signal `status`, and the Hosting_Association as a pair Association_Kind from VM_Server to Host_Server with `atMostOneOtherEnd` (design choice 14). Its features gate its kinds as the features of every Extension do: `virtual-machines` holds VM, and `hosts` holds Host and the Hosting_Association, so a Cloud_Adapter reports Hosts and Hosting_Associations exactly where its Capability_Set includes `hosts` (Requirement 2, criteria 3 and 4). The contract's `COMPUTE_KINDS` and `COMPUTE_FEATURES` name its kinds and features for every package.

### Cloud_Connection and status

```ts
interface CloudConnection {
  id: ConnectionId; name: string; adapterType: "simulated" | "aws" | "azure";
  endpoint?: string; credentials: Record<string, SecretReference>;
  simSettings?: SimSettings; excludedResourceTypes: string[];   // Req 9.31 (empty by default)
  connectionKind?: "quick-connect" | "always-on" | "stored-key"; // keyless-connections design choice 3: saved AWS and Azure only
}
type SecretReference = { env: string } | { store: string };     // never a plain value (Req 1.18)

interface CloudConnectionStatus {                                // Req 8.7
  lastSuccessfulRefresh: number | null;
  refreshInterval: number;
  readRequestsFailing: boolean;
  unavailable: boolean;
  unavailableError?: string;                                     // secret-free
  noReader?: true;                                               // keyless-connections design choice 8: Quick_Connect in No_Reader only
}
```

A Quick_Connect Cloud_Connection (keyless-connections criteria 2.11 to 2.13) holds no read credentials and reads only under a Reading_Cloud_Identity. While no Session holds a Qualifying_Cloud_Identity for it, `InventoryService.tick` answers the outcome `{ outcome: "no-reader" }` without a provider request or an authentication attempt (Requirement 1, criterion 15), and the RefreshScheduler handles it as it handles `unavailable`: it sets the status with `noReader: true`, schedules no retry, and counts no failing read. `noReader` is absent from every other status, so the status of every Cloud_Connection that is not Quick_Connect is unchanged. `connectionKind` is absent from Backend_Configuration and Simulated_Adapter Cloud_Connections; a saved AWS or Azure Cloud_Connection stored without it reads as `stored-key`.

### Wire contract (served to clients)

```ts
interface DataHallSummary { id: DataHallId; regionName: string; connectionId: ConnectionId; connectionName: string; health: HealthState; } // Req 8.1
interface AssociationRel {                                        // one relationship and both of its ends (Req 8.21)
  associationKind: KindName;
  keys: [ItemKey, ItemKey];                                       // a pair kind's holder first; an Equipment item appears as its entity's key
}
interface LayoutAndState {                                        // Req 8.2-8.6, 8.19-8.22
  racksPerRow: number;                                            // first property: the Racks_Per_Row in effect, 1..50 (Req 8.2; design choice 18)
  dataHall: DataHall;
  entities: Omit<Entity, "pairAssociations">[];                   // Hosts, VMs, Extension entities; relationships travel in `associations`
  components: Omit<Component, "pairAssociations">[]; links: Link[];
  associations: AssociationRel[];                                 // every pair relationship with an end in this Data_Hall,
                                                                  //   the Hosting_Associations among them (Req 8.3, 8.21)
  health: Record<ItemKey, { state: HealthState; reason?: HealthReason }>;
  capabilitySet: CapabilitySet; connectionStatus: CloudConnectionStatus;
}
type StateSyncPart =                                              // Req 8.8-8.14
  | { kind: "data-hall-list"; added: DataHallSummary[]; removed: DataHallId[]; changed: DataHallSummary[] }
  | { kind: "hall"; dataHall: DataHallId; changes: HallChange[];   // HallChange includes
      //   { change: "racks-per-row"; racksPerRow: number }, last in a part's fixed order (design choice 18)
      associations: { added: AssociationRel[]; removed: AssociationRel[] } } // Req 5.6, 5.7, 8.21
  | { kind: "critical-equipment"; dataHall: DataHallId; equipmentKind: KindName; entityName: string; rack: RackId; reason: HealthReason };
interface StateSyncUpdate { connectionId: ConnectionId; parts: StateSyncPart[]; } // Req 8.8-8.14: one message per full refresh or Change_Event grouping window
interface SearchRecord {                                          // Req 8.15, 8.24
  key: ItemKey; kind: KindName; name: string; providerId: ProviderId;
  dataHall: DataHallId; row?: RowId; rack?: RackId; slots?: [number, number];
  searchFields: Record<string, FieldValue>;
}
type ExtensionDeclarationPublic = /* Req 8.23: the subset of ExtensionDeclaration clients receive */;
```

Each entry of `associations` is one relationship in which a Hall_Item of the Data_Hall takes part, given as its Association_Kind and the keys of both ends. Memberships are not in `associations`: each member carries its Group_Entities in its own `groupEntities`, in place of pairs (Requirement 9, criterion 21). For a pair Association_Kind, the entries come from the holders' `pairAssociations`, and the reverse index of State_Sync adds those whose holder lies in another Data_Hall, so a relationship whose other end lies in another Data_Hall of the same Cloud_Connection is in the response and the `hall` parts of both Data_Halls (Requirement 8, criterion 21). Entity and Component records, in the response and in updates, leave out `pairAssociations`, so each relationship travels once, as a pair. The Hosting_Association travels in `associations` like every other pair relationship (design choice 14): the entry with a VM's key at the holder end gives the key of the VM's Host, and a VM without such an entry has no Host reported (Requirement 8, criterion 3). The contract's `hostKeyOf` reads `pairAssociations`, which the wire records leave out, so it serves the records of the normalized Inventory only; for the wire, the contract exports `hostKeyIn(associations, vmKey)`, which returns the Host key of that entry. A `hall` part carries in `associations.added` and `associations.removed` the relationships with an end in that Data_Hall that were added or removed since the previous update. A relationship has no fields of its own, so a changed relationship travels as a removal and an addition, and the relationships that a removal removes travel in the same update as the removal (Requirement 5, criteria 6, 7). The response and the updates carry a relationship only while the state holds both of its ends.

One `StateSyncUpdate` carries the changes of one full refresh, or of one 1-second grouping window of Change_Events, of one Cloud_Connection (Requirement 8, criteria 10, 11), so it can hold parts for several Data_Halls. The per-client projection keeps the `data-hall-list` parts and every part of a Data_Hall that the client has open, and for every other Data_Hall only its Health_State changes and its `critical-equipment` parts (Requirement 8, criteria 12 to 14). The contract package exports constants for the HTTP routes and the WebSocket path, so that the backend and every client use the same paths.

`LayoutAndState.racksPerRow` is the response's first property, so the serialized JSON begins with it (Requirement 8, criterion 2). The `racks-per-row` change replaces the client's value whole, and the contract's fixed order of a part's changes places it after the Capability_Set, so the order of every existing change kind stays and a client's ranks of those kinds keep their values. The wire types stay plain TypeScript types that the contract's `IsJson` checks; Zod validates only the external documents (`rackwalk-tech.md`), and the value is already range-checked where it enters: the Backend_Configuration schema checks `racksPerRow` against `CORE_SETTING_RANGES.racksPerRow` (1 to 50) at startup (Requirement 1, criterion 22), and `withLayoutDefinitionOptions` treats a Layout_Definition value outside that range as not set. No new schema is needed.

### Durable storage (SQLite)

This spec uses one table; later specs add others behind the same `Storage` interface.

```sql
CREATE TABLE stored_layout (
  data_hall_id TEXT PRIMARY KEY,   -- `${ConnectionId}:${RegionName}`
  connection_id TEXT NOT NULL,
  layout_json  TEXT NOT NULL,      -- serialized Layout of the Data_Hall
  schema_version INTEGER NOT NULL
);
```

The table holds no Racks_Per_Row, which is derived from the WorldSettings when the hall data is served (design choice 18), so Requirement 8, criterion 2 needs no change to the table or to the stored `DataHall`.

### Performance and scale budget (Requirement 7)

A Data_Hall within the scale target holds up to 2,000 Hosts, 20,000 VMs (22,000 servers) and, across all enabled Extensions, up to 20,500 Extension Equipment items, 4,000 Extension entities without Equipment, 130,000 Components, 25,000 Links, and 500,000 group memberships (Introduction). Compact-JSON size estimate of one Layout-and-state response:

| Part | Count | ~Bytes each | ~Total |
|---|---|---|---|
| Rows | 55 | 60 | 3 KB |
| Racks | 1,100 | 80 | 90 KB |
| Equipment placements | 42,500 | 60 | 2.6 MB |
| VM entity records | 20,000 | 300 | 6.0 MB |
| Host entity records | 2,000 | 200 | 0.4 MB |
| Extension entity records | 4,500 | 200 | 0.9 MB |
| Components | 130,000 | 130 | 16.9 MB |
| Links | 25,000 | 110 | 2.75 MB |
| Memberships (per-member group refs) | 500,000 | 24 | 12.0 MB |
| Hosting_Associations (in `associations`) | 20,000 | 70 | 1.4 MB |
| Health states + reasons | — | — | ~2 MB |
| **Total (uncompressed)** | | | **~45 MB** |

Measured on 2026-11-27 with the benchmark's Data_Hall at the scale target, the response is 122 MB of JSON and 5.3 MB as gzip, so the estimate above is less than half of the real size.

**Response (criteria 1 and 4).** The Layout and the Health_States are kept in the `WorldState` and computed only when the state changes, so a request serializes and sends and computes nothing. The HallDataService builds the response at the first request after a change of the Data_Hall and keeps it, with its gzip copy, until the next change. At the scale target that first request pays the assembly, the serialization of about 120 MB of JSON, and the compression: 3.2 to 5.1 s measured, against the 8 s of criterion 1. Each later request receives the kept copy in less than 0.1 s. Within the compute scale the response is about 16 MB of JSON and the first request takes about 0.4 s, against the 3 s of criterion 4. Client decode and first render fall under the separate hall-view budget.

**Delivery to 50 users (criteria 2, 3, 5, and 6).** Each step maps the Layout and computes the Health_States of the whole Cloud_Connection once, compares the state before and after, and feeds the hall data and the search index, so its time grows with the number of items of the Cloud_Connection and little with the number of changed items. At the scale target an update of one changed Hall_Item reaches the last of 50 clients 5.8 to 9.7 s after its Change_Event and an update of 1,000 changed Hall_Items after 9.4 to 12.4 s, the 1-second grouping window (design choice 13) included, against the 20 s of criterion 2; the update of the first full refresh is ready 14 to 18 s after the full read, against the 30 s of criterion 3. Within the compute scale an update of 1 to 1,000 changed VMs is ready after 1.4 to 2.3 s, against the 5 s of criterion 5. Criterion 6 bounds the update of a full refresh within the compute scale to 5 s, and that update was not measured, so no measurement supports criterion 6. Requirement 5, criterion 2 takes the same two bounds for applying a Change_Event, 5 s within the compute scale and the 20 s of criterion 2 within the scale target, because the step that applies a Change_Event also computes its update; the Change_Events held before the first full refresh are the exception that `decisions.md` item 80 records. Sending an update of 1,000 changed Hall_Items, about 1.1 to 1.4 MB of JSON for each client, to 50 clients takes about 1 s. The bounds of 3 s and 2 s that Requirement 7 first stated for the scale target would need steps that compute only what changed (`decisions.md` item 79).

**Memory.** One `WorldState` per Cloud_Connection at this scale is on the order of a few hundred MB of normalized objects plus the cached serialized snapshot; one Node process holds the scale target without sharding.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The core of this spec is pure and deterministic, so these properties are testable directly with fast-check against the Layout_Mapper, the Health_Aggregator, the State_Sync reducers, the key derivation, the structure and declaration validators, the Simulated_Adapter generator, and the hall-data assembly. Timing, transport, and persistence criteria are covered by the integration, example, and smoke tests in the Testing Strategy.

### Property 1: Simulated inventory determinism

*For all* Simulated_Adapter settings within their ranges, random seeds, enabled Extension_Declarations, and request sequences, generating twice with the same seed, settings, declarations, and request sequence produces identical Inventory (including Extension entities, Components, Links, and memberships) and an identical sequence of faults, recoveries, migrations, read failures, and rate-limit responses.

**Validates: Requirements 1.6**

### Property 2: Simulated counts and Capability_Set

*For all* Simulated_Adapter settings within their ranges and enabled Extension_Declarations, the generated Inventory holds exactly the configured counts of Regions and Availability_Zones, exactly the configured counts of Hosts and VMs while the Compute_Extension is enabled and no Host and no VM while it is disabled, and, for each Extension with a simulation definition, exactly the configured-or-default counts of its kinds; and the Simulated_Adapter's Capability_Set equals the features and Operations of the enabled Extensions that have a simulation definition, minus the items the Backend_Configuration removes.

**Validates: Requirements 1.5, 1.12, 1.26, 9.34, 9.35**

### Property 3: Hidden Hosts

*For all* Simulated_Adapter settings with the hide-Hosts setting enabled, the reported Inventory contains no Host, no Component of a Host, and no Link connecting a Host's Component, and every VM is reported without a Hosting_Association, regardless of the configured Host count.

**Validates: Requirements 1.14**

### Property 4: Fault recovery is a round trip

*For all* generated items and faults, the item's input Health_Signals after the Simulated_Adapter recovers the fault equal the item's input Health_Signals immediately before the fault was applied.

**Validates: Requirements 1.8, 1.9**

### Property 5: Simulated migrations stay within the Availability_Zone

*For all* simulated migrations the Simulated_Adapter performs, the migrating VM's Availability_Zone after the migration equals its Availability_Zone before it (only the Hosting_Association changes).

**Validates: Requirements 1.7**

### Property 6: Backend_Configuration validation error conditions

*For all* Backend_Configurations that contain a plain-text credential, a Cloud_Connection without a name, a duplicate or missing Cloud_Connection identifier, a core setting outside the range the shared glossary gives, or a simulation count outside its declared range, loading aborts startup with a message that names the offending Cloud_Connection, setting, or count and its allowed range and that contains no credential value; and *for all* configurations with none of these faults, loading succeeds.

**Validates: Requirements 1.18, 1.21, 1.22, 1.28, 1.30**

### Property 7: Key uniqueness and stability

*For all* sets of Inventories drawn from several Cloud_Connections, the keys derived for Hosts, VMs, Extension entities, Components, and Links are pairwise distinct, and re-deriving the key of the same item under the same Cloud_Connection identifier and provider identifier yields the same key.

**Validates: Requirements 2.7**

### Property 8: One Data_Hall per Region

*For all* Inventories, including Inventories without Hosts or VMs, the set of Data_Halls in the produced Layout equals the set of distinct (Cloud_Connection, Region) pairs of the Inventory's `regions`, which hold the Region of every entity (Requirement 2, criterion 10).

**Validates: Requirements 3.1**

### Property 9: Layout placement validity

*For all* Inventories, Layout_Definitions, Previous_Layouts, layout options, and enabled Extension_Declarations, every Equipment item in the produced Layout occupies as many consecutive Rack_Slots of exactly one Rack as its Equipment_Kind's height, numbered within 1..N for that Rack's in-effect slot count, in a Rack whose Rack_Kind lists the Equipment_Kind, with at most one Equipment item per Rack_Slot, at most the Rack_Kind's slot count of Equipment per Rack, and at most Racks_Per_Row Racks per Row.

**Validates: Requirements 3.3, 3.6, 3.7, 3.8, 3.10, 3.24, 3.25**

### Property 10: Zone containment

*For all* Inventories and enabled Extension_Declarations, the Equipment of each entity is placed in one of the entity's allowed Rows (the Rows of the entity's Availability_Zone, or the Extension-declared Rows, or a Row holding no Availability_Zone for multi-zone Extension Equipment), and no Row holds the Equipment of more than one Availability_Zone.

**Validates: Requirements 3.2, 3.4, 3.5, 3.26, 3.27, 3.28**

### Property 11: Layout determinism

*For all* Inventories mapped twice with the same enabled Extension_Declarations, Layout_Definition, Previous_Layout, layout options, and `hostsAbsent` flag, the two produced Layouts are identical.

**Validates: Requirements 3.11**

### Property 12: Layout stability under non-structural change

*For all* Inventories and Previous_Layouts, the Equipment of every entity that the Previous_Layout holds in one of the entity's allowed Rows keeps the Rack_Slots it occupies in the Previous_Layout, and every existing Rack and Row keeps its position, except where a Layout_Definition entry, a shrunk slot or Rack range, or a Layout_Definition's Rack replacement overrides the placement; in particular a change only to a Hosting_Association, another relationship, a Link, a Power_State, or a Health_Signal moves no Equipment.

**Validates: Requirements 3.12, 3.13, 3.30**

### Property 13: Availability_Zone change relocates Equipment

*For all* entities whose Availability_Zone differs between the Previous_Layout's placement and the current Inventory, the entity's Equipment in the produced Layout is placed in a Rack of the correct Rack_Kind within one of the entity's new allowed Rows.

**Validates: Requirements 3.14**

### Property 14: Layout_Definition honored-or-skipped

*For all* Layout_Definitions and Inventories, every entry that is valid for the Inventory places its entity's Equipment at the entry's Row, Rack, and consecutive Rack_Slots, and every entry that is invalid (missing entity, out-of-zone Row, wrong Rack_Kind, past the last slot, or overlapping another entry) is skipped and recorded, with that entity's Equipment placed exactly as it would be with the entry absent.

**Validates: Requirements 3.15, 3.16, 3.17, 3.21, 3.31**

### Property 15: Slot-count and Racks_Per_Row precedence

*For all* Layout_Definitions, Backend_Configurations, and Extension_Declarations, the in-effect slot count of each Rack_Kind and the in-effect Racks_Per_Row equal the Layout_Definition's value if set, else the Backend_Configuration's value if set, else the Extension_Declaration's default.

**Validates: Requirements 3.22, 3.29**

### Property 16: Extension Rack ordering

*For all* sets of enabled Extension_Declarations and Inventories, the Racks of one Row whose positions are fixed by neither the Previous_Layout nor the Layout_Definition stand in the order of the positions that their Rack_Kinds declare (first, then middle, then last, where a Rack_Kind that states no position stands last) and, among the Rack_Kinds of the same position, in ascending alphabetical order of Rack_Kind name, whichever Racks the Row holds; the Compute_Extension declares the middle for Host_Rack and VM_Rack.

**Validates: Requirements 3.32, 3.33, 3.34, 3.36**

### Property 17: Layout persistence round trip

*For all* Layouts, serializing a Data_Hall's Layout to durable storage and reading it back yields a Layout equal to the original, and a Data_Hall with no stored Layout is mapped as if the Previous_Layout were empty.

**Validates: Requirements 3.18, 3.19, 3.20**

### Property 18: Health aggregation (worst-wins, total, with reasons)

*For all* Inventories, Layouts, and Health_Rules, the Health_Aggregator assigns exactly one Health_State to every VM, Host, Extension entity, Component, Link, Equipment item, Rack, Row, and Data_Hall; each Equipment item's state is the most severe by Severity_Order of its entity's state and its counted Components' states; each Rack's, Row's, and Data_Hall's state is the most severe of its included contents, or Healthy when it includes none; and every Degraded, Critical, or Unknown state carries a recorded reason.

**Validates: Requirements 4.1, 4.4, 4.5, 4.7, 4.11, 4.14, 4.16**

### Property 19: Health order independence

*For all* Inventories and Layouts, permuting the order in which the Health_Aggregator processes Components, Links, Equipment items, Racks, and Rows yields the same Health_State for every Equipment item, Rack, Row, and Data_Hall.

**Validates: Requirements 4.8**

### Property 20: Health rule precedence

*For all* items and ordered sets of configured and default Health_Rules that apply to the item's kind, the assigned Health_State is that of the first configured rule, in Backend_Configuration order, whose condition the input Health_Signals match, or, if none match, that of the first matching default rule (for Hosts and VMs: fault→Critical, warning→Degraded, ok→Healthy, then Stopped-and-no-fault→Healthy, in that order).

**Validates: Requirements 4.2, 4.12, 4.23**

### Property 21: Host health excludes VM health

*For all* Hosts and any set of VMs they run with any Health_States, a Host_Server's Health_State is a function of the Host's own Health_Signals and the Host_Server's counted Components only, and is unchanged by the Health_States of those VMs, their VM_Servers, and their Components.

**Validates: Requirements 4.6**

### Property 22: Unknown and the no-data opt-out

*For all* items, an item none of whose input Health_Signals arrived within the Staleness_Threshold, or whose input Health_Signals match no Health_Rule, is Unknown and its reason (and, for no match, the unmatched values) recorded; and a Component or Equipment item that declares the no-data opt-out and is Unknown only for lack of input Health_Signals is left out of its Equipment's or Rack's Health_State while still showing Unknown.

**Validates: Requirements 4.9, 4.10, 4.21, 4.22**

### Property 23: Links never affect Equipment or Rack health

*For all* Inventories, changing the Health_State of any Link (by any change to the Link's own input Health_Signals) changes the Health_State of no Equipment item, Rack, Row, or Data_Hall.

**Validates: Requirements 4.15**

### Property 24: Related-signal inputs are own signals and acyclic

*For all* Extension_Declarations that declare related-Hall_Item Health_Signal inputs, the input Health_Signals of each Component, Link, or entity consist only of the own Health_Signals of the declared related Hall_Items (never their Health_States or their inputs), the inputs of a Component or entity of a Host exclude the Health_Signals of the Host's VMs and their Components, and no item's Health_State depends on its own Health_State.

**Validates: Requirements 4.17, 4.18, 4.19, 4.20**

### Property 25: Change_Event idempotence

*For all* displayed states and Change_Events, including Change_Events whose new values change a holder's pair Association_Kind relationships, applying a Change_Event once and applying it two or more times yield the same state of every entity, Component, Link, membership, and pair Association_Kind relationship.

**Validates: Requirements 5.4**

### Property 26: State_Sync convergence

*For all* displayed states and sequences of Change_Events and on-request read results, the state after applying the sequence equals the state produced by a full refresh taken after the last event, where a not-found read result and an element removal are treated as removals and added, changed, and removed relationships are applied. The equality covers memberships and pair Association_Kind relationships, including pair relationships whose two ends lie in different Data_Halls.

**Validates: Requirements 5.5, 5.6, 8.16, 8.17, 8.18**

### Property 27: Stale events are discarded (monotonicity)

*For all* displayed states and Change_Events, a Change_Event whose provider timestamp or sequence number is not newer than the displayed state of the entity, Component, or Link it concerns leaves that state unchanged.

**Validates: Requirements 5.3**

### Property 28: Cascading removal leaves no dangling dependents

*For all* displayed states, when the State_Sync removes an entity or a Component, the same update removes that entity's Components and every Link, membership, and pair Association_Kind relationship of every removed Hall_Item, whether that Hall_Item holds the pair relationship or is its other end. Afterwards no Link, membership, or pair relationship references a removed Hall_Item, and no Component references a removed entity.

**Validates: Requirements 5.7**

### Property 29: Inventory structure validity

*For all* raw reports and Topology_Definition entries (valid and invalid), the normalized Inventory contains only kinds that enabled Extension_Declarations declare, contains each Component as part of exactly one entity whose Equipment_Kind the Component_Kind lists, and contains each Link as a connection between two distinct Components of one Data_Hall whose Component_Kinds the Link_Kind lists; every item that violates these rules, and every membership whose member is not of a member kind or whose Group_Entity is missing or of the wrong entity kind, is skipped and recorded with its key and problem. Every pair Association_Kind relationship that the normalized Inventory keeps has both ends in that Inventory, in the same Data_Hall or in different ones, and each end of a kind that the Association_Kind allows at that end, and no holder keeps more than one relationship of an `atMostOneOtherEnd` Association_Kind, so no VM keeps more than one Hosting_Association; every other pair relationship that the raw reports or entries carry is skipped and recorded with its Association_Kind, the keys of its two Hall_Items, and the problem. The recorded problems hold exactly one `incomplete-data` problem for each record of incomplete data that the raw report carries, with the kind and the Region that the record names. No two items of the normalized Inventory share a key: every item whose provider identifier repeats one already in the Cloud_Connection's Inventory, apart from a Topology_Definition item that a reported item supersedes, is skipped and recorded with its key and the problem. The normalized Inventory's Regions are the reported Regions and the Region of every kept entity, and its Availability_Zones are the reported Availability_Zones and the Availability_Zone of every kept entity that belongs to one.

**Validates: Requirements 2.7, 2.10, 9.11, 9.13, 9.14, 9.15, 9.16, 9.24, 9.32**

### Property 30: Extension_Declaration validation error conditions

*For all* Extension_Declarations that declare a duplicate or undeclared kind name, a cross-reference to an undeclared counterpart, an Equipment_Kind/Rack_Kind membership disagreement, a Rack_Slot count outside 1..48, an Equipment_Kind height exceeding every holding Rack_Kind's in-effect slot count, a Rack position other than first, middle, or last, a setting outside its declared range, or (across the enabled set) more than one fallback kind, startup aborts with a message naming the offending Extension and kinds or values; and *for all* declaration sets with none of these faults, startup proceeds.

**Validates: Requirements 9.3, 9.4, 9.5, 9.6, 9.7, 9.8, 9.23, 9.26, 9.30**

### Property 31: Fallback-kind partition

*For all* raw provider resources, enabled Extension_Declarations with a fallback kind, and Cloud_Connection exclusion lists, every reported resource is classified as exactly one of a Host, a VM, an Extension entity/Component/Link of a declared kind, or an entity of the fallback kind, except resources whose provider type is in the exclusion list, which are reported as nothing; no resource is both a declared kind and the fallback kind.

**Validates: Requirements 9.29, 9.31**

### Property 32: Membership equivalence

*For all* sets of group memberships, the pairwise Association_Kind relationships derived per Data_Hall are exactly the unordered pairs of distinct Hall_Items that share a Group_Entity, and the per-member Group_Entity lists carried in the hall data and State_Sync updates reconstruct those same pairs.

**Validates: Requirements 9.21**

### Property 33: Conservative extension

*For all* Inventories, Layout_Definitions, and Previous_Layouts: with the Compute_Extension as the only enabled Extension the Layout holds only Host_Racks, VM_Racks, and Servers in Rows each assigned to one Availability_Zone and holds no Component or Link, and each Server's Health_State is its Host's or VM's state with Racks/Rows/Data_Halls worst-wins over Servers; with no Extension enabled the Layout holds no Rack, no Equipment, no Component, and no Link; and for every enabled Extension, the Layout computed with that Extension disabled equals the Layout computed with it enabled after removing that Extension's Hall_Items, its Rack_Kinds' Racks, and every Row that held only such Racks. Disabling that Extension also removes the relationships of the Extension's pair Association_Kinds and every pair relationship with an end among the Extension's Hall_Items, and leaves every other pair Association_Kind relationship unchanged.

**Validates: Requirements 9.17, 9.18, 9.19, 9.36**

### Property 34: Hall-data reference consistency

*For all* WorldStates, the assembled Layout-and-state response is internally consistent: every placement's entity is present, every VM is the holder of at most one Hosting_Association entry in `associations`, whose other end is a Host, every Component's entity key resolves, every Link's two endpoint keys resolve to Components of the same Data_Hall, every `associations` entry is a relationship of a pair Association_Kind with both ends in the WorldState and at least one end in the Data_Hall, and every item carries a Health_State.

**Validates: Requirements 8.2, 8.3, 8.4, 8.5, 8.6, 8.19, 8.20, 8.21, 8.22**

### Property 35: State_Sync scoping projection

*For all* sets of changes and any Rackwalk_Client's set of open Data_Halls, the State_Sync updates the client receives are exactly: every change to the Layout and state of each open Data_Hall; every change to the Data_Hall list; and, for Data_Halls the client does not have open, only changes to the Data_Hall's Health_State and changes of an Equipment item of any Equipment_Kind to Critical (each carried with the Equipment_Kind, the entity name, the Data_Hall, the Rack, and the reason).

**Validates: Requirements 8.12, 8.13, 8.14**

### Property 36: Search index completeness and currency

*For all* WorldStates, the Search_Service index holds exactly one record for every entity and every Component of every Data_Hall, each with its kind, name, identifier, Data_Hall (and, for an entity with Equipment, Row, Rack, and Rack_Slots) and the values of the search fields its Extension_Declaration names, as the current displayed state holds them.

**Validates: Requirements 8.15, 8.24**

### Property 37: Host_Racks are left out while no Host is reported

*For all* inputs with `hostsAbsent` set, the Layout holds no Host_Rack and no Row that would hold only Host_Racks, and every other Rack and Equipment item keeps its position from the Previous_Layout.

**Validates: Requirements 3.35**

### Property 38: The served Racks_Per_Row is the one in effect for the mapping

*For all* Backend_Configuration values of Racks_Per_Row (set or absent), sets of Layout_Definitions (each setting an allowed, an out-of-range, or no Racks_Per_Row, some of another Cloud_Connection, some naming the same Data_Hall as another), Inventories, and Previous_Layouts, the `racksPerRow` of the Layout and state of every Data_Hall equals the Racks_Per_Row of the first Layout_Definition of the same Cloud_Connection that names the Data_Hall where that value is a whole number from 1 to 50, else the Backend_Configuration's value where set, else 20; and every Row of that Data_Hall's Layout holds at most that many Racks, each at a position from 1 to that number.

**Validates: Requirements 8.2, 3.8, 3.22**

### Property 39: A change of the Racks_Per_Row in effect reaches the hall part

*For all* pairs of WorldStates of one Cloud_Connection related by a reducer step, the `definitions` step that replaces the Layout_Definitions among them, the `hall` part of each Data_Hall in `diff(prev, next)` holds a `racks-per-row` change exactly when the Data_Hall is new in `next` or its Racks_Per_Row in effect differs between the two states, and the value that the change carries equals the `racksPerRow` of the Layout and state of the Data_Hall in `next`.

**Validates: Requirements 8.8**

## Error Handling

Errors fall into two groups: startup faults that abort the process, and runtime faults that the backend absorbs without misleading any User.

### Startup faults (abort and report)

`ConfigLoader` and `Extension_Registry` validate everything before the service accepts connections. Any of the following aborts startup with a non-zero exit and a single structured message that never contains a credential value:

- A credential given as plain text instead of a Secret_Reference, naming the Cloud_Connection and the credential's setting (Requirement 1, criterion 18).
- A Cloud_Connection with no name (reporting its position) or with no identifier or a duplicate identifier (reporting the names) (Requirement 1, criteria 21, 30).
- A core setting outside the range the shared glossary gives, naming the setting and range (Requirement 1, criterion 22; `decisions.md` item 8).
- A simulation count outside its declared range, naming the Extension, the count, and the range (Requirement 1, criterion 28).
- An Extension_Declaration fault: duplicate or undeclared kind name; a cross-reference to an undeclared kind; an Equipment_Kind/Rack_Kind membership disagreement; a Rack_Slot count (declared or from config) outside 1..48; an Equipment_Kind height exceeding every holding Rack_Kind's in-effect slot count; a Rack position other than first, middle, or last; an Extension setting outside its declared range; more than one fallback kind across the enabled set; or a membership Association_Kind named among the Health_Signal inputs of a Component_Kind or an entity kind (Requirement 9, criteria 3 to 8, 23, 26, 30, 37).

Fail-fast is correct here: these are operator configuration faults, and starting in a half-valid state would produce a misleading hall.

### Runtime faults (absorb, record, keep serving)

- **Authentication failure or unreadable Secret_Reference.** The Inventory_Service marks the Cloud_Connection Unavailable, records a secret-free error for Administrators, and retries once per Refresh_Interval, re-reading each Secret_Reference before each attempt; a successful authentication with the Cloud_Connection's own credentials clears the mark and retrieves the Inventory (Requirement 1, criteria 4, 15, 16, 23, 24). Every other Cloud_Connection keeps refreshing (Requirement 6, criterion 3).
- **Read request failure.** The State_Sync retries with exponential backoff from 1 second, at most 5 attempts per Refresh_Interval; read requests count as failing while the most recent full refresh has failed after those retries, which surfaces in the Cloud_Connection_Status (Requirement 6, criterion 1; Requirement 8, criterion 7).
- **Rate-limit response.** The Cloud_Adapter pauses read requests to that provider for the retry period the provider indicates, or 10 seconds otherwise; the pause holds back reads only, not User Operations (Requirement 6, criterion 2; `decisions.md` item 70).
- **Overlapping refresh.** A full refresh that falls due while one is still running for the same Cloud_Connection is skipped, so at most one runs at a time; such a Cloud_Connection may show stale, which is accurate (Requirement 5, criterion 8; `decisions.md` item 69).
- **Out-of-order Change_Event.** Discarded when not newer than the displayed state it concerns (Requirement 5, criterion 3).
- **Malformed Inventory items.** Components, Links, and memberships that break the structure rules are skipped and recorded with their key and the problem for Administrators; the valid remainder is kept (Requirement 9, criteria 15, 16, 24). Pair Association_Kind relationships are handled the same way: one whose holder or other end is not in the Cloud_Connection's Inventory, or is not of a kind that the Association_Kind allows at that end, is skipped and recorded with the Association_Kind, the keys of the two Hall_Items, and the problem (Requirement 9, criterion 32). Where a holder reports more than one relationship of an `atMostOneOtherEnd` Association_Kind, such as a VM that names two Hosts, all of them are skipped and recorded, because none of them can be trusted over the others (Requirement 9, criterion 32; design choice 14).
- **Incomplete provider data.** Where the full read of a Cloud_Adapter carries `incompleteReads`, the retrieval still succeeds and the items that were read are kept. Each record becomes an `incomplete-data` problem for Administrators, with the Cloud_Connection and, where the record names them, the kind and the Region (design choice 17; administration Requirement 1, criterion 18).
- **Unmatched Health_Signals.** An item whose input Health_Signals match no Health_Rule is assigned Unknown and the unmatched values recorded for Administrators (Requirement 4, criterion 10).
- **Layout_Definition entries that cannot be honored.** Skipped, the entity placed as if the entry were absent, and the entry recorded for Administrators (Requirement 3, criteria 16, 17, 31).

The records "for Administrators" are produced here and surfaced by administration; this spec exposes them through the recorded-problem structures in the contract.

### Secret handling

Credentials are read through Secret_References, held only in memory, used for reads only, and never written to logs, error messages, or client responses. Error text names the Secret_Reference (the env var or store entry), never its value.

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run` (never watch mode). The pure core makes the properties above executable; the impure shell (timers, sockets, SQLite, provider I/O) is covered by example, integration, and smoke tests.

### Property-based tests

Each correctness property is implemented by a single property-based test, at least 100 iterations, tagged `Feature: hall-model, Property {number}: {property text}`. The tests exercise the pure core directly.

Shared fast-check generators (in `@rackwalk/backend` test support):

- `arbInventory` — Regions, Availability_Zones, Hosts, VMs, Hosting_Associations, and, parameterized by a set of Extension_Declarations, Extension entities, Components, Links, memberships, and pair Association_Kind relationships (some with ends in different Data_Halls), including Cloud_Connections without Hosts, without VMs, or without either, and entities whose Region or Availability_Zone the raw report does not list (design choice 15), and invalid items (dangling references, cross-hall Links, wrong member kinds, pair relationships with a missing other end or with a holder or other end of a wrong kind, VMs that name more than one Host) for the structure and skip properties.
- `arbExtensionDeclarations` — valid and deliberately invalid declarations (duplicate names, bad cross-references, out-of-range slot counts, too-tall Equipment, bad Rack positions, multiple fallback kinds) for Property 30.
- `arbLayoutDefinition`, `arbPreviousLayout`, `arbLayoutOptions` — for the Layout_Mapper properties, including shrunk slot/Rack ranges and overlapping entries.
- `arbChangeEventSequence` — ordered and shuffled, with duplicates and out-of-order timestamps and removals, for the State_Sync properties.
- `arbSimSettings` + seeds — for the Simulated_Adapter properties, with counts of 0 among the generated counts of Regions, Availability_Zones, Hosts, and VMs (design choice 15).

The test-only fixture Extension declares one pair Association_Kind, and its simulation definition generates relationships of that Association_Kind.

For Properties 38 and 39, `arbLayoutDefinition` also generates Racks_Per_Row values outside 1 to 50, Layout_Definitions of another Cloud_Connection, and two Layout_Definitions that name one Data_Hall, and the change generator of Property 35 includes `racks-per-row` changes, so that Property 35 also checks that a client without the Data_Hall open does not receive them.

Model-based properties use a simple reference implementation as the oracle: a full-refresh recompute as the oracle for State_Sync convergence (Property 26), and a mapper and an aggregator run with the Compute_Extension as the only enabled Extension plus a "remove this Extension's items" projection as the oracle for conservative extension (Property 33). Worst-wins order independence (Property 19) is checked by shuffling input order; idempotence (Property 25) by re-applying events; round trips (Properties 4 and 17) by composing an operation with its inverse.

### Unit and example tests

For specific behaviors that do not vary meaningfully with input: Backend_Configuration parsing and Secret_Reference resolution, including the plain-text-credential and unreadable-secret paths (Requirement 1, criteria 17 to 24); adapter output field presence for VMs and Hosts (Requirement 2, criteria 2 to 6, 9); the public Extension_Declaration projection excluding code and secrets (Requirement 8, criterion 23); the serialized Layout and state beginning with `racksPerRow`, with the value 20 without a Backend_Configuration value, the configured value without a Layout_Definition, and the Layout_Definition's value over both, and a stored Layout row written before the change loading unchanged (Requirement 8, criterion 2; design choice 18); the Cloud_Connection_Status shape (Requirement 8, criterion 7); and the registry wiring of default rules and settings (Requirement 4, criterion 13; Requirement 9, criteria 25, 27).

### Integration tests (few, representative)

- **Simulated_Adapter end to end:** start the backend against a seeded Simulated_Adapter, retrieve Inventory, map the Layout, compute Health, assemble the Layout-and-state response, and assert consistency and determinism across two runs.
- **State_Sync over the socket:** connect two WebSocket clients with different open Data_Halls and assert each receives exactly its scoped updates (Property 35 at the transport level), and that the refresh timer, the Change_Event bound of Requirement 5, criterion 2 within the compute scale (5 seconds), the 1-second grouping window, retry/backoff, rate-limit pause, and the skip-overlapping-refresh guard behave as specified, using a controllable fake clock (Requirement 5, criteria 1, 2, 8; Requirement 6, criteria 1, 2).
- **SQLite durability:** map a Data_Hall, restart the Storage, and assert the reloaded Previous_Layout keeps placement across the restart (Requirement 3, criteria 18, 19).
- **Per-connection isolation:** one Cloud_Connection failing authentication while another keeps refreshing (Requirement 2, criterion 8; Requirement 6, criterion 3).

### Performance tests (benchmark, not PBT)

The benchmark builds one Data_Hall at the scale target and measures the build, serialization, and compression of its Layout-and-state response against the 8-second bound of Requirement 7, criterion 1, the delivery of a State_Sync update of 1,000 changed Hall_Items to 50 simulated clients against the 20-second bound of criterion 2, and the time from the first full read until its update is ready to send, with no Rackwalk_Client connected, against the 30-second bound of criterion 3, which covers the part of criterion 3 before the sending. It uses the scale-configuration generator and runs as a separate, non-watch benchmark task; it fails where a bound does not hold on the build machine and prints the numbers. It does not measure the compute scale of criteria 4 to 6. A script outside the repository measured criteria 4 and 5 once (`decisions.md` item 79), and criterion 6, the update of a full refresh within the compute scale, was not measured.

### Why not property-based everywhere

Timing and policy criteria (Refresh_Interval, the grouping window and the time bounds of Requirements 5 and 7, backoff, rate-limit pauses, grouping windows) do not vary meaningfully with generated input and are verified with a fake clock and a few representative examples. Provider and transport behavior is integration-tested. Field-presence and projection shapes are example-tested. Running these 100+ times would add cost without finding more faults.
