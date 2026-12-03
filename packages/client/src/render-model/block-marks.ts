// The floor marks of the blocks: the outline strips and the floor names (hall-polish design
// choice 29; Requirement 28, criteria 1, 2, 4, 5, and 6). Pure: reads the placed geometry, the
// Block_Tints, and a text measure; imports neither `three` nor the DOM. The block-mark layer of
// `renderer/block-mark-layer.ts` draws what this module lays out.
//
// The strips: four per block, each `BLOCK_OUTLINE_WIDTH` wide and centred on one edge of
// `BlockPlacement.outline`. The two across the hall run from `outline.minX − 0.05` to
// `outline.maxX + 0.05`, so that the corners close; the two along the hall run between them.
//
// The names: three per block, each a Bold `TextLabel` lying on the floor (frame normal +y) at
// `BLOCK_NAME_EM`, in the block's `name` tone, with the block's Zone_Label, which is the
// statement `NO_AVAILABILITY_ZONE_TEXT` for the Regional_Block (Requirement 41, criteria 7 and 8):
// - cross: centred on the spine at the first of the `crossEntries`, the near edge of its em box at
//   `outline.minZ + a`, up +z and right −x; its place is the cross aisle's width;
// - near-wall: centred along the hall on the outline, the wall side of its em box 0.15 m inside
//   the outline's centre line at x = `outline.minX`, up −x and right −z;
// - far-wall: the mirror image at `outline.maxX`, up +x and right +z.
// Each name is fitted by `fitName` to its place less `NAME_END_MARGIN` at each end.

import type { RackId, RowId } from "@rackwalk/contract";
import type { BlockId } from "../geometry/blocks.js";
import type { TextMeasure } from "../geometry/face-layout.js";
import { type HallGeometry, RACK_DEPTH, RACK_HEIGHT, TRAY_WIDTH } from "../geometry/place-hall.js";
import type { Rect, Vec3 } from "../geometry/vec.js";
import { rect, vec3 } from "../geometry/vec.js";
import type { TextLabel } from "../renderer/glyph-layout.js";
import type { BlockTint } from "./block-tint.js";
import { shortRowName } from "./short-names.js";

/** The width of each outline strip, in metres (Requirement 28, criterion 2). */
export const BLOCK_OUTLINE_WIDTH = 0.1;
/** The em height of the floor names, in metres (Requirement 28, criterion 5). */
export const BLOCK_NAME_EM = 0.3;
/** The em height of the Rack-top texts, in metres (Requirement 28, criterion 12). */
export const RACK_TOP_NAME_EM = 0.28;
/** The margin left free at each end of a name's place, in metres (Requirement 28, criterion 6). */
export const NAME_END_MARGIN = 0.1;
/** The narrowest letters a fitted name takes (Requirement 28, criterion 6). */
export const NAME_MIN_WIDTH_SCALE = 0.6;
/** The gap between the outline's centre line and the wall side of an end-aisle name's em box. */
const END_NAME_INSET = BLOCK_OUTLINE_WIDTH / 2 + 0.1;

/** One outline strip on the floor, in the block's `outline` tone. */
export interface OutlineStrip {
  readonly block: BlockId;
  readonly rect: Rect;
  readonly colour: string;
}

/** One floor name of a block; its label lies on the floor (frame normal +y) in Bold. */
export interface BlockName {
  readonly block: BlockId;
  readonly place: "cross" | "near-wall" | "far-wall";
  readonly label: TextLabel;
}

export interface BlockMarkLayout {
  readonly strips: readonly OutlineStrip[];
  readonly names: readonly BlockName[];
}

/**
 * The fit rule (Requirement 28, criterion 6): a name of width `width` at em height `em`, in a
 * place whose length less the end margins is `available`. Where it fits, it keeps its size; where
 * narrowing its letters to no less than `NAME_MIN_WIDTH_SCALE` makes it fit, it narrows them;
 * otherwise the letters narrow to `NAME_MIN_WIDTH_SCALE` and the em height falls until it fits.
 */
export function fitName(
  width: number,
  available: number,
  em: number,
): { em: number; widthScale: number } {
  if (!(width > 0) || width <= available) return { em, widthScale: 1 };
  const s = Math.max(available, 0) / width;
  if (s >= NAME_MIN_WIDTH_SCALE) return { em, widthScale: s };
  return { em: (em * s) / NAME_MIN_WIDTH_SCALE, widthScale: NAME_MIN_WIDTH_SCALE };
}

/** The outline strips and floor names of every block of `geometry` that has a tint. */
export function blockMarkLayout(
  geometry: Pick<HallGeometry, "blocks" | "options">,
  tints: ReadonlyMap<BlockId, BlockTint>,
  measure: TextMeasure,
): BlockMarkLayout {
  const a = geometry.options.aisleWidth;
  const c = geometry.options.crossAisleWidth;
  const half = BLOCK_OUTLINE_WIDTH / 2;
  const normal = vec3(0, 1, 0);
  const strips: OutlineStrip[] = [];
  const names: BlockName[] = [];

  for (const block of geometry.blocks) {
    const tint = tints.get(block.id);
    if (tint === undefined) continue;
    const o = block.outline;
    const colour = tint.outline;
    strips.push(
      {
        block: block.id,
        colour,
        rect: rect(o.minX - half, o.minZ - half, o.maxX + half, o.minZ + half),
      },
      {
        block: block.id,
        colour,
        rect: rect(o.minX - half, o.maxZ - half, o.maxX + half, o.maxZ + half),
      },
      {
        block: block.id,
        colour,
        rect: rect(o.minX - half, o.minZ + half, o.minX + half, o.maxZ - half),
      },
      {
        block: block.id,
        colour,
        rect: rect(o.maxX - half, o.minZ + half, o.maxX + half, o.maxZ - half),
      },
    );

    const text = block.zoneLabel;
    const extent = measure.extent(text, BLOCK_NAME_EM, "center");
    const width = extent.right - extent.left;
    const fitted = (place: number) => fitName(width, place - 2 * NAME_END_MARGIN, BLOCK_NAME_EM);
    const label = (
      center: Vec3,
      right: Vec3,
      up: Vec3,
      fit: { em: number; widthScale: number },
    ): TextLabel => ({
      text,
      frame: { center, right, up, normal },
      height: fit.em,
      color: tint.name,
      align: "center",
      weight: "bold",
      widthScale: fit.widthScale,
    });

    const cross = fitted(c);
    const spineX = block.crossEntries[0].x;
    names.push({
      block: block.id,
      place: "cross",
      label: label(
        vec3(spineX, 0, o.minZ + a + cross.em / 2),
        vec3(-1, 0, 0),
        vec3(0, 0, 1),
        cross,
      ),
    });

    const end = fitted(o.maxZ - o.minZ);
    const midZ = (o.minZ + o.maxZ) / 2;
    names.push(
      {
        block: block.id,
        place: "near-wall",
        label: label(
          vec3(o.minX + END_NAME_INSET + end.em / 2, 0, midZ),
          vec3(0, 0, -1),
          vec3(-1, 0, 0),
          end,
        ),
      },
      {
        block: block.id,
        place: "far-wall",
        label: label(
          vec3(o.maxX - END_NAME_INSET - end.em / 2, 0, midZ),
          vec3(0, 0, 1),
          vec3(1, 0, 0),
          end,
        ),
      },
    );
  }
  return { strips, names };
}

// ---- The Rack tops of the Overhead_View (design choice 30; Requirement 28, criteria 11 to 14) ----

/**
 * The width of each Rack-top text strip, in metres: from the Cable_Tray's edge, `TRAY_WIDTH` / 2
 * from the Row's centre line, to the Rack's front or rear edge, `RACK_DEPTH` / 2 from it. With the
 * 1.0 m Rack this is 0.3 m, so a text at `RACK_TOP_NAME_EM` (0.28 m) leaves 10 mm at each edge
 * (Requirement 39, criterion 6; design choice 39).
 */
export const RACK_TOP_STRIP_WIDTH = RACK_DEPTH / 2 - TRAY_WIDTH / 2;
/**
 * The distance from a Row's centre line to the centre of each Rack-top text, in metres: the middle
 * of its strip, 0.35 m with the 1.0 m Rack.
 */
export const RACK_TOP_TEXT_OFFSET = TRAY_WIDTH / 2 + RACK_TOP_STRIP_WIDTH / 2;

/**
 * One Rack-top text of a Row; its label lies on the Rack tops (frame normal +y, centre at
 * `RACK_HEIGHT`) in Bold. `side` names the footprint edge on whose side of the centre line it lies;
 * its up vector points toward the centre line. The block-mark layer lifts it above the top face.
 */
export interface RackTopText {
  readonly row: RowId;
  readonly block: BlockId;
  readonly side: "minZ" | "maxZ";
  readonly label: TextLabel;
}

/** The `rackTop` tone of the block of each Rack's Row, for every Rack whose block has a tint. */
export function rackTopColours(
  geometry: Pick<HallGeometry, "racks" | "rows">,
  tints: ReadonlyMap<BlockId, BlockTint>,
): Map<RackId, string> {
  const colours = new Map<RackId, string>();
  for (const rack of geometry.racks.values()) {
    const row = geometry.rows.get(rack.row);
    const tint = row === undefined ? undefined : tints.get(row.block);
    if (tint !== undefined) colours.set(rack.id, tint.rackTop);
  }
  return colours;
}

/**
 * The two Rack-top texts of each Row that holds Racks and whose block has a tint: the Short_Row_Name
 * and the Zone_Label of the Row, centred along the Row on the footprint, `RACK_TOP_TEXT_OFFSET` from the Row's
 * centre line on each side, fitted by `fitName` to the footprint's length less `NAME_END_MARGIN`
 * at each end. A Row without Racks gets none.
 */
export function rackTopLayout(
  geometry: Pick<HallGeometry, "rows" | "dataHallId">,
  tints: ReadonlyMap<BlockId, BlockTint>,
  measure: TextMeasure,
): RackTopText[] {
  const normal = vec3(0, 1, 0);
  const texts: RackTopText[] = [];
  for (const row of geometry.rows.values()) {
    if (row.racks.length === 0) continue;
    const tint = tints.get(row.block);
    if (tint === undefined) continue;
    const f = row.footprint;
    const text = `${shortRowName(row.id, geometry.dataHallId)} · ${row.zoneLabel}`;
    const extent = measure.extent(text, RACK_TOP_NAME_EM, "center");
    const fit = fitName(
      extent.right - extent.left,
      f.maxX - f.minX - 2 * NAME_END_MARGIN,
      RACK_TOP_NAME_EM,
    );
    const midX = (f.minX + f.maxX) / 2;
    const midZ = (f.minZ + f.maxZ) / 2;
    const label = (z: number, up: Vec3, right: Vec3): TextLabel => ({
      text,
      frame: { center: vec3(midX, RACK_HEIGHT, z), right, up, normal },
      height: fit.em,
      color: tint.name,
      align: "center",
      weight: "bold",
      widthScale: fit.widthScale,
    });
    texts.push(
      {
        row: row.id,
        block: row.block,
        side: "minZ",
        label: label(midZ - RACK_TOP_TEXT_OFFSET, vec3(0, 0, 1), vec3(-1, 0, 0)),
      },
      {
        row: row.id,
        block: row.block,
        side: "maxZ",
        label: label(midZ + RACK_TOP_TEXT_OFFSET, vec3(0, 0, -1), vec3(1, 0, 0)),
      },
    );
  }
  return texts;
}
