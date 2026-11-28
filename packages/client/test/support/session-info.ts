// A SessionInfo of a signed-in User and the access dependencies of `bootstrap`, for the tests that
// start the whole client (access-and-audit tasks.md, task 11.8).
import {
  ACCESS_ROUTES,
  type CloudIdentityStatus,
  type ConnectionId,
  permittedActions,
  type Role,
  type SessionInfo,
} from "@rackwalk/contract";
import type { BootstrapDeps } from "../../src/app/bootstrap.js";
import type { FakeResponse } from "./fake-transport.js";

/** The Cloud_Connection of the default Cloud_Identity status. */
export const SIM_CONNECTION = "sim-private" as ConnectionId;

/** A Cloud_Identity status with no Cloud_Identity connected. */
export function identityStatus(overrides: Partial<CloudIdentityStatus> = {}): CloudIdentityStatus {
  return {
    connectionId: SIM_CONNECTION,
    connectionName: "Simulated private cloud",
    signIn: { method: "simulated", displayName: "Simulated sign-in" },
    state: "none",
    ...overrides,
  };
}

/** The SessionInfo of a Member, or of `role`, with no stored Rackwalk_Settings. */
export function sessionInfo(overrides: Partial<SessionInfo> & { role?: Role } = {}): SessionInfo {
  const role = overrides.role ?? "Member";
  return {
    user: { displayName: "Ana Ruiz" },
    role,
    permittedActions: permittedActions(role),
    cloudIdentities: [identityStatus()],
    settings: null,
    sessionIdleTimeout: 30 * 60_000,
    sessionTag: "session-tag-1",
    ...overrides,
  };
}

/**
 * The answer of a fake backend to the Session routes: the SessionInfo, the activity report, and
 * the Rackwalk_Settings; undefined for any other path.
 */
export function sessionRouteResponse(url: URL, info: SessionInfo): FakeResponse | undefined {
  switch (url.pathname) {
    case ACCESS_ROUTES.session:
      return { status: 200, body: info };
    case ACCESS_ROUTES.activity:
    case ACCESS_ROUTES.settings:
      return { status: 204 };
    default:
      return undefined;
  }
}

/** The access dependencies of `bootstrap` for a test: nothing leaves the page or opens a window. */
export function accessDeps(info: SessionInfo = sessionInfo()): Pick<
  BootstrapDeps,
  "sessionInfo" | "location" | "navigate" | "openWindow"
> & {
  navigated: string[];
} {
  const navigated: string[] = [];
  return {
    sessionInfo: info,
    location: { pathname: "/", search: "" },
    navigate: (url) => navigated.push(url),
    openWindow: () => null,
    navigated,
  };
}
