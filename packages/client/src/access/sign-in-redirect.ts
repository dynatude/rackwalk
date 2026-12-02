// The URL of the Identity_Provider sign-in to which the Rackwalk_Client sends the User when the
// Session has ended (access-and-audit design choice 17; Req 1.11).
//
// The sign-in route `GET /auth/sign-in?returnTo=` of the Rackwalk_Backend starts the sign-in at the
// Identity_Provider and, once the User has signed in, returns the browser to `returnTo`, so the
// User comes back to the page they were on. The backend passes `returnTo` through `safeReturnTo`,
// which keeps it on Rackwalk; this function only builds the URL. The fragment is not part of
// `returnTo`, because browsers never send it to the backend.
import { AUTH_PATHS } from "@rackwalk/contract";

/** The parts of `window.location` that `signInUrl` reads. */
export interface LocationParts {
  readonly pathname: string;
  readonly search: string;
}

/** The query parameter of the sign-in route that names the path to return to. */
export const RETURN_TO_PARAMETER = "returnTo";

/**
 * The longest return path, path and query, that `safeReturnTo` keeps, in UTF-16 code units. The
 * same value as `RETURN_TO_MAX_LENGTH` in `packages/backend/src/auth/return-to.ts`, which the
 * client cannot import (hall-polish Req 18.8, decisions item 31).
 */
export const RETURN_TO_MAX_LENGTH = 2048;

/**
 * The sign-in route with the current path and query as `returnTo`:
 * `/auth/sign-in?returnTo=<encoded path and query>`. A path that does not start with `/` returns
 * to `/`. Pure.
 */
export function signInUrl(location: LocationParts): string {
  const path = location.pathname.startsWith("/") ? location.pathname : "/";
  const search = location.search === "" || location.search.startsWith("?") ? location.search : "";
  const returnTo = `${path}${search === "?" ? "" : search}`;
  return `${AUTH_PATHS.signIn}?${RETURN_TO_PARAMETER}=${encodeURIComponent(returnTo)}`;
}
