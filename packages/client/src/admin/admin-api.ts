// The admin API of the admin Overlay_Panels (administration tasks.md, task 14.1; Req 1.1, 1.5,
// 3.1, 3.11, 5.1, 5.18): one thin function per admin route over the transport's
// `createAdminRequests`, each resolving with a result instead of rejecting, so a panel shows
// either the value or a message.
//
// An error becomes an `AdminApiFailure` (`adminFailure`): the backend's own fixed message where
// the error body carries one, as for a 400 with its issues (Req 1.12), a 404 naming a Data_Hall
// (Req 3.19, 5.10), a 409 for a Backend_Configuration Cloud_Connection (Req 1.8) or an expired
// upload (design choice 6), and a 503 for an Audit_Log that could not record the change (Req 4.2);
// a fixed message per status where it carries none; and a fixed message where the backend could
// not be reached. No message repeats a request value: the backend's messages and issues name
// fields and rules only, and the fallbacks are fixed text.
import type {
  AdminConnectionRequestBody,
  AdminErrorBody,
  AdminErrorKind,
  AdminRecordsResponse,
  AdminTestResult,
  AdminUploadResult,
  ConnectionDraftCreated,
  ConnectionId,
  ConnectionKind,
  ConnectionSaved,
  ConnectionSetupView,
  ConnectionView,
} from "@rackwalk/contract";
import {
  type BackendClient,
  BackendHttpError,
  createAdminRequests,
  type DefinitionKind,
  type TextResponse,
} from "../transport/backend-client.js";

/** Why an admin request did not take effect, as a panel shows it. */
export interface AdminApiFailure {
  /** The HTTP status, or undefined where the backend could not be reached. */
  status?: number;
  /** The kind of the backend's error, where its body names one. */
  kind?: AdminErrorKind;
  /** The one-line message that the panel shows. */
  message: string;
  /** Further lines: each issue of a 400, or the Data_Hall of a 404. */
  details: string[];
}

/** The result of an admin request. */
export type AdminApiResult<T> = { ok: true; value: T } | { ok: false; failure: AdminApiFailure };

/** A downloaded Layout_Definition or Topology_Definition file. */
export interface DownloadedDefinition {
  fileName: string;
  text: string;
}

/** The fixed messages of an error whose body carries none, by HTTP status. */
export const ADMIN_STATUS_MESSAGES: Readonly<Record<number, string>> = Object.freeze({
  400: "The request was not valid.",
  401: "Your session has ended. Sign in again.",
  403: "Your Role does not permit this action.",
  404: "What the request names no longer exists.",
  409: "The request conflicts with the current state. Reload and try again.",
  413: "The file or request is too large.",
  500: "The Rackwalk_Backend could not handle the request.",
  503: "The Rackwalk_Backend cannot make this change now. Try again later.",
});

/** The message of a status without a fixed one. */
export const ADMIN_OTHER_STATUS_MESSAGE = "The request failed.";

/** The message where the Rackwalk_Backend could not be reached. */
export const ADMIN_UNREACHABLE_MESSAGE = "The Rackwalk_Backend could not be reached.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const ERROR_KINDS: ReadonlySet<string> = new Set<AdminErrorKind>([
  "invalid-request",
  "defined-in-configuration",
  "not-found",
  "upload-not-found",
  "data-hall-not-found",
  "credential-key-unavailable",
  "audit-unavailable",
  "change-failed",
  "stored-keys-refused",
  "ownership-not-verified",
  "draft-not-found",
  "kind-not-offered",
]);

/** One issue of a 400 as a line: the field path, where given, and the rule. */
function issueLine(issue: unknown): string | undefined {
  if (!isRecord(issue) || typeof issue.message !== "string") {
    return undefined;
  }
  const path = Array.isArray(issue.path)
    ? issue.path.filter((part) => typeof part === "string" || typeof part === "number").join(".")
    : "";
  return path === "" ? issue.message : `${path}: ${issue.message}`;
}

/** The lines that the error body adds to its message. */
function detailsOf(body: Partial<AdminErrorBody>): string[] {
  const details: string[] = [];
  if (Array.isArray(body.issues)) {
    for (const issue of body.issues) {
      const line = issueLine(issue);
      if (line !== undefined) details.push(line);
    }
  }
  if (typeof body.connectionId === "string" && typeof body.regionName === "string") {
    details.push(`Cloud_Connection ${body.connectionId}, Region ${body.regionName}`);
  }
  if (typeof body.reason === "string" && body.reason !== "") {
    details.push(body.reason);
  }
  return details;
}

/** The failure that a rejected admin request shows (file header). Pure. */
export function adminFailure(error: unknown): AdminApiFailure {
  if (!(error instanceof BackendHttpError)) {
    return { message: ADMIN_UNREACHABLE_MESSAGE, details: [] };
  }
  const fallback = ADMIN_STATUS_MESSAGES[error.status] ?? ADMIN_OTHER_STATUS_MESSAGE;
  const body = isRecord(error.body) ? (error.body as Partial<AdminErrorBody>) : undefined;
  if (body === undefined) {
    return { status: error.status, message: fallback, details: [] };
  }
  const message = typeof body.message === "string" && body.message !== "" ? body.message : fallback;
  const failure: AdminApiFailure = { status: error.status, message, details: detailsOf(body) };
  if (typeof body.kind === "string" && ERROR_KINDS.has(body.kind)) {
    failure.kind = body.kind;
  }
  return failure;
}

async function attempt<T>(request: () => Promise<T>): Promise<AdminApiResult<T>> {
  try {
    return { ok: true, value: await request() };
  } catch (error) {
    return { ok: false, failure: adminFailure(error) };
  }
}

/** The admin API of the panels, one function per admin route. */
export interface AdminApi {
  listConnections(): Promise<AdminApiResult<ConnectionView[]>>;
  createConnection(request: AdminConnectionRequestBody): Promise<AdminApiResult<ConnectionSaved>>;
  changeConnection(
    id: ConnectionId,
    request: AdminConnectionRequestBody,
  ): Promise<AdminApiResult<ConnectionSaved>>;
  deleteConnection(id: ConnectionId): Promise<AdminApiResult<void>>;
  testNewConnection(request: AdminConnectionRequestBody): Promise<AdminApiResult<AdminTestResult>>;
  testExistingConnection(
    id: ConnectionId,
    request: AdminConnectionRequestBody,
  ): Promise<AdminApiResult<AdminTestResult>>;
  uploadDefinition(
    kind: DefinitionKind,
    fileText: string,
  ): Promise<AdminApiResult<AdminUploadResult>>;
  applyDefinition(kind: DefinitionKind, token: string): Promise<AdminApiResult<void>>;
  exportDefinition(
    kind: DefinitionKind,
    connectionId: ConnectionId,
    regionName: string,
  ): Promise<AdminApiResult<DownloadedDefinition>>;
  records(): Promise<AdminApiResult<AdminRecordsResponse>>;
  /** The Connection_Kinds that the deployment offers (keyless-connections design choice 16). */
  connectionSetup(): Promise<AdminApiResult<ConnectionSetupView>>;
  /** Opens a ConnectionDraft for the sign-in of a new Cloud_Connection (design choice 5). */
  createDraft(request: ConnectionDraftRequest): Promise<AdminApiResult<ConnectionDraftCreated>>;
}

/**
 * The body of `POST /api/admin/connection-drafts` (keyless-connections design choice 5): the
 * Cloud_Connection's adapter type, name, and Connection_Kind, and what its sign-in needs. No
 * value is a secret.
 */
export interface ConnectionDraftRequest {
  adapterType: "aws" | "azure";
  connectionKind: ConnectionKind;
  name: string;
  /** The IAM Identity Center Region of AWS Quick_Connect. */
  region?: string;
  /** The IAM Identity Center start URL of AWS Quick_Connect. */
  issuerUrl?: string;
  /** The tenant of Azure Always_On. */
  tenantId?: string;
  /** The subscription of Azure Always_On. */
  subscriptionId?: string;
}

/** The download name of an export whose response names none. */
function defaultFileName(kind: DefinitionKind, connectionId: string, regionName: string): string {
  const part = (text: string) => text.replace(/[^A-Za-z0-9._-]/g, "_");
  return `rackwalk-${kind}-${part(connectionId)}-${part(regionName)}.json`;
}

function downloaded(
  kind: DefinitionKind,
  connectionId: string,
  regionName: string,
  response: TextResponse,
): DownloadedDefinition {
  return {
    fileName: response.fileName ?? defaultFileName(kind, connectionId, regionName),
    text: response.text,
  };
}

/** The admin API over the BackendClient. */
export function createAdminApi(
  client: Pick<BackendClient, "get" | "post" | "postText" | "getText" | "put" | "delete">,
): AdminApi {
  const requests = createAdminRequests(client);
  return {
    listConnections: () => attempt(() => requests.listConnections()),
    createConnection: (request) => attempt(() => requests.createConnection(request)),
    changeConnection: (id, request) => attempt(() => requests.changeConnection(id, request)),
    deleteConnection: (id) => attempt(() => requests.deleteConnection(id)),
    testNewConnection: (request) => attempt(() => requests.testConnection(request)),
    testExistingConnection: (id, request) => attempt(() => requests.testConnection(request, id)),
    uploadDefinition: (kind, fileText) => attempt(() => requests.uploadDefinition(kind, fileText)),
    applyDefinition: (kind, token) => attempt(() => requests.applyDefinition(kind, token)),
    exportDefinition: (kind, connectionId, regionName) =>
      attempt(async () =>
        downloaded(
          kind,
          connectionId,
          regionName,
          await requests.exportDefinition(kind, connectionId, regionName),
        ),
      ),
    records: () => attempt(() => requests.records()),
    connectionSetup: () => attempt(() => requests.connectionSetup()),
    createDraft: (request) => attempt(() => requests.createDraft({ ...request })),
  };
}
