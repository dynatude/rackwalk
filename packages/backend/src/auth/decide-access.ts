// The access decision of the Auth_Service gate (access-and-audit design.md, design choice 3;
// "Access gate").
//
// Pure: no clock, no I/O. Every route under `/api/` and `/auth/` declares what it needs in
// `config.access`, and a request outside them is a page. The gate (gate.ts) resolves the Session
// and calls `decideAccess`; the Session lookup already applies the Session deadline, so the
// decision needs no clock. The Permission_Matrix comes from the contract, so the gate and the
// Rackwalk_Client decide each action alike (Req 2.1, 2.3).
import { isPermitted, type RackwalkAction, type Role } from "@rackwalk/contract";

/**
 * What a request needs before its handler runs:
 * - `public`: nothing (the sign-in pages);
 * - `session`: a Session, whatever its Role (the User's own Session requests, which the
 *   Permission_Matrix holds no row for);
 * - `action`: a Session whose Role the Permission_Matrix permits for `action`;
 * - `page`: a Session; a request outside `/api/` and `/auth/`, such as the built client.
 */
export type AccessDeclaration =
  | { kind: "public" }
  | { kind: "session" }
  | { kind: "action"; action: RackwalkAction }
  | { kind: "page" };

/**
 * The gate's answer: `allow` runs the handler; `unauthenticated` is a 401 for an API request or
 * State_Sync upgrade and a redirect to the sign-in for a page (Req 1.1, 1.2); `forbidden` is a 403
 * with one Audit_Entry (Req 2.2, 4.3).
 */
export type AccessDecision = "allow" | "unauthenticated" | "forbidden";

/** The part of a Session that the decision reads; `undefined` where the request has no Session. */
export type AccessSession = { readonly role: Role } | undefined;

/**
 * Decides one request from its route's declaration and its Session (design choice 3):
 * - `public` is always allowed;
 * - `session` and `page` are allowed with a Session and `unauthenticated` without one;
 * - `action` is `unauthenticated` without a Session, `allow` when the Permission_Matrix permits
 *   the action for the Session's Role, and `forbidden` otherwise (Req 2.1, 2.2, 2.3).
 *
 * Every Role may view every Data_Hall and use a Cloud_Identity (Req 2.4), because the
 * Permission_Matrix permits both actions for both Roles.
 */
export function decideAccess(
  declaration: AccessDeclaration,
  session: AccessSession,
): AccessDecision {
  switch (declaration.kind) {
    case "public":
      return "allow";
    case "session":
    case "page":
      return session === undefined ? "unauthenticated" : "allow";
    case "action":
      if (session === undefined) return "unauthenticated";
      return isPermitted(session.role, declaration.action) ? "allow" : "forbidden";
  }
}
