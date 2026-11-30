// The text forms that a declared field can require of its values (network-topology Req 10.11,
// tasks "Address forms are a declared text form"). Pure, no I/O.
//
// A text form fixes one spelling for each value, so that one search term finds an address whatever
// Cloud_Adapter or Topology_Definition gives it. The Topology_Parser checks the values of a field
// whose declaration names a text form (administration Req 5.4), the published topology schema
// carries the same check as a `pattern`, and the readers and the simulation generator of an
// Extension produce values in the form.
//
// Each form is one regular expression, `TEXT_FORM_PATTERNS`, which both `matchesTextForm` and the
// published `pattern` use, so the two cannot disagree. The expressions use only the ECMA-262 syntax
// that JSON Schema's `pattern` allows, lookaheads included.

/**
 * A text form of a `string` or `string-list` field:
 *
 * - `mac-address`: six two-digit lowercase hexadecimal numbers separated by colons, such as
 *   `0a:1b:2c:3d:4e:5f`.
 * - `ip-address`: an IPv4 address in dotted-decimal notation without leading zeros, such as
 *   `192.0.2.1`, or an IPv6 address in the text form of RFC 5952: lowercase hexadecimal, leading
 *   zeros of each group dropped, the longest run of two or more zero groups shortened to `::` (the
 *   first such run on a tie), and no `::` for a single zero group. The last 32 bits are written as a
 *   dotted IPv4 address in the IPv4-mapped form `::ffff:a.b.c.d` and the IPv4-compatible form
 *   `::a.b.c.d`, and in no other form. As in `inet_ntop`, the compatible form is an address whose
 *   first 96 bits are zero and whose seventh group is not, so `::1` and `::ffff` stay hexadecimal.
 */
export type TextForm = "mac-address" | "ip-address";

/** Every text form, in a fixed order. */
export const TEXT_FORMS: readonly TextForm[] = ["mac-address", "ip-address"];

/** A short description of each text form, for the rule texts of the Topology_Parser. */
export const TEXT_FORM_DESCRIPTIONS: Readonly<Record<TextForm, string>> = {
  "mac-address": "a MAC address of six two-digit lowercase hexadecimal numbers separated by colons",
  "ip-address":
    "an IPv4 address in dotted-decimal notation without leading zeros or an IPv6 address in the text form of RFC 5952",
};

// ---------------------------------------------------------------------------------------------
// The expressions
// ---------------------------------------------------------------------------------------------

const MAC_ADDRESS = "[0-9a-f]{2}(?::[0-9a-f]{2}){5}";

/** One decimal number from 0 to 255 without leading zeros. */
const OCTET = "(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9][0-9]|[0-9])";

const IPV4 = `${OCTET}(?:\\.${OCTET}){3}`;

/** One IPv6 group: lowercase hexadecimal without leading zeros, so a zero group is exactly `0`. */
const GROUP = "(?:0|[1-9a-f][0-9a-f]{0,3})";

/** `count` groups separated by colons; `count` is at least 1. */
function groups(count: number): string {
  return count === 1 ? GROUP : `${GROUP}(?::${GROUP}){${count - 1}}`;
}

/** A run of `count` zero groups, each a whole group: after the start or a colon, before a colon. */
function zeroRun(count: number): string {
  return `0(?::0){${count - 1}}`;
}

/** The eight groups without `::`: no run of two or more zero groups may stand unshortened. */
const IPV6_FULL = `(?!(?:.*:)?${zeroRun(2)}(?::|$))${groups(8)}`;

/**
 * The forms with `::` that give `kept` groups, from 0 to 6, so that `::` stands for `8 - kept`
 * zero groups, at least two. The `::` stands for the longest run, the first on a tie: no run of
 * that length or longer before it, no longer run after it, and a non-zero group on each side.
 */
function shortened(kept: number): string {
  const shortenedRun = 8 - kept;
  const noEarlierRun = `(?!(?:.*:)?${zeroRun(shortenedRun)}:.*::)`;
  const noLongerLaterRun = `(?!.*::(?:.*:)?${zeroRun(shortenedRun + 1)}(?::|$))`;
  const shapes: string[] = [];
  for (let before = 0; before <= kept; before++) {
    const after = kept - before;
    shapes.push(`${before === 0 ? "" : groups(before)}::${after === 0 ? "" : groups(after)}`);
  }
  return `${noEarlierRun}${noLongerLaterRun}(?:${shapes.join("|")})`;
}

const KEPT_COUNTS = [0, 1, 2, 3, 4, 5, 6];

/**
 * The hexadecimal forms with `::`. The zero groups next to `::` would belong to the run, and the
 * IPv4-mapped and IPv4-compatible addresses take the dotted forms instead: the hexadecimal text of
 * a mapped address is `::ffff:` and two groups, and that of a compatible address is `::` and two
 * groups.
 */
const IPV6_SHORTENED =
  "(?!(?:.*:)?0::|.*::0(?::|$))" +
  "(?!::(?:ffff:)?[0-9a-f]+:[0-9a-f]+$)" +
  `(?:${KEPT_COUNTS.map(shortened).join("|")})`;

/** The IPv4-mapped form, and the IPv4-compatible form, whose seventh group is not zero. */
const IPV6_DOTTED = `::ffff:${IPV4}|::(?!0\\.0\\.)${IPV4}`;

const IP_ADDRESS = `${IPV4}|${IPV6_FULL}|${IPV6_DOTTED}|${IPV6_SHORTENED}`;

/**
 * The regular expression of each text form, anchored at both ends. The published topology schema
 * gives its `source` as the `pattern` of each field value in the form.
 */
export const TEXT_FORM_PATTERNS: Readonly<Record<TextForm, RegExp>> = {
  "mac-address": new RegExp(`^(?:${MAC_ADDRESS})$`),
  "ip-address": new RegExp(`^(?:${IP_ADDRESS})$`),
};

/** Whether `value` is written in the text form `form`. */
export function matchesTextForm(form: TextForm, value: string): boolean {
  return TEXT_FORM_PATTERNS[form].test(value);
}
