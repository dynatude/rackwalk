import { describe, expect, it } from "vitest";
import { type BlockId, zoneBlockId } from "../geometry/blocks.js";
import type { FaceTextAlign, TextMeasure } from "../geometry/face-layout.js";
import { DEFAULT_GEOMETRY_OPTIONS, type HallGeometry } from "../geometry/place-hall.js";
import { rect } from "../geometry/vec.js";
import {
  BLOCK_NAME_EM,
  blockMarkLayout,
  fitName,
  NAME_MIN_WIDTH_SCALE,
  RACK_TOP_NAME_EM,
  rackTopColours,
  rackTopLayout,
} from "./block-marks.js";
import type { BlockTint } from "./block-tint.js";
import { REGIONAL_BLOCK_TINT } from "./block-tint.js";
import { NO_AVAILABILITY_ZONE_TEXT } from "./static-hall.js";

// Every code point is 0.5 em wide, centred on the origin.
const measure: TextMeasure = {
  extent(text: string, em: number, _align: FaceTextAlign) {
    const w = Array.from(text).length * 0.5 * em;
    return { left: -w / 2, right: w / 2 };
  },
  boundWidth: (n, em) => n * 0.5 * em,
};

describe("fitName", () => {
  it("keeps a name that fits", () => {
    expect(fitName(2, 2.2, 0.3)).toEqual({ em: 0.3, widthScale: 1 });
  });
  it("narrows the letters down to the minimum", () => {
    const fit = fitName(2.6, 2.2, 0.3);
    expect(fit.em).toBe(0.3);
    expect(fit.widthScale).toBeCloseTo(2.2 / 2.6);
  });
  it("shrinks the em height below the minimum width scale", () => {
    const fit = fitName(5, 2.2, 0.3);
    expect(fit.widthScale).toBe(NAME_MIN_WIDTH_SCALE);
    expect(fit.em * (5 / 0.3) * fit.widthScale).toBeCloseTo(2.2);
  });
});

describe("blockMarkLayout", () => {
  const a = DEFAULT_GEOMETRY_OPTIONS.aisleWidth;
  const outline = rect(a / 2, 10, 40, 30);
  const id = zoneBlockId("az1");
  const geometry = {
    options: DEFAULT_GEOMETRY_OPTIONS,
    blocks: [
      {
        id,
        kind: "zone",
        availabilityZone: "az1",
        zoneLabel: "az1",
        rows: [],
        index: 0,
        near: [],
        far: [],
        rowsSpan: rect(0, 10 + a / 2, 40 + a / 2, 30 - a / 2),
        band: rect(0, 0, 40 + a / 2, 40),
        outline,
        crossEntries: [
          { x: 20, z: outline.minZ },
          { x: 20, z: outline.maxZ },
        ],
      },
      {
        id: "regional" as BlockId,
        kind: "regional",
        availabilityZone: null,
        zoneLabel: "No Availability Zone",
        rows: [],
        index: 1,
        near: [],
        far: [],
        rowsSpan: outline,
        band: outline,
        outline,
        crossEntries: [
          { x: 20, z: outline.minZ },
          { x: 20, z: outline.maxZ },
        ],
      },
    ],
  } as unknown as Pick<HallGeometry, "blocks" | "options">;
  const tint: BlockTint = { outline: "#111111", rackTop: "#222222", name: "#333333" };
  const tints = new Map<BlockId, BlockTint>([[id, tint]]);
  const layout = blockMarkLayout(geometry, tints, measure);

  it("lays four strips on the edges of the outline, the cross-hall ones closing the corners", () => {
    expect(layout.strips).toHaveLength(4);
    const [near, far, left, right] = layout.strips;
    expect(near?.rect).toEqual(rect(outline.minX - 0.05, 9.95, 40.05, 10.05));
    expect(far?.rect.minZ).toBeCloseTo(29.95);
    expect(left?.rect).toEqual(rect(outline.minX - 0.05, 10.05, outline.minX + 0.05, 29.95));
    expect(right?.rect.maxX).toBeCloseTo(40.05);
    expect(layout.strips.every((s) => s.colour === tint.outline)).toBe(true);
  });

  it("places the three names in Bold in the name tone", () => {
    expect(layout.names.map((n) => n.place)).toEqual(["cross", "near-wall", "far-wall"]);
    const [cross, nearWall, farWall] = layout.names.map((n) => n.label);
    for (const label of [cross, nearWall, farWall]) {
      expect(label?.weight).toBe("bold");
      expect(label?.color).toBe(tint.name);
      expect(label?.text).toBe("az1");
      expect(label?.frame.normal).toEqual({ x: 0, y: 1, z: 0 });
    }
    expect(cross?.height).toBe(BLOCK_NAME_EM);
    expect(cross?.frame.center.x).toBe(20);
    expect(cross?.frame.center.z).toBeCloseTo(10 + a + BLOCK_NAME_EM / 2);
    expect(cross?.frame.up).toEqual({ x: 0, y: 0, z: 1 });
    expect(nearWall?.frame.center.x).toBeCloseTo(outline.minX + 0.15 + BLOCK_NAME_EM / 2);
    expect(nearWall?.frame.center.z).toBe(20);
    expect(nearWall?.frame.up).toEqual({ x: -1, y: 0, z: 0 });
    expect(farWall?.frame.center.x).toBeCloseTo(40 - 0.15 - BLOCK_NAME_EM / 2);
    expect(farWall?.frame.up).toEqual({ x: 1, y: 0, z: 0 });
  });

  it("names the Regional_Block with the no-zone text and fits it to the cross aisle", () => {
    const regional = blockMarkLayout(geometry, new Map([["regional" as BlockId, tint]]), measure)
      .names[0]?.label;
    expect(regional?.text).toBe(NO_AVAILABILITY_ZONE_TEXT);
    // 20 code points × 0.15 m = 3 m in a place of 2.4 − 0.2 m.
    expect(regional?.widthScale).toBeCloseTo(2.2 / 3);
  });
});

describe("rackTopLayout and rackTopColours", () => {
  const hall = "hall-1" as HallGeometry["dataHallId"];
  const block = "regional" as BlockId;
  type Rows = HallGeometry["rows"];
  type Racks = HallGeometry["racks"];
  const row = (id: string, racks: string[], minX: number, maxX: number) =>
    [
      `${hall}/${id}`,
      {
        id: `${hall}/${id}`,
        availabilityZone: null,
        zoneLabel: NO_AVAILABILITY_ZONE_TEXT,
        block,
        racks,
        // One Row band, the 1.0 m Rack depth deep (hall-polish design choice 39).
        footprint: rect(minX, 4, maxX, 5),
      },
    ] as const;
  const rows = new Map([
    row("row-7", ["r1", "r2", "r3", "r4"], 2, 4.4),
    row("row-8", [], 2, 2),
    row("row-9", ["r5"], 2, 2.6),
  ]) as unknown as Rows;
  const tints = new Map([[block, REGIONAL_BLOCK_TINT]]);
  const geometry = { dataHallId: hall, rows };

  it("gives two texts per Row with Racks, up toward the centre line, and none without", () => {
    const texts = rackTopLayout(geometry, tints, measure);
    const row7 = texts.filter((t) => t.row === `${hall}/row-7`);
    expect(texts.filter((t) => t.row === `${hall}/row-8`)).toEqual([]);
    expect(row7.map((t) => t.label.text)).toEqual([
      `row-7 · ${NO_AVAILABILITY_ZONE_TEXT}`,
      `row-7 · ${NO_AVAILABILITY_ZONE_TEXT}`,
    ]);
    const [low, high] = row7;
    expect(low?.label.frame.center.x).toBeCloseTo(3.2);
    expect(low?.label.frame.center.y).toBe(2);
    // Each text centres in its 0.3 m strip, 0.35 m from the centre line at z = 4.5.
    expect(low?.label.frame.center.z).toBeCloseTo(4.15);
    expect(low?.label.frame.up).toEqual({ x: 0, y: 0, z: 1 });
    expect(high?.label.frame.center.z).toBeCloseTo(4.85);
    expect(high?.label.frame.up).toEqual({ x: 0, y: 0, z: -1 });
    expect(low?.label.color).toBe(REGIONAL_BLOCK_TINT.name);
    expect(low?.label.weight).toBe("bold");
  });

  it("narrows a Row of one Rack to the minimum width scale and lowers its em height", () => {
    const [one] = rackTopLayout(geometry, tints, measure).filter((t) => t.row === `${hall}/row-9`);
    expect(one?.label.widthScale).toBe(NAME_MIN_WIDTH_SCALE);
    expect(one?.label.height).toBeLessThan(RACK_TOP_NAME_EM);
  });

  it("colours each Rack with the rackTop tone of its Row's block", () => {
    const racks = new Map([["r1", { id: "r1", row: `${hall}/row-7` }]]) as unknown as Racks;
    expect(rackTopColours({ racks, rows }, tints).get("r1" as never)).toBe(
      REGIONAL_BLOCK_TINT.rackTop,
    );
  });
});
