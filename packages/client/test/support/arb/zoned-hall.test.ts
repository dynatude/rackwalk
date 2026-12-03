// Self-checks of `arbZonedDataHall` (hall-polish tasks.md, task 38.5): the Layouts are well
// formed, every Row fits Racks_Per_Row, and the draws reach the cases the zone-block
// properties need (wrapping pools, the Regional_Block, interleaved blocks, empty and full Rows,
// short and long zone names).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  arbZonedDataHall,
  arbZoneName,
  MAX_ZONE_POOL,
  ZONE_NAME_MAX_LENGTH,
} from "./zoned-hall.js";

describe("arbZonedDataHall", () => {
  it("draws well-formed Layouts whose Rows fit Racks_Per_Row", () => {
    fc.assert(
      fc.property(arbZonedDataHall(), ({ dataHall, racksPerRow }) => {
        expect(Number.isInteger(racksPerRow)).toBe(true);
        expect(racksPerRow).toBeGreaterThanOrEqual(1);
        expect(racksPerRow).toBeLessThanOrEqual(50);
        const positions = dataHall.rows.map((r) => r.position);
        expect(new Set(positions).size).toBe(positions.length);
        expect(new Set(dataHall.rows.map((r) => r.id)).size).toBe(dataHall.rows.length);
        const zones = new Set(dataHall.rows.map((r) => r.availabilityZone));
        zones.delete(null);
        expect(zones.size).toBeLessThanOrEqual(MAX_ZONE_POOL);
        for (const row of dataHall.rows) {
          expect(Number.isInteger(row.position) && row.position >= 1).toBe(true);
          expect(row.racks.length).toBeLessThanOrEqual(racksPerRow);
          row.racks.forEach((rack, k) => {
            expect(rack.position).toBe(k + 1);
            for (const p of rack.placements) {
              expect(p.firstSlot + p.slotSpan - 1).toBeLessThanOrEqual(rack.slotCount);
            }
          });
        }
      }),
      { numRuns: 100 },
    );
  });

  it("reaches the cases of the zone-block properties", () => {
    const samples = fc.sample(arbZonedDataHall(), { numRuns: 400, seed: 38 });
    const zoneCounts = samples.map(
      ({ dataHall }) =>
        new Set(dataHall.rows.flatMap((r) => (r.availabilityZone ? [r.availabilityZone] : [])))
          .size,
    );
    expect(Math.max(...zoneCounts)).toBeGreaterThan(12);
    const rows = samples.flatMap((s) => s.dataHall.rows.map((row) => ({ row, s })));
    expect(rows.some(({ row }) => row.availabilityZone === null)).toBe(true);
    expect(rows.some(({ row }) => row.racks.length === 0)).toBe(true);
    expect(
      rows.some(({ row, s }) => row.racks.length === s.racksPerRow && s.racksPerRow > 20),
    ).toBe(true);
    const interleaved = samples.some(({ dataHall }) => {
      const byPos = [...dataHall.rows].sort((a, b) => a.position - b.position);
      const seen = new Set<string | null>();
      let last: string | null | undefined;
      for (const row of byPos) {
        if (row.availabilityZone !== last && seen.has(row.availabilityZone)) return true;
        seen.add(row.availabilityZone);
        last = row.availabilityZone;
      }
      return false;
    });
    expect(interleaved).toBe(true);
  });

  it("draws zone names of 1 to 40 characters in the provider forms", () => {
    const names = fc.sample(arbZoneName(), { numRuns: 500, seed: 5 });
    for (const n of names) {
      expect(n.length).toBeGreaterThanOrEqual(1);
      expect(n.length).toBeLessThanOrEqual(ZONE_NAME_MAX_LENGTH);
    }
    expect(names).toContain("regional");
    expect(names.some((n) => /-az\d+$/.test(n))).toBe(true);
    expect(names.some((n) => /^[a-z]{2}-[a-z]+-\d[a-f]$/.test(n))).toBe(true);
    expect(names.some((n) => n.length >= 36)).toBe(true);
    expect(names.some((n) => n.length === 1)).toBe(true);
  });
});
