// The WCAG 2.x contrast ratio between two colours (hall-view design.md, "Accessibility and the
// frame-rate detector"; Requirement 9, criterion 6). Pure: no DOM, no `three`.
//
// The ratio is (L1 + 0.05) / (L2 + 0.05), where L1 is the relative luminance of the lighter colour
// and L2 that of the darker one, so it runs from 1 (equal luminance) to 21 (black and white) and
// does not depend on which argument is the text. Relative luminance is
// 0.2126 R + 0.7152 G + 0.0722 B over the linearized sRGB channels.
//
// Linearization uses the sRGB threshold 0.04045. WCAG 2.0 and 2.1 print 0.03928, a value copied
// from an older sRGB draft; WCAG 2.2 notes the difference. No 8-bit channel value lies between the
// two thresholds (10/255 = 0.0392, 11/255 = 0.0431), so both give the same ratio for every hex
// colour.
//
// Only opaque colours are accepted: `#rgb` and `#rrggbb`, in either case. The ratio of a
// translucent colour depends on what lies behind it, which for an overlay can be the 3D scene, so
// the four- and eight-digit forms with an alpha channel are rejected with a `RangeError` rather
// than read as opaque. Overlay text therefore always sits on an opaque background (design idea 5).

/** The least contrast ratio that WCAG 2.x level AA asks of normal-size text (Req 9.6). */
export const MIN_TEXT_CONTRAST = 4.5;

/** An opaque sRGB colour as three 8-bit channels. */
export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

const SHORT_HEX = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const LONG_HEX = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const ALPHA_HEX = /^#(?:[0-9a-f]{4}|[0-9a-f]{8})$/i;

/**
 * Reads an opaque hex colour, `#rgb` or `#rrggbb`. Throws a `RangeError` for a colour with an
 * alpha channel (`#rgba`, `#rrggbbaa`) and for anything else that is not a hex colour.
 */
export function parseHexColour(colour: string): Rgb {
  const short = SHORT_HEX.exec(colour);
  if (short !== null) {
    return {
      r: Number.parseInt(`${short[1]}${short[1]}`, 16),
      g: Number.parseInt(`${short[2]}${short[2]}`, 16),
      b: Number.parseInt(`${short[3]}${short[3]}`, 16),
    };
  }
  const long = LONG_HEX.exec(colour);
  if (long !== null) {
    return {
      r: Number.parseInt(long[1] ?? "", 16),
      g: Number.parseInt(long[2] ?? "", 16),
      b: Number.parseInt(long[3] ?? "", 16),
    };
  }
  if (ALPHA_HEX.test(colour)) {
    throw new RangeError(
      `Colour ${JSON.stringify(colour)} has an alpha channel; contrast is defined only for opaque colours`,
    );
  }
  throw new RangeError(`Colour ${JSON.stringify(colour)} is not a #rgb or #rrggbb hex colour`);
}

function linearize(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** The WCAG 2.x relative luminance of an opaque hex colour, from 0 (black) to 1 (white). */
export function relativeLuminance(colour: string): number {
  const { r, g, b } = parseHexColour(colour);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

/**
 * The WCAG 2.x contrast ratio of `fg` against `bg`, from 1 to 21. Symmetric in its arguments.
 * Both colours must be opaque hex colours (see `parseHexColour`).
 */
export function contrastRatio(fg: string, bg: string): number {
  const a = relativeLuminance(fg);
  const b = relativeLuminance(bg);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
}
