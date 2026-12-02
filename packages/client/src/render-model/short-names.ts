// Short_Rack_Name and Short_Row_Name (hall-polish glossary): the part of a Rack or Row
// identifier after the identifier of its Data_Hall and the separator that follows it, or the
// whole identifier where it does not begin with the Data_Hall identifier and a separator.
import type { DataHallId, RackId, RowId } from "@rackwalk/contract";

/** The separator that the Layout_Mapper puts between the Data_Hall identifier and the rest. */
const SEPARATOR = "/";

function shortName(id: string, dataHallId: DataHallId): string {
  const prefix = `${dataHallId}${SEPARATOR}`;
  if (id.startsWith(prefix) && id.length > prefix.length) {
    return id.slice(prefix.length);
  }
  return id;
}

/** The Short_Rack_Name of `rackId`, such as `row-2/rack-12`. */
export function shortRackName(rackId: RackId, dataHallId: DataHallId): string {
  return shortName(rackId, dataHallId);
}

/** The Short_Row_Name of `rowId`, such as `row-2`. */
export function shortRowName(rowId: RowId, dataHallId: DataHallId): string {
  return shortName(rowId, dataHallId);
}
