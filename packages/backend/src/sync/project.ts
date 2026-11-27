// The per-client projection of a State_Sync update (design.md, Data Models, "Wire contract";
// design choice 7; Req 8.12, 8.13, 8.14). Pure: no I/O.
//
// Each Rackwalk_Client receives, of one `StateSyncUpdate`:
// - every `data-hall-list` part (Req 8.12);
// - the `hall` part of each Data_Hall that the client has open, whole (Req 8.12);
// - of the `hall` part of every other Data_Hall, only its `data-hall-health` change, without
//   relationships, and nothing where the part holds no such change (Req 8.13);
// - every `critical-equipment` part, whichever Data_Hall it names (Req 8.13, 8.14).
// The parts keep the order of the update. The projection shares the parts it keeps whole with the
// update and changes neither.
import type { DataHallId, HallChange, StateSyncPart, StateSyncUpdate } from "@rackwalk/contract";

/**
 * The parts of the update that a client with the given open Data_Halls receives. Its `parts` are
 * empty where the client receives nothing of the update.
 */
export function projectUpdate(
  update: StateSyncUpdate,
  openDataHalls: ReadonlySet<DataHallId>,
): StateSyncUpdate {
  const parts: StateSyncPart[] = [];
  for (const part of update.parts) {
    if (part.kind !== "hall" || openDataHalls.has(part.dataHall)) {
      parts.push(part);
      continue;
    }
    const health = part.changes.filter(
      (change): change is Extract<HallChange, { change: "data-hall-health" }> =>
        change.change === "data-hall-health",
    );
    if (health.length > 0) {
      parts.push({
        kind: "hall",
        dataHall: part.dataHall,
        changes: health,
        associations: { added: [], removed: [] },
      });
    }
  }
  return { connectionId: update.connectionId, parts };
}
