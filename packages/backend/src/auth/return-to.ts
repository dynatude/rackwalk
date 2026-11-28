// The return-path check of the sign-in routes (access-and-audit design.md, "Sign-in routes").
//
// Pure: no clock, no I/O. `GET /auth/sign-in?returnTo=` passes the query value through
// `safeReturnTo` before it stores the pending sign-in, and the callback redirects to the stored
// value after the sign-in (Req 1.1, 1.11). The check keeps that redirect on Rackwalk, so the
// sign-in cannot be used as an open redirect.

/** The path that every rejected value becomes. */
export const DEFAULT_RETURN_TO = "/";

/** The longest return path that is kept, in UTF-16 code units (`String.prototype.length`). */
export const RETURN_TO_MAX_LENGTH = 2048;

/** Return paths under this prefix would lead back into the sign-in routes. */
const AUTH_PREFIX = "/auth/";

/** A Unicode control character (category Cc: U+0000 to U+001F, U+007F, U+0080 to U+009F). */
const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * A same-origin path to return to after sign-in, or `/`.
 *
 * The value is kept unchanged exactly when it:
 * - is a string that starts with `/` and not with `//` (scheme-relative) or `/\`;
 * - holds no backslash anywhere, since browsers read `\` as `/` in a URL;
 * - holds no control character, since browsers drop tab and newline from a URL, which could
 *   turn `/<tab>/host` into `//host`;
 * - does not start with `/auth/`;
 * - has at most 2,048 characters.
 *
 * Anything else becomes `/`. The parameter is `unknown` because a parsed query value can be
 * absent, a string, or an array of strings when the parameter is repeated; every non-string
 * becomes `/`.
 */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_RETURN_TO;
  if (value.length === 0 || value.length > RETURN_TO_MAX_LENGTH) return DEFAULT_RETURN_TO;
  if (!value.startsWith("/")) return DEFAULT_RETURN_TO;
  if (value.startsWith("//")) return DEFAULT_RETURN_TO;
  // `/\` at the start is covered by the backslash check, which applies to the whole value.
  if (value.includes("\\")) return DEFAULT_RETURN_TO;
  if (CONTROL_CHARACTER.test(value)) return DEFAULT_RETURN_TO;
  if (value.startsWith(AUTH_PREFIX)) return DEFAULT_RETURN_TO;
  return value;
}
