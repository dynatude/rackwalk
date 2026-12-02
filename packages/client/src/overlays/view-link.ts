// The View_Link codec (hall-polish design choice 19; Req 18.1, 18.2, 18.7, 18.8, 18.9).
//
// A View_Link is a set of query parameters of the page address: the Data_Hall identifier, the
// camera pose (position in centimetres, heading and pitch in tenths of a degree), and the key of
// the Selected_Item or Selected_Group_Entity. The parameters live in the query only, never in the
// fragment, because `GET /auth/sign-in?returnTo=` keeps the path and the query and drops the
// fragment (decisions item 31). The names are chosen here and none is `bench`, which starts the
// bench mode, or `hall`, which the bench mode reads. Every other parameter is kept as it is.
//
// Pure: no DOM, no `three`. The decoded values are data only; the caller looks the keys up in the
// displayed state and writes no parameter into the page as markup (Req 18.11).
import type { DataHallId, ItemKey } from "@rackwalk/contract";
import { RETURN_TO_MAX_LENGTH } from "../access/sign-in-redirect.js";
import type { Pose } from "../geometry/place-hall.js";

/** The query parameter names of a View_Link. */
export const VIEW_LINK_PARAMETERS = {
  dataHall: "dataHall",
  /** `x,y,z` in whole centimetres. */
  position: "pos",
  /** Whole tenths of a degree. */
  heading: "heading",
  /** Whole tenths of a degree. */
  pitch: "pitch",
  /** The key of the Selected_Item or the Selected_Group_Entity. */
  selection: "select",
} as const;

export type ViewLinkParameter = (typeof VIEW_LINK_PARAMETERS)[keyof typeof VIEW_LINK_PARAMETERS];

const PARAMETER_NAMES: readonly ViewLinkParameter[] = Object.values(VIEW_LINK_PARAMETERS);

export interface ViewLinkState {
  dataHall: DataHallId;
  pose: Pose;
  /** The key of the Selected_Item or the Selected_Group_Entity, where one is selected. */
  selection?: ItemKey;
}

export interface DecodedViewLink {
  /**
   * The well-formed parameters. `pose` is present when the position is well formed; a heading or
   * pitch that is absent or malformed reads as 0 there.
   */
  state: Partial<ViewLinkState>;
  /** The names of the View_Link parameters that are present but malformed, in the order of `VIEW_LINK_PARAMETERS`. */
  ignored: ViewLinkParameter[];
}

const DEGREE_TENTHS_PER_RADIAN = 1800 / Math.PI;
const CENTIMETRES_PER_METRE = 100;
/** An optional minus sign and 1 to 9 digits: well within the safe integers. */
const WHOLE_NUMBER = /^-?\d{1,9}$/;

/**
 * The longest query, with its leading `?`, that keeps a View_Link on `pathname` within
 * `RETURN_TO_MAX_LENGTH` (Req 18.8). The `maxLength` to pass to `encodeViewLink`.
 */
export function viewLinkQueryBudget(pathname: string): number {
  return RETURN_TO_MAX_LENGTH - pathname.length;
}

/**
 * `current` with the View_Link parameters of `state` in place of any earlier ones, and every other
 * parameter unchanged (Req 18.1, 18.2). The selection key is left out where `?` and the query would
 * be longer than `maxLength` (Req 18.8). Does not change `current`.
 */
export function encodeViewLink(
  current: URLSearchParams,
  state: ViewLinkState,
  maxLength: number,
): URLSearchParams {
  const params = new URLSearchParams(current);
  for (const name of PARAMETER_NAMES) params.delete(name);
  const { position, heading, pitch } = state.pose;
  params.append(VIEW_LINK_PARAMETERS.dataHall, state.dataHall);
  params.append(
    VIEW_LINK_PARAMETERS.position,
    [position.x, position.y, position.z].map(toCentimetres).join(","),
  );
  params.append(VIEW_LINK_PARAMETERS.heading, toDegreeTenths(heading));
  params.append(VIEW_LINK_PARAMETERS.pitch, toDegreeTenths(pitch));
  if (state.selection !== undefined) {
    const withSelection = new URLSearchParams(params);
    withSelection.append(VIEW_LINK_PARAMETERS.selection, state.selection);
    if (`?${withSelection.toString()}`.length <= maxLength) return withSelection;
  }
  return params;
}

/**
 * The View_Link parameters of `params`. A parameter that is present but malformed is left out of
 * `state` and named in `ignored`, so the caller can apply the others and name it (Req 18.7). Where
 * a parameter appears more than once, the first counts.
 */
export function decodeViewLink(params: URLSearchParams): DecodedViewLink {
  const state: Partial<ViewLinkState> = {};
  const ignored: ViewLinkParameter[] = [];

  const dataHall = params.get(VIEW_LINK_PARAMETERS.dataHall);
  if (dataHall !== null) {
    if (dataHall === "") ignored.push(VIEW_LINK_PARAMETERS.dataHall);
    // A key of the page address; the caller looks it up in the displayed state (Req 18.5, 18.11).
    else state.dataHall = dataHall as DataHallId;
  }

  const position = readPosition(params.get(VIEW_LINK_PARAMETERS.position));
  if (position === "malformed") ignored.push(VIEW_LINK_PARAMETERS.position);

  const heading = readDegreeTenths(params.get(VIEW_LINK_PARAMETERS.heading));
  if (heading === "malformed") ignored.push(VIEW_LINK_PARAMETERS.heading);

  const pitch = readDegreeTenths(params.get(VIEW_LINK_PARAMETERS.pitch));
  if (pitch === "malformed") ignored.push(VIEW_LINK_PARAMETERS.pitch);

  if (position !== "malformed" && position !== undefined) {
    state.pose = {
      position,
      heading: typeof heading === "number" ? heading : 0,
      pitch: typeof pitch === "number" ? pitch : 0,
    };
  }

  const selection = params.get(VIEW_LINK_PARAMETERS.selection);
  if (selection !== null) {
    if (selection === "") ignored.push(VIEW_LINK_PARAMETERS.selection);
    // A key of the page address; the caller looks it up in the displayed state (Req 18.6, 18.11).
    else state.selection = selection as ItemKey;
  }

  return { state, ignored };
}

function toCentimetres(metres: number): string {
  return String(Math.round(metres * CENTIMETRES_PER_METRE) || 0);
}

function toDegreeTenths(radians: number): string {
  return String(Math.round(radians * DEGREE_TENTHS_PER_RADIAN) || 0);
}

function readPosition(value: string | null): Pose["position"] | "malformed" | undefined {
  if (value === null) return undefined;
  const parts = value.split(",");
  if (parts.length !== 3 || !parts.every((part) => WHOLE_NUMBER.test(part))) return "malformed";
  const [x, y, z] = parts.map((part) => Number(part) / CENTIMETRES_PER_METRE) as [
    number,
    number,
    number,
  ];
  return { x, y, z };
}

function readDegreeTenths(value: string | null): number | "malformed" | undefined {
  if (value === null) return undefined;
  if (!WHOLE_NUMBER.test(value)) return "malformed";
  return Number(value) / DEGREE_TENTHS_PER_RADIAN;
}
