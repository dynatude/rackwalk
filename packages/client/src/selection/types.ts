// The selection of the Rackwalk_Client (hall-view design.md, Components and Interfaces,
// "Selection and associations"). Shared by the selection transitions (selection.ts) and the
// association resolution (associations.ts).
import type { EntityKey, ItemKey } from "@rackwalk/contract";

export type Selection =
  | { kind: "none" }
  | { kind: "item"; key: ItemKey } // Selected_Item (Req 5.1, 5.18, 5.19)
  | { kind: "group"; key: EntityKey }; // Selected_Group_Entity (Req 5.25)
