// The Off_Screen_Cues (hall-polish tasks.md, task 20.3; design choice 14; Requirement 13,
// criteria 1 to 5 and 11), drawn over the Hall_View from the cues of `navigation/off-screen.ts`.
//
// - Each cue sits at the edge of the Hall_View toward its items: its sector (0 ahead, 90 right,
//   180 behind, 270 left) is read as a direction around the centre of the view, with ahead at the
//   top, and the cue's centre lies where that direction meets the edge, inset by the cue's size.
//   Cues of one sector stack inward from the edge (`cueLayout`).
// - A cue that would cover a control of the Overlay_Panels (`avoid`, in Hall_View pixels) or
//   another cue slides along its edge to the nearest clear place (criterion 4).
// - The `selected` cue shows the Selected_Item's name and distance in metres (criterion 1). A
//   `sector` cue shows the count of its Associated_Items or group members (criterion 2) and, as a
//   part of its own, the count of its Critical Equipment items (criterion 3). The Critical part is
//   drawn with a thick dashed border, a warning sign, and the word "Critical", so it differs from
//   the solid borders of the other cues without colour.
// - Activating a cue, or one of its parts, faces the nearest item of that cue or part as the
//   Go_To_Control does (criterion 5; `onActivate`, which `bootstrap.ts` records in the
//   Viewpoint_History as an `off-screen-cue` move).
// - Nothing moves: the cues have no transition or animation, under reduced motion or not
//   (criterion 11).
//
// The cues sit inside the Hall_View focus region, beside the canvas. They take no keyboard focus
// (`tabIndex` -1, and a pointer press keeps the focus where it is), so the Tab order and the keys
// of the Hall_View stay unchanged; the Go_To_Controls of the Association_Panel and the
// Next_Issue_Control reach the same items from the keyboard.
import type { ReadonlySignal } from "@preact/signals";
import type { ItemKey } from "@rackwalk/contract";
import type { CSSProperties, JSX } from "preact";
import type { OffScreenCue } from "../navigation/off-screen.js";
import type { ViewportSize } from "../panels/placement.js";
import { textStyle } from "./styles.js";

/** A rectangle in Hall_View pixels, from the top left of the canvas. */
export interface ScreenRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** The size of each cue, in CSS pixels. */
export const CUE_WIDTH = 184;
export const CUE_HEIGHT = 48;
/** The space between a cue and the edge of the Hall_View, and between two cues. */
export const CUE_MARGIN = 8;
/** The step by which a cue slides along its edge to clear a control. */
const SLIDE_STEP = 4;

/** One placed cue: its top left corner in Hall_View pixels. */
export interface CuePlacement {
  cue: OffScreenCue;
  left: number;
  top: number;
}

/** The rectangle of a cue placed at `left`, `top`. */
export function cueRect(left: number, top: number): ScreenRect {
  return { left, top, right: left + CUE_WIDTH, bottom: top + CUE_HEIGHT };
}

function overlaps(a: ScreenRect, b: ScreenRect): boolean {
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/**
 * Where each cue goes (see the file header): at the edge toward its sector, stacked inward within
 * a sector, and slid along the edge clear of `avoid` and of the cues placed before it. A cue that
 * finds no clear place keeps the place at its edge.
 */
export function cueLayout(
  cues: readonly OffScreenCue[],
  viewport: ViewportSize,
  avoid: readonly ScreenRect[] = [],
): CuePlacement[] {
  const { width, height } = viewport;
  const halfW = Math.max(0, width / 2 - CUE_MARGIN - CUE_WIDTH / 2);
  const halfH = Math.max(0, height / 2 - CUE_MARGIN - CUE_HEIGHT / 2);
  const maxLeft = Math.max(CUE_MARGIN, width - CUE_MARGIN - CUE_WIDTH);
  const maxTop = Math.max(CUE_MARGIN, height - CUE_MARGIN - CUE_HEIGHT);
  const placed: CuePlacement[] = [];
  const taken: ScreenRect[] = [...avoid];
  const perSector = new Map<number, number>();

  for (const cue of cues) {
    const angle = (cue.sectorDeg * Math.PI) / 180;
    const dx = Math.sin(angle);
    const dy = -Math.cos(angle);
    const tx = Math.abs(dx) < 1e-9 ? Number.POSITIVE_INFINITY : halfW / Math.abs(dx);
    const ty = Math.abs(dy) < 1e-9 ? Number.POSITIVE_INFINITY : halfH / Math.abs(dy);
    const t = Math.min(tx, ty);
    // Cues of one sector stack inward, each one cue size further from the edge.
    const index = perSector.get(cue.sectorDeg) ?? 0;
    perSector.set(cue.sectorDeg, index + 1);
    const sx =
      Math.abs(dx) < 1e-9 ? Number.POSITIVE_INFINITY : (CUE_WIDTH + CUE_MARGIN) / Math.abs(dx);
    const sy =
      Math.abs(dy) < 1e-9 ? Number.POSITIVE_INFINITY : (CUE_HEIGHT + CUE_MARGIN) / Math.abs(dy);
    const reach = Math.max(0, t - index * Math.min(sx, sy));
    const cx = width / 2 + dx * reach;
    const cy = height / 2 + dy * reach;
    const left0 = clamp(cx - CUE_WIDTH / 2, CUE_MARGIN, maxLeft);
    const top0 = clamp(cy - CUE_HEIGHT / 2, CUE_MARGIN, maxTop);
    // On the top or the bottom edge a cue slides sideways; on the left or the right, up or down.
    const alongX = ty <= tx;
    const spot = clearSpot(left0, top0, alongX, alongX ? maxLeft : maxTop, taken);
    placed.push({ cue, left: spot.left, top: spot.top });
    taken.push(cueRect(spot.left, spot.top));
  }
  return placed;
}

/** The nearest place along the edge, from `left`, `top`, whose rectangle covers nothing taken. */
function clearSpot(
  left: number,
  top: number,
  alongX: boolean,
  max: number,
  taken: readonly ScreenRect[],
): { left: number; top: number } {
  const clear = (l: number, t: number): boolean =>
    !taken.some((rect) => overlaps(cueRect(l, t), rect));
  if (clear(left, top)) return { left, top };
  const start = alongX ? left : top;
  const reach = Math.max(start - CUE_MARGIN, max - start);
  for (let offset = SLIDE_STEP; offset <= reach; offset += SLIDE_STEP) {
    for (const v of [start - offset, start + offset]) {
      if (v < CUE_MARGIN || v > max) continue;
      const l = alongX ? v : left;
      const t = alongX ? top : v;
      if (clear(l, t)) return { left: l, top: t };
    }
  }
  return { left, top };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi);
}

/** A distance in metres, to 0.1 m below 10 m and to the metre above. */
export function distanceText(metres: number): string {
  return metres < 10 ? `${metres.toFixed(1)} m` : `${Math.round(metres)} m`;
}

export interface OffScreenCuesProps {
  cues: ReadonlySignal<readonly OffScreenCue[]>;
  viewport: ReadonlySignal<ViewportSize>;
  /** The controls of the Overlay_Panels over the Hall_View, in Hall_View pixels; absent: none. */
  avoid?: () => readonly ScreenRect[];
  /** Faces the item as the Go_To_Control does (criterion 5). */
  onActivate(key: ItemKey): void;
}

/** The Off_Screen_Cues of the current camera pose; see the file header. */
export function OffScreenCues({
  cues,
  viewport,
  avoid,
  onActivate,
}: OffScreenCuesProps): JSX.Element | null {
  const list = cues.value;
  const size = viewport.value;
  if (list.length === 0 || size.width <= 0 || size.height <= 0) return null;
  const placements = cueLayout(list, size, avoid?.() ?? []);
  return (
    <div class="rw-off-screen-cues" style={LAYER}>
      {placements.map(({ cue, left, top }) => (
        <Cue
          key={`${cue.kind}-${cue.sectorDeg}`}
          cue={cue}
          left={left}
          top={top}
          onActivate={onActivate}
        />
      ))}
    </div>
  );
}

interface CueProps {
  cue: OffScreenCue;
  left: number;
  top: number;
  onActivate(key: ItemKey): void;
}

/** Keeps the keyboard focus where it is when a cue is pressed with the pointer. */
const keepFocus = (event: MouseEvent): void => event.preventDefault();

function Cue({ cue, left, top, onActivate }: CueProps): JSX.Element {
  const arrow = (
    <span aria-hidden="true" style={{ ...ARROW, transform: `rotate(${cue.sectorDeg}deg)` }}>
      ↑
    </span>
  );
  const box: CSSProperties = { ...BOX, left: `${left}px`, top: `${top}px` };
  if (cue.kind === "selected") {
    const distance = distanceText(cue.distanceM);
    return (
      <div class="rw-off-screen-cue" data-cue="selected" style={box}>
        <button
          type="button"
          tabIndex={-1}
          aria-label={`Go to the selected item ${cue.label}, ${distance} away`}
          title={`${cue.label}, ${distance}`}
          style={{ ...PART, ...SELECTED_PART }}
          onMouseDown={keepFocus}
          onClick={() => onActivate(cue.nearestKey)}
        >
          {arrow}
          <span style={TEXT}>
            <span style={LABEL}>{cue.label}</span>
            <span>{distance}</span>
          </span>
        </button>
      </div>
    );
  }
  const associatedKey = cue.associatedCount > 0 ? cue.nearestAssociatedKey : undefined;
  const criticalKey = cue.criticalCount > 0 ? cue.nearestCriticalKey : undefined;
  return (
    <div class="rw-off-screen-cue" data-cue="sector" style={box}>
      <button
        type="button"
        tabIndex={-1}
        aria-label={
          associatedKey === undefined
            ? "Go to the nearest item in this direction"
            : `Go to the nearest of ${cue.associatedCount} associated items in this direction`
        }
        style={{ ...PART, ...ASSOCIATED_PART }}
        onMouseDown={keepFocus}
        onClick={() => onActivate(associatedKey ?? cue.nearestKey)}
      >
        {arrow}
        {associatedKey !== undefined && (
          <span style={TEXT}>
            <span>{cue.associatedCount}</span>
            <span>associated</span>
          </span>
        )}
      </button>
      {criticalKey !== undefined && (
        <button
          type="button"
          tabIndex={-1}
          data-part="critical"
          aria-label={`Go to the nearest of ${cue.criticalCount} Critical items in this direction`}
          style={{ ...PART, ...CRITICAL_PART }}
          onMouseDown={keepFocus}
          onClick={() => onActivate(criticalKey)}
        >
          <span aria-hidden="true">⚠</span>
          <span style={TEXT}>
            <span>{cue.criticalCount}</span>
            <span>Critical</span>
          </span>
        </button>
      )}
    </div>
  );
}

/** The tooltip palette, swapped for the increased-contrast one under `prefers-contrast: more`. */
const cueText = textStyle("tooltip-text");

const LAYER: CSSProperties = {
  position: "absolute",
  inset: "0",
  pointerEvents: "none",
  overflow: "hidden",
  zIndex: 5,
};
const BOX: CSSProperties = {
  position: "absolute",
  display: "flex",
  gap: "4px",
  width: `${CUE_WIDTH}px`,
  height: `${CUE_HEIGHT}px`,
  boxSizing: "border-box",
  pointerEvents: "none",
};
const PART: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
  minWidth: "0",
  height: "100%",
  boxSizing: "border-box",
  padding: "2px 8px",
  borderRadius: "4px",
  ...cueText,
  font: "13px/1.2 system-ui, sans-serif",
  textAlign: "left",
  cursor: "pointer",
  pointerEvents: "auto",
};
const SELECTED_PART: CSSProperties = { flex: "1 1 auto", border: "3px double" };
const ASSOCIATED_PART: CSSProperties = { flex: "1 1 auto", border: "2px solid" };
/** Differs without colour: a thick dashed border, the warning sign, the word, and bold text. */
const CRITICAL_PART: CSSProperties = {
  flex: "0 0 auto",
  border: "3px dashed",
  fontWeight: 700,
};
const ARROW: CSSProperties = { display: "inline-block", fontSize: "18px", fontWeight: 700 };
const TEXT: CSSProperties = { display: "flex", flexDirection: "column", minWidth: "0" };
const LABEL: CSSProperties = {
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontWeight: 600,
};
