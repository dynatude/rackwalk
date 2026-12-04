// Roles, the Permission_Matrix, the access routes, and the Session data that the Rackwalk_Backend
// sends to Rackwalk_Clients (access-and-audit design.md, design choice 8; Data Models, "Contract:
// access types").
//
// The backend gate and the Rackwalk_Client read the same Permission_Matrix from here, so both
// decide each Rackwalk-only action alike (Req 2.1, 2.3, 2.5). The matrix holds one action per row
// of the table in requirements.md, Requirement 2, and no row for single Operations or single
// Data_Halls: the provider decides each Operation for the User's Cloud_Identity.
//
// `CloudIdentityStatus` and `SessionInfo` travel to Rackwalk_Clients. The compile-time checks at the
// end of the file keep them JSON and keep `CloudIdentityStatus` to scalars and the Cloud_Sign_In
// descriptor, so no credential can be added to them by accident (Req 3.4, 3.9).
import type { CloudSignInDescriptor } from "./adapter.js";
import type { ExpectTrue, IsJson } from "./json.js";
import type { ConnectionId } from "./keys.js";
import type { RackwalkSettings } from "./settings.js";

// ---------------------------------------------------------------------------------------------
// Roles and the Permission_Matrix
// ---------------------------------------------------------------------------------------------

/** The Roles that decide the actions only Rackwalk controls (Req 1.3, 2.1). */
export type Role = "Member" | "Administrator";

/** Every Role, from the least to the most permitted. */
export const ROLES = Object.freeze(["Member", "Administrator"] as const);

/**
 * The actions of the Permission_Matrix, one per row of the table in Requirement 2:
 * - `view-data-halls`: view every Data_Hall, with health and details;
 * - `use-cloud-identity`: connect a Cloud_Identity and request Operations, which the provider
 *   permits or refuses;
 * - `manage-cloud-connections`: manage Cloud_Connections;
 * - `manage-layout-definitions`: upload, apply, and export Layout_Definitions;
 * - `manage-topology-definitions`: upload, apply, and export Topology_Definitions;
 * - `view-administrator-records`: see the errors and records that Rackwalk keeps for
 *   Administrators.
 */
export type RackwalkAction =
  | "view-data-halls"
  | "use-cloud-identity"
  | "manage-cloud-connections"
  | "manage-layout-definitions"
  | "manage-topology-definitions"
  | "view-administrator-records";

/** Every action of the Permission_Matrix, in the order of the rows of Requirement 2. */
export const RACKWALK_ACTIONS = Object.freeze([
  "view-data-halls",
  "use-cloud-identity",
  "manage-cloud-connections",
  "manage-layout-definitions",
  "manage-topology-definitions",
  "view-administrator-records",
] as const satisfies readonly RackwalkAction[]);

/**
 * The Permission_Matrix: the actions that each Role may perform (Req 2.1, 2.3). Every Role may view
 * every Data_Hall and use a Cloud_Identity (Req 2.4).
 */
export const PERMISSION_MATRIX: Readonly<Record<Role, readonly RackwalkAction[]>> = Object.freeze({
  Member: Object.freeze(["view-data-halls", "use-cloud-identity"] as const),
  Administrator: Object.freeze([
    "view-data-halls",
    "use-cloud-identity",
    "manage-cloud-connections",
    "manage-layout-definitions",
    "manage-topology-definitions",
    "view-administrator-records",
  ] as const),
});

/** Whether the Permission_Matrix permits `action` for `role` (Req 2.1, 2.3). */
export function isPermitted(role: Role, action: RackwalkAction): boolean {
  return PERMISSION_MATRIX[role].includes(action);
}

/**
 * The actions that the Permission_Matrix permits for `role`, in the order of the rows of
 * Requirement 2, as a fresh array that the caller may change (Req 2.5).
 */
export function permittedActions(role: Role): RackwalkAction[] {
  return RACKWALK_ACTIONS.filter((action) => isPermitted(role, action));
}

// ---------------------------------------------------------------------------------------------
// Routes and the State_Sync close code
// ---------------------------------------------------------------------------------------------

/** The sign-in and Cloud_Sign_In routes, all under `/auth/` (design.md, "Sign-in routes"). */
export const AUTH_PATHS = Object.freeze({
  /** GET: starts the sign-in at the Identity_Provider; query `returnTo`. */
  signIn: "/auth/sign-in",
  /** GET: the redirect back from the Identity_Provider. */
  callback: "/auth/callback",
  /** POST: ends the Session and answers `{ redirectTo }`. */
  signOut: "/auth/sign-out",
  /** GET: the page shown after sign-out. */
  signedOut: "/auth/signed-out",
  /** GET: the first page of the Cloud_Sign_In popup for one Cloud_Connection. */
  cloudSignInStart: "/auth/cloud/:connectionId/start",
  /** GET: the redirect back from the provider of a Cloud_Sign_In. */
  cloudSignInCallback: "/auth/cloud/callback",
  /** POST: the User's choice where the provider offers several roles. */
  cloudSignInChoose: "/auth/cloud/choose",
  /**
   * GET: the first page of the Cloud_Sign_In popup for one ConnectionDraft, a Cloud_Connection
   * that an Administrator is creating (keyless-connections design choice 5).
   */
  cloudSignInDraftStart: "/auth/cloud/drafts/:draftId/start",
} as const);

/** The User's own Session routes and the Cloud_Identity route, all under `/api/`. */
export const ACCESS_ROUTES = Object.freeze({
  /** GET: the `SessionInfo` of the requesting Session (Req 1.15, 2.5, 3.9). */
  session: "/api/session",
  /** POST, no body: one User activity report (Req 1.12). */
  activity: "/api/session/activity",
  /** PUT: the whole `RackwalkSettings` of the User (Req 1.16). */
  settings: "/api/settings",
  /** DELETE: disconnects the Cloud_Identity of one Cloud_Connection (Req 3.1, 3.6). */
  cloudIdentity: "/api/cloud-identities/:connectionId",
} as const);

/**
 * The admin routes of the administration spec, all under `/api/admin/` (administration design,
 * "Admin routes"). The shapes that they send and read are in `admin.ts`.
 */
export const ADMIN_ROUTES = Object.freeze({
  /** GET: every `ConnectionView`. POST: create; 201 with the `ConnectionSaved` (Req 1.1, 1.10). */
  connections: "/api/admin/cloud-connections",
  /** PUT: change; 200 with the `ConnectionSaved`. DELETE: delete; 204 (Req 1.3, 1.6). */
  connection: "/api/admin/cloud-connections/:connectionId",
  /** POST: test unsaved settings; 200 with the `AdminTestResult` (Req 1.5). */
  testNew: "/api/admin/cloud-connections/test",
  /** POST: test a Cloud_Connection with changed settings, unsaved; 200 with the `AdminTestResult`. */
  testExisting: "/api/admin/cloud-connections/:connectionId/test",
  /** POST: the file text as the body; 200 with the `AdminUploadResult` (Req 3.1). */
  layoutUpload: "/api/admin/layout-definitions",
  /** POST, no body: apply the upload of the token; 204 (Req 3.13). */
  layoutApply: "/api/admin/layout-definitions/:token/apply",
  /** GET: the Layout_Definition file of one Data_Hall, as a download (Req 3.11). */
  layoutExport: "/api/admin/layout-definitions/:connectionId/:regionName",
  /** POST: the file text as the body; 200 with the `AdminUploadResult` (Req 5.1). */
  topologyUpload: "/api/admin/topology-definitions",
  /** POST, no body: apply the upload of the token; 204 (Req 5.12). */
  topologyApply: "/api/admin/topology-definitions/:token/apply",
  /** GET: the Topology_Definition file of one Data_Hall, as a download (Req 5.18). */
  topologyExport: "/api/admin/topology-definitions/:connectionId/:regionName",
  /** GET: the `AdminRecordsResponse` (design choice 15). */
  records: "/api/admin/records",
  /** GET: the `ConnectionSetupView` (keyless-connections design choice 16). */
  connectionSetup: "/api/admin/connection-setup",
  /** POST: create a ConnectionDraft; answers the `ConnectionDraftCreated` (keyless-connections design choice 5). */
  connectionDrafts: "/api/admin/connection-drafts",
} as const);

/**
 * The Operation routes of the vm-operations spec, under `/api/operations` (vm-operations design,
 * "routes.ts"). The shapes that they send and read are in `operations.ts`.
 */
export const OPERATION_ROUTES = Object.freeze({
  /**
   * POST: request one Operation; 202 with the `SessionOperation`, 409 with an `OperationRejection`.
   * GET: the Session's Operations as a `SessionOperationsResponse` (Req 5.23).
   */
  operations: "/api/operations",
  /** POST: the Operation_Permissions of up to 200 targets as a `PermissionsResponse` (Req 6.4). */
  permissions: "/api/operations/permissions",
} as const);

/**
 * The close code with which the Rackwalk_Backend closes a State_Sync socket whose Session has ended
 * or that has no Session. The Rackwalk_Client treats it like an HTTP 401 (Req 1.10, 1.11, 1.13).
 */
export const SESSION_ENDED_CLOSE_CODE = 4401;

// ---------------------------------------------------------------------------------------------
// Session data sent to Rackwalk_Clients
// ---------------------------------------------------------------------------------------------

/** Whether the User's Session holds a Cloud_Identity for one Cloud_Connection (Req 3.9). */
export interface CloudIdentityStatus {
  connectionId: ConnectionId;
  connectionName: string;
  /** The Cloud_Sign_In that the Cloud_Adapter offers; `null` where it offers none. */
  signIn: CloudSignInDescriptor | null;
  state: "none" | "connected" | "expired";
  /** The name of the Cloud_Identity as the provider reports it; absent for `none`. */
  identityName?: string;
  /**
   * Set only for a Quick_Connect Cloud_Connection in the No_Reader state, so that the AccountPanel
   * shows the reason beside the Cloud_Sign_In control (keyless-connections design choice 8).
   */
  noReader?: true;
}

/** What the Rackwalk_Client learns of its Session at start and at each reload (Req 1.15, 2.5, 3.9). */
export interface SessionInfo {
  user: { displayName: string };
  role: Role;
  /** The actions that the Permission_Matrix permits for `role` (`permittedActions`). */
  permittedActions: RackwalkAction[];
  /** One entry per Cloud_Connection. */
  cloudIdentities: CloudIdentityStatus[];
  /** The Rackwalk_Settings stored for the User, or `null` where none are stored. */
  settings: RackwalkSettings | null;
  /** The Session_Idle_Timeout, in milliseconds. */
  sessionIdleTimeout: number;
  /**
   * A random value of the Session, never the Session cookie and not usable as one, through which
   * the Rackwalk_Client makes once-per-Session offers.
   */
  sessionTag: string;
}

/** The `type` of the CloudIdentitiesMessage. */
export const CLOUD_IDENTITIES_MESSAGE_TYPE = "cloud-identities";

/** The `type` of the CloudSignInResultMessage. */
export const CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE = "cloud-sign-in-result";

/** The `type` of the CloudSignInProgressMessage. */
export const CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE = "cloud-sign-in-progress";

/**
 * What a Cloud_Sign_In is for: the Cloud_Identity of a saved Cloud_Connection, or a ConnectionDraft
 * that an Administrator is creating (keyless-connections design choice 5). Exactly one of the two
 * identifiers is present.
 */
export type CloudSignInTarget =
  | { connectionId: ConnectionId; draftId?: never }
  | { draftId: string; connectionId?: never };

/**
 * Sent on the State_Sync socket when a Cloud_Identity of the Session is connected, disconnected, or
 * marked as expired (Req 3.9).
 */
export interface CloudIdentitiesMessage {
  type: typeof CLOUD_IDENTITIES_MESSAGE_TYPE;
  identities: CloudIdentityStatus[];
}

/**
 * Sent on the State_Sync socket when a Cloud_Sign_In of the Session ends; `reason` is the reason
 * that the provider gives for a failed or cancelled one (Req 3.11).
 */
export type CloudSignInResultMessage = CloudSignInTarget & {
  type: typeof CLOUD_SIGN_IN_RESULT_MESSAGE_TYPE;
  outcome: "connected" | "failed";
  reason?: string;
  /**
   * The admin consent address of the Rackwalk_Entra_App for a failed Azure Cloud_Sign_In whose
   * tenant requires admin consent (keyless-connections design choice 13).
   */
  adminConsentUrl?: string;
  /**
   * The label of the account and role, or tenant and subscription, that a ConnectionDraft's
   * Cloud_Sign_In chose (keyless-connections design choice 5).
   */
  selectionLabel?: string;
};

/**
 * Sent on the State_Sync socket while a Cloud_Sign_In waits at the provider (keyless-connections
 * design choice 2): in the `approve` stage with the user code that the provider page shows and the
 * time at which the approval expires, and in the `choose` stage with the choices that the
 * Rackwalk_Client shows in the opener and the pending identifier to post the choice with.
 */
export type CloudSignInProgressMessage = CloudSignInTarget & {
  type: typeof CLOUD_SIGN_IN_PROGRESS_MESSAGE_TYPE;
} & (
    | { stage: "approve"; userCode: string; expiresAt: number }
    | {
        stage: "choose";
        pendingId: string;
        choices: { id: string; label: string }[];
      }
  );

// ---------------------------------------------------------------------------------------------
// Compile-time checks
// ---------------------------------------------------------------------------------------------

// Every Role has a row and every action is one of RACKWALK_ACTIONS.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type RolesCoverRole = ExpectTrue<
  [Role] extends [(typeof ROLES)[number]]
    ? [(typeof ROLES)[number]] extends [Role]
      ? true
      : false
    : false
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type ActionsCoverAction = ExpectTrue<
  [RackwalkAction] extends [(typeof RACKWALK_ACTIONS)[number]] ? true : false
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type IdentityStatusIsJson = ExpectTrue<IsJson<CloudIdentityStatus>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SessionInfoIsJson = ExpectTrue<IsJson<SessionInfo>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type IdentitiesMessageIsJson = ExpectTrue<IsJson<CloudIdentitiesMessage>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SignInResultMessageIsJson = ExpectTrue<IsJson<CloudSignInResultMessage>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type SignInProgressMessageIsJson = ExpectTrue<IsJson<CloudSignInProgressMessage>>;
// The status holds scalars at every field apart from `signIn`, which holds the descriptor or null,
// so it cannot carry credentials or a Secret_Reference (Req 3.4).
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type IdentityStatusHoldsScalarsOnly = ExpectTrue<
  CloudIdentityStatus[Exclude<keyof CloudIdentityStatus, "signIn">] extends
    | string
    | number
    | boolean
    | null
    | undefined
    ? true
    : false
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type IdentityStatusSignInIsDescriptor = ExpectTrue<
  CloudIdentityStatus["signIn"] extends CloudSignInDescriptor | null ? true : false
>;
