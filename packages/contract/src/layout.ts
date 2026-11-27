// The Layout that the Layout_Mapper produces and the Layout_Definition it reads
// (design.md, Data Models, "Layout"). Row and Rack positions count from 1, as Rack_Slots do
// (Req 3.23, 3.25).
import type {
  ConnectionId,
  DataHallId,
  EntityKey,
  KindName,
  ProviderId,
  RackId,
  RowId,
} from "./keys.js";

/** The Equipment of one entity, in consecutive Rack_Slots of one Rack (Req 3.24). */
export interface EquipmentPlacement {
  entityKey: EntityKey;
  equipmentKind: KindName;
  /** The first Rack_Slot, from 1 to the Rack's slot count (Req 3.25). */
  firstSlot: number;
  /** The number of consecutive Rack_Slots, the height that the Equipment_Kind gives. */
  slotSpan: number;
}

export interface Rack {
  id: RackId;
  /** Order within the Row, from 1. */
  position: number;
  rackKind: KindName;
  /** The number of Rack_Slots in effect for the Rack_Kind (Req 3.29, 8.2). */
  slotCount: number;
  placements: EquipmentPlacement[];
}

export interface Row {
  id: RowId;
  /** Order within the Data_Hall, from 1. */
  position: number;
  /** The Availability_Zone that the Row holds, or null when it holds none (Req 8.2). */
  availabilityZone: string | null;
  racks: Rack[];
}

/** The Data_Hall of one Region of one Cloud_Connection. */
export interface DataHall {
  id: DataHallId;
  connectionId: ConnectionId;
  regionName: string;
  rows: Row[];
}

/** The output of the Layout_Mapper. The Previous_Layout has empty `dataHalls` when none is stored. */
export interface Layout {
  dataHalls: DataHall[];
}

/** The layout options in effect for one mapping. */
export interface LayoutOptions {
  /** Host_Slots_Per_Rack, the slot count of the Host_Rack Rack_Kind. */
  hostSlotsPerRack: number;
  /** VM_Slots_Per_Rack, the slot count of the VM_Rack Rack_Kind. */
  vmSlotsPerRack: number;
  /** Racks_Per_Row. */
  racksPerRow: number;
  /** The slot count of each Rack_Kind of the other Extensions. */
  rackKindSlots: Record<KindName, number>;
}

/** A Row that a Layout_Definition lists. */
export interface LayoutDefinitionRow {
  /** Order within the Data_Hall, from 1. */
  position: number;
  /** The Availability_Zone that the Row holds, or null when it holds none. */
  availabilityZone: string | null;
}

/** A Rack that a Layout_Definition lists, with its Rack_Kind. */
export interface LayoutDefinitionRack {
  /** The position of the listed Row that holds the Rack. */
  rowPosition: number;
  /** Order within the Row, from 1. */
  position: number;
  rackKind: KindName;
}

/**
 * One entry of a Layout_Definition: it names an entity by its identifier and the Equipment_Kind of
 * its Equipment, and assigns the Equipment a Row, a Rack, and a first Rack_Slot. The Equipment
 * occupies as many consecutive Rack_Slots from `firstSlot` as its Equipment_Kind's height
 * (Req 3.15, 3.24).
 */
export interface LayoutDefinitionEntry {
  /** The entity's provider identifier. */
  providerId: ProviderId;
  equipmentKind: KindName;
  rowPosition: number;
  rackPosition: number;
  firstSlot: number;
}

/**
 * The parsed Layout_Definition of one Data_Hall, named by its Cloud_Connection identifier and Region
 * name. Administration parses and validates the file; in hall-model the Layout_Mapper receives null.
 * Each option it sets replaces the value from the Backend_Configuration or the Extension_Declaration
 * (Req 3.22).
 */
export interface LayoutDefinition {
  connectionId: ConnectionId;
  regionName: string;
  options?: Partial<LayoutOptions>;
  rows: LayoutDefinitionRow[];
  racks: LayoutDefinitionRack[];
  entries: LayoutDefinitionEntry[];
}
