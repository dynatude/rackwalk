// The Zone_Label (hall-polish Requirement 41; design choice 45; decisions items 68 and 105).
//
// Pure: no I/O, no DOM, no Three.js. The Zone_Label is the name that signs and overlays show for
// an Availability_Zone, ahead of the Short_Row_Name. An Azure zone is named by digits only ("2"),
// which says nothing without its Region, so such a zone reads "westeurope zone 2"; every other
// zone name ("us-east-1a") already carries its Region and stays as it is (criterion 1). A Row
// that holds no Availability_Zone shows the statement of hall-view Requirement 1, criterion 3
// instead (criterion 8). Identifiers, Short_Row_Names, Short_Rack_Names, Rack labels, search, the
// stored Layout, and Layout_Definition files never use the Zone_Label (criterion 9).
//
// `breakZoneLabel` fits a Zone_Label to a Row sign (criteria 2 and 3) and `fitAisleZoneLabel` to
// an aisle sign (criterion 5). Both take the width available for text, that is the plate width
// less the 20-millimetre margin at each side, and a `TextMeasure` of the face the line is drawn in.

import type { TextMeasure } from "./static-hall.js";

/**
 * The statement shown for a Row that holds no Availability_Zone (hall-view Requirement 1,
 * criterion 3), equal to `NO_AVAILABILITY_ZONE_TEXT` of `static-hall.ts`.
 */
export const NO_AVAILABILITY_ZONE_STATEMENT = "No Availability Zone";

/** The em height of a one-line Zone_Label on a Row sign (Requirement 41, criterion 2). */
export const ROW_SIGN_ZONE_LABEL_EM_HEIGHT = 0.15;
/** The largest em height of each line of a two-line Zone_Label on a Row sign (criterion 2). */
export const ROW_SIGN_ZONE_LABEL_LINE_MAX_EM_HEIGHT = 0.12;
/** The smallest em height of each line of a two-line Zone_Label on a Row sign (criteria 2, 3). */
export const ROW_SIGN_ZONE_LABEL_LINE_MIN_EM_HEIGHT = 0.09;
/** The em height of the Zone_Label on an aisle sign (Requirement 41, criteria 4 and 5). */
export const AISLE_SIGN_ZONE_LABEL_EM_HEIGHT = 0.07;
/** The smallest em height of the Zone_Label on an aisle sign (criterion 5). */
export const AISLE_SIGN_ZONE_LABEL_MIN_EM_HEIGHT = 0.05;

/** The mark that starts a line cut at its start, so that the line keeps its end (criterion 3). */
export const ZONE_LABEL_ELLIPSIS = "\u2026";

const ASCII_DIGITS_ONLY = /^[0-9]+$/;

/**
 * The Zone_Label of an Availability_Zone (Requirement 41, criterion 1): `<Region> zone <name>`
 * for a name of ASCII digits only, the name otherwise, and the statement of hall-view
 * Requirement 1, criterion 3 for a Row without an Availability_Zone (`zoneName` null; criterion 8).
 */
export function zoneLabel(regionName: string, zoneName: string | null): string {
  if (zoneName === null) return NO_AVAILABILITY_ZONE_STATEMENT;
  return ASCII_DIGITS_ONLY.test(zoneName) ? `${regionName} zone ${zoneName}` : zoneName;
}

const ZONE_WORD = /\bzone\b/i;

/** Whether a Zone_Label already holds the word "zone", as "westeurope zone 2" does. */
export function holdsZoneWord(label: string): boolean {
  return ZONE_WORD.test(label);
}

/**
 * A Zone_Label after a word that names it as a zone, such as `Zone us-east-1d`, or the label alone
 * where it already holds the word "zone", so that no text reads "Zone westeurope zone 2" (design
 * choice 45; decisions item 105). `prefix` is the naming word, such as "Zone".
 */
export function zoneLabelText(label: string, prefix = "Zone"): string {
  return holdsZoneWord(label) ? label : `${prefix} ${label}`;
}

/**
 * A Short_Row_Name with the Zone_Label of its Row beside it, such as `row-3 (westeurope zone 2)`
 * (Requirement 41, criterion 6).
 */
export function rowNameWithZone(shortRowName: string, label: string): string {
  return `${shortRowName} (${label})`;
}

/** One line of a fitted Zone_Label: the text drawn and its em height in metres. */
export interface ZoneLabelLine {
  text: string;
  height: number;
}

/**
 * Fit `text` to `width` metres at the largest em height up to `maxHeight` at which it fits, and at
 * least `minHeight`; where it does not fit at `minHeight`, cut it with an ellipsis at its start,
 * keeping as much of its end as fits at `minHeight` (Requirement 41, criteria 2, 3, and 5).
 */
export function fitZoneLabelLine(
  text: string,
  measure: TextMeasure,
  width: number,
  maxHeight: number,
  minHeight: number,
): ZoneLabelLine {
  const atMax = measure(text, maxHeight);
  if (atMax <= width || atMax <= 0) return { text, height: maxHeight };
  const fitted = (maxHeight * width) / atMax;
  if (fitted >= minHeight && measure(text, fitted) <= width) return { text, height: fitted };
  if (measure(text, minHeight) <= width) return { text, height: minHeight };
  return { text: cutAtStart(text, measure, width, minHeight), height: minHeight };
}

/**
 * The longest end of `text`, after an ellipsis, that fits `width` at `height`; the ellipsis alone
 * where not even the last code point fits.
 */
function cutAtStart(text: string, measure: TextMeasure, width: number, height: number): string {
  const points = Array.from(text);
  for (let start = 1; start < points.length; start += 1) {
    const candidate = ZONE_LABEL_ELLIPSIS + points.slice(start).join("");
    if (measure(candidate, height) <= width) return candidate;
  }
  return ZONE_LABEL_ELLIPSIS;
}

/**
 * The two lines of `label` broken at the space or hyphen nearest its middle, or between the two
 * code points nearest its middle where it holds neither (Requirement 41, criterion 2). A space is
 * dropped at the break; a hyphen stays at the end of the first line. A break that would leave a
 * line empty is not taken. A label of fewer than two code points is not broken.
 */
export function splitZoneLabel(label: string): readonly [string] | readonly [string, string] {
  const points = Array.from(label);
  const count = points.length;
  if (count < 2) return [label];
  const middle = count / 2;
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  points.forEach((point, index) => {
    if (point !== " " && point !== "-") return;
    const first = point === " " ? index : index + 1;
    const second = index + 1;
    if (first === 0 || second >= count) return;
    const distance = Math.abs(index + 0.5 - middle);
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  if (best < 0) {
    const cut = Math.round(middle);
    return [points.slice(0, cut).join(""), points.slice(cut).join("")];
  }
  const firstEnd = points[best] === " " ? best : best + 1;
  return [points.slice(0, firstEnd).join(""), points.slice(best + 1).join("")];
}

/**
 * The lines of a Row sign's Zone_Label (Requirement 41, criteria 2 and 3): the label on one line at
 * 150 mm where it fits `width`, otherwise two lines from `splitZoneLabel`, each at the largest em
 * height up to 120 mm at which it fits and at least 90 mm, cut at its start where it does not fit at
 * 90 mm. `width` is the plate width less 20 mm at each side.
 */
export function breakZoneLabel(
  label: string,
  measure: TextMeasure,
  width: number,
): readonly ZoneLabelLine[] {
  if (measure(label, ROW_SIGN_ZONE_LABEL_EM_HEIGHT) <= width) {
    return [{ text: label, height: ROW_SIGN_ZONE_LABEL_EM_HEIGHT }];
  }
  return splitZoneLabel(label).map((line) =>
    fitZoneLabelLine(
      line,
      measure,
      width,
      ROW_SIGN_ZONE_LABEL_LINE_MAX_EM_HEIGHT,
      ROW_SIGN_ZONE_LABEL_LINE_MIN_EM_HEIGHT,
    ),
  );
}

/**
 * The Zone_Label line of an aisle sign (Requirement 41, criteria 4 and 5): 70 mm where it fits
 * `width`, otherwise the largest em height down to 50 mm at which it fits, cut at its start where
 * it does not fit at 50 mm. `width` is the sign width less 20 mm at each side.
 */
export function fitAisleZoneLabel(
  label: string,
  measure: TextMeasure,
  width: number,
): ZoneLabelLine {
  return fitZoneLabelLine(
    label,
    measure,
    width,
    AISLE_SIGN_ZONE_LABEL_EM_HEIGHT,
    AISLE_SIGN_ZONE_LABEL_MIN_EM_HEIGHT,
  );
}
