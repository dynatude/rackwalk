// Feature: access-and-audit, Property 6: The return path stays on Rackwalk.
// For all strings, `safeReturnTo` returns a value that begins with a single `/`, is not a
// scheme-relative or backslash prefix, holds no control character or backslash, does not begin
// with `/auth/`, and is at most 2,048 characters; and it returns the input unchanged exactly when
// the input already satisfies these conditions, and `/` otherwise.
//
// **Validates: Requirements 1.1, 1.11**
//
// The inputs come from two sources:
// - arbitrary strings of any code point, including lone surrogates, so the check sees values that
//   no URL parser would produce;
// - near-miss paths built from a prefix that is safe or almost safe (`/`, `//`, `/\`, `/auth/`,
//   `/auth`, `/<tab>/`, a scheme, ...), a body drawn from characters that matter to a URL
//   (separators, backslash, the control characters at the edges of the C0 and C1 ranges, the
//   characters just outside them, percent escapes, non-ASCII), and, where asked, padding to
//   2,047, 2,048, or 2,049 characters, so the length limit is tested at its edge.
//
// The test states the conditions once, as an independent reference predicate over code points,
// and checks the output against the conditions and the input against the predicate.
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { DEFAULT_RETURN_TO, RETURN_TO_MAX_LENGTH, safeReturnTo } from "./return-to.js";

// ---------------------------------------------------------------------------------------------
// The conditions of Property 6
// ---------------------------------------------------------------------------------------------

/** A Unicode control character: U+0000 to U+001F and U+007F to U+009F. */
function isControlCodePoint(codePoint: number): boolean {
  return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
}

function holdsControlCharacter(value: string): boolean {
  for (const character of value) {
    if (isControlCodePoint(character.codePointAt(0) ?? 0)) return true;
  }
  return false;
}

/** Each condition of Property 6 by name, so a failure names the one that broke. */
function conditions(value: string): Record<string, boolean> {
  return {
    beginsWithSlash: value.startsWith("/"),
    notSchemeRelative: !value.startsWith("//"),
    notBackslashPrefix: !value.startsWith("/\\"),
    noBackslash: !value.includes("\\"),
    noControlCharacter: !holdsControlCharacter(value),
    notUnderAuth: !value.startsWith("/auth/"),
    atMostMaxLength: value.length <= RETURN_TO_MAX_LENGTH,
  };
}

function satisfiesConditions(value: string): boolean {
  return Object.values(conditions(value)).every(Boolean);
}

// ---------------------------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------------------------

const PREFIXES = [
  "/",
  "//",
  "/\\",
  "\\",
  "\\/",
  "/auth/",
  "/auth",
  "/Auth/",
  "/authx/",
  "/\t/",
  "/\n/",
  " /",
  "",
  "https://evil.example",
  "javascript:",
] as const;

const BODY_PARTS = [
  "a",
  "Z",
  "0",
  "/",
  "//",
  "\\",
  "\t",
  "\n",
  "\r",
  "\u0000",
  "\u001f",
  " ",
  "~",
  "\u007f",
  "\u0080",
  "\u0085",
  "\u009f",
  "\u00a0",
  "%2F",
  "%5C",
  "%09",
  "?",
  "#",
  "=",
  "&",
  ":",
  "@",
  ".",
  "..",
  "é",
  "\u{1F600}",
  "auth/",
  "halls/eu-west-1",
] as const;

/** The lengths at the edge of the limit, or none to keep the generated length. */
const PAD_TARGETS = [
  undefined,
  RETURN_TO_MAX_LENGTH - 1,
  RETURN_TO_MAX_LENGTH,
  RETURN_TO_MAX_LENGTH + 1,
] as const;

/** The value padded with `a` at the end to the target length, where it is shorter. */
function padded(value: string, target: number | undefined): string {
  return target === undefined || value.length >= target
    ? value
    : value + "a".repeat(target - value.length);
}

const arbNearMissPath: fc.Arbitrary<string> = fc
  .record({
    prefix: fc.constantFrom(...PREFIXES),
    body: fc.array(fc.constantFrom(...BODY_PARTS), { maxLength: 12 }),
    target: fc.constantFrom(...PAD_TARGETS),
  })
  .map(({ prefix, body, target }) => padded(prefix + body.join(""), target));

const arbAnyString: fc.Arbitrary<string> = fc.oneof(
  fc.string({ unit: "binary", maxLength: 64 }),
  fc.string({ unit: "binary-ascii", maxLength: 64 }),
  fc.string({ unit: "grapheme", maxLength: 64 }),
);

const arbReturnTo: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: arbAnyString, weight: 1 },
  { arbitrary: arbNearMissPath, weight: 2 },
);

// ---------------------------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------------------------

describe("Feature: access-and-audit, Property 6: The return path stays on Rackwalk", () => {
  it("returns a value that meets every condition, the input exactly when it meets them, else /", () => {
    fc.assert(
      fc.property(arbReturnTo, (value) => {
        const result = safeReturnTo(value);

        const met = conditions(result);
        for (const [name, holds] of Object.entries(met)) {
          expect({ condition: name, holds }).toStrictEqual({ condition: name, holds: true });
        }

        const expected = satisfiesConditions(value) ? value : DEFAULT_RETURN_TO;
        expect(result).toBe(expected);
      }),
      { numRuns: 1_000 },
    );
  });

  it("generates kept and rejected values, and a value that breaks each condition alone", () => {
    const values = fc.sample(arbReturnTo, { numRuns: 2_000, seed: 1_011 });

    // Values that `safeReturnTo` keeps, other than `/` itself, and values it rejects.
    expect(values.some((value) => value !== "/" && satisfiesConditions(value))).toBe(true);
    expect(values.some((value) => !satisfiesConditions(value))).toBe(true);

    // For each condition, a value that meets every other condition and breaks this one, so that
    // each check of `safeReturnTo` is reached on its own.
    const names = Object.keys(conditions("/"));
    for (const name of names) {
      const breaksOnlyThis = (value: string): boolean => {
        const met = conditions(value);
        return !met[name] && names.every((other) => other === name || met[other]);
      };
      // `/\` at the start also holds a backslash, so it cannot break its condition alone.
      if (name === "notBackslashPrefix") {
        expect(values.some((value) => value.startsWith("/\\"))).toBe(true);
        continue;
      }
      expect({ condition: name, found: values.some(breaksOnlyThis) }).toStrictEqual({
        condition: name,
        found: true,
      });
    }

    // The length limit is reached at its edge: 2,048 characters kept, 2,049 rejected.
    expect(
      values.some((value) => value.length === RETURN_TO_MAX_LENGTH && satisfiesConditions(value)),
    ).toBe(true);
    expect(
      values.some(
        (value) =>
          value.length === RETURN_TO_MAX_LENGTH + 1 && satisfiesConditions(value.slice(0, -1)),
      ),
    ).toBe(true);
  });
});
