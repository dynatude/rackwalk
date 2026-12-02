// The Middle_Out_Order (hall-polish Req 24.1; design choice 24; decisions.md item 12, option B).
// Pure function, no I/O.
//
// For a Rack of N Rack_Slots and Equipment of height h Rack_Slots, the possible first Rack_Slots
// s run from 1 to N − h + 1. They are ordered by the distance between the middle of the run,
// s + (h − 1) / 2, and the middle of the Rack, (N + 1) / 2, nearest first, and the higher run
// comes first between two runs at the same distance. For N = 40 and h = 1 the order is
// 21, 20, 22, 19, 23, and so on.
//
// The distance is compared doubled, |2s + h − 1 − (N + 1)|, so the comparison stays in integers.
//
// Choices where the requirements are silent:
// - Equipment taller than the Rack has no possible first Rack_Slot, so the order is empty.
// - A slot count or height that is not a positive integer is a programming error and throws a
//   RangeError.

export function middleOutOrder(slotCount: number, height: number): number[] {
  if (!Number.isInteger(slotCount) || slotCount < 1) {
    throw new RangeError(`slotCount must be a positive integer, got ${slotCount}`);
  }
  if (!Number.isInteger(height) || height < 1) {
    throw new RangeError(`height must be a positive integer, got ${height}`);
  }
  const lastFirst = slotCount - height + 1;
  const starts: number[] = [];
  for (let s = 1; s <= lastFirst; s++) starts.push(s);
  const doubledDistance = (s: number): number => Math.abs(2 * s + height - 2 - slotCount);
  return starts.sort((a, b) => doubledDistance(a) - doubledDistance(b) || b - a);
}
