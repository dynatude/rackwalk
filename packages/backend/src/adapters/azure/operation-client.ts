// The Azure operation client (vm-operations design.md, "adapters/production-adapter.ts" and design
// choice 3; vm-operations Req 5.13, 6.1; administration Req 2.8). `azureOperationClient` builds the
// `AzureOperationClient` of one Operation or permission check from the ARM access token of the
// requesting User's Azure Cloud_Identity, never from the Cloud_Connection's service principal.
//
// `runVmAction` POSTs the virtual machine action to ARM. ARM answers 200 or 204 where it completed
// the action at once, or 202 where it accepted it, with an `Azure-AsyncOperation` or `Location` URL.
// Either way `onAccepted` is called once on that answer, with the async operation id where ARM
// gives one. After a 202 the client polls the URL, waiting `Retry-After` seconds between polls,
// until the operation succeeds, fails, or is canceled, and resolves only on success. A poll URL of
// another origin than the ARM endpoint is not followed, so the token reaches ARM only.
//
// The same client also holds the interface-operation steps of `interface-operations.ts`
// (network-topology design.md, design choice 11), which send `GET`, `PUT`, and `PATCH` requests
// with a JSON body through the same ARM transport, token, origin check, and polling.
//
// Errors carry the HTTP status and the ARM error code only (`AzureArmError`), which
// `classifyAzureOperationError` reads; the text of ARM's message is dropped. Credentials of any
// other kind throw an `OperationCredentialsError` before any request is sent.
import type {
  AzureInterfaceOperationClient,
  OpaqueCredentials,
  ProviderId,
} from "@rackwalk/contract";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import type { Clock, Timers } from "../runtime.js";
import { OperationCredentialsError } from "../vm-operation-support.js";
import { azureEndpoint } from "./client.js";
import type { AzureOperationClient, AzurePermission, AzureVmAction } from "./compute-provider.js";
import { type AzureArmTransport, azureInterfaceOperationSteps } from "./interface-operations.js";
import type { AzureCloudIdentity } from "./sign-in-flow.js";

/** The Compute API version of the virtual machine actions. */
export const AZURE_COMPUTE_API_VERSION = "2024-07-01";
/** The Authorization API version of `Permissions - List For Resource`. */
export const AZURE_PERMISSIONS_API_VERSION = "2022-04-01";

/** The wait between polls where ARM gives no `Retry-After`, and its bounds, in milliseconds. */
const DEFAULT_POLL_MS = 10_000;
const MIN_POLL_MS = 1_000;
const MAX_POLL_MS = 60_000;
/** How long the client polls one action before it gives up: the longest Operation_Timeout. */
const MAX_POLLING_MS = 3_600_000;

/** The part of a `fetch` response that the client reads. */
export interface AzureFetchResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

/**
 * The part of `fetch` that the client uses; a test passes a fake. `PUT` and `PATCH` carry a JSON
 * `body` (the interface-operation steps); `GET` and `POST` carry none.
 */
export type AzureFetch = (
  url: string,
  init: {
    method: "GET" | "POST" | "PUT" | "PATCH";
    headers: Record<string, string>;
    body?: string;
  },
) => Promise<AzureFetchResponse>;

/** An ARM answer that is no success: the HTTP status, where there is one, and the error code. */
export class AzureArmError extends Error {
  override readonly name = "AzureArmError";
  readonly statusCode: number | undefined;
  readonly code: string | undefined;
  constructor(statusCode: number | undefined, code: string | undefined) {
    super(
      `Azure Resource Manager answered with ${[statusCode, code].filter((p) => p !== undefined).join(" ") || "an error"}`,
    );
    this.statusCode = statusCode;
    this.code = code;
  }
}

/** What the operation client needs beside the credentials. */
export interface AzureOperationClientOptions {
  /** The Cloud_Connection's endpoint; the public ARM endpoint where unset. */
  readonly endpoint: string | undefined;
  readonly clock: Clock;
  readonly timers: Timers;
  /** Default the global `fetch`. */
  readonly fetch?: AzureFetch;
}

/** The ARM access token of Azure Cloud_Identity credentials, read by shape. */
function accessTokenOf(credentials: OpaqueCredentials): string | undefined {
  if (!(credentials instanceof CloudCredentials)) return undefined;
  const value = credentials.reveal() as Partial<AzureCloudIdentity> | null;
  const token = typeof value === "object" && value !== null ? value.accessToken?.token : undefined;
  return typeof token === "string" && token !== "" ? token : undefined;
}

/** The ARM error code of an answer's body, where it has one. */
async function errorCodeOf(response: AzureFetchResponse): Promise<string | undefined> {
  try {
    const body = (await response.json()) as { error?: { code?: unknown } } | null;
    const code = body?.error?.code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The wait before the next poll, from `Retry-After` in seconds, within the bounds. */
function pollDelay(response: AzureFetchResponse): number {
  const retryAfter = response.headers.get("retry-after")?.trim();
  const seconds = retryAfter !== undefined && /^\d+$/.test(retryAfter) ? Number(retryAfter) : NaN;
  const delay = Number.isFinite(seconds) ? seconds * 1_000 : DEFAULT_POLL_MS;
  return Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, delay));
}

/** The async operation id: the last path segment of an `Azure-AsyncOperation` URL. */
function operationIdOf(url: string | undefined): string | undefined {
  if (url === undefined) return undefined;
  try {
    const segment = new URL(url).pathname
      .split("/")
      .filter((part) => part !== "")
      .at(-1);
    return segment === undefined || segment === "" ? undefined : segment;
  } catch {
    return undefined;
  }
}

/** The query of one virtual machine action. */
function actionQuery(action: AzureVmAction): string {
  const query = new URLSearchParams({ "api-version": AZURE_COMPUTE_API_VERSION });
  if (action.action === "deallocate" && action.hibernate) query.set("hibernate", "true");
  if (action.action === "powerOff") query.set("skipShutdown", "true");
  return query.toString();
}

/**
 * The operation client of the Azure Cloud_Identity that `credentials` hold: the VM Operation
 * client and the interface-operation steps of `interface-operations.ts` (network-topology design
 * choice 11), all sent with that Cloud_Identity's token only.
 */
export function azureOperationClient(
  credentials: OpaqueCredentials,
  options: AzureOperationClientOptions,
): AzureOperationClient & AzureInterfaceOperationClient {
  const token = accessTokenOf(credentials);
  if (token === undefined) {
    throw new OperationCredentialsError("Azure");
  }
  const arm = azureEndpoint(options.endpoint).endpoint;
  const origin = new URL(arm).origin;
  const fetchArm: AzureFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };

  const request = async (
    method: "GET" | "POST" | "PUT" | "PATCH",
    url: string,
    body?: unknown,
    extraHeaders: Readonly<Record<string, string>> = {},
  ): Promise<AzureFetchResponse> => {
    // The token goes to the ARM endpoint only.
    if (new URL(url).origin !== origin) {
      throw new AzureArmError(undefined, "UnexpectedPollingUrl");
    }
    const withBody = (method === "PUT" || method === "PATCH") && body !== undefined;
    const response = await fetchArm(url, {
      method,
      headers: withBody
        ? { ...extraHeaders, ...headers, "Content-Type": "application/json" }
        : method === "POST"
          ? { ...extraHeaders, ...headers, "Content-Length": "0" }
          : { ...extraHeaders, ...headers },
      ...(withBody ? { body: JSON.stringify(body) } : {}),
    });
    if (response.status >= 400) {
      throw new AzureArmError(response.status, await errorCodeOf(response));
    }
    return response;
  };
  const wait = (delay: number) =>
    new Promise<void>((resolve) => {
      options.timers.setTimeout(resolve, delay);
    });

  /**
   * Polls the `Azure-AsyncOperation` URL, or the `Location` URL where there is none, waiting
   * `Retry-After` seconds between polls, until the operation succeeds; rejects where it fails, is
   * canceled, or outlasts the longest Operation_Timeout.
   */
  const poll = async (
    first: AzureFetchResponse,
    asyncUrl: string | undefined,
    locationUrl: string | undefined,
  ): Promise<void> => {
    const deadline = options.clock.now() + MAX_POLLING_MS;
    let previous = first;
    for (;;) {
      if (options.clock.now() >= deadline) {
        throw new AzureArmError(undefined, "PollingTimedOut");
      }
      await wait(pollDelay(previous));
      const answer = await request("GET", asyncUrl ?? (locationUrl as string));
      previous = answer;
      if (asyncUrl === undefined) {
        // `Location` polling: 202 while running, any other success when done.
        if (answer.status !== 202) return;
        continue;
      }
      const body = (await answer.json().catch(() => undefined)) as
        | { status?: unknown; error?: { code?: unknown } }
        | undefined;
      const status = typeof body?.status === "string" ? body.status.toLowerCase() : undefined;
      if (status === "succeeded") return;
      if (status === "failed" || status === "canceled") {
        const code = body?.error?.code;
        throw new AzureArmError(
          undefined,
          typeof code === "string" ? code : status === "canceled" ? "Canceled" : "Failed",
        );
      }
    }
  };

  const transport: AzureArmTransport = {
    arm,
    request,
    // A `PUT` or `PATCH` answers 200 or 201 with an `Azure-AsyncOperation` URL while ARM still
    // carries it out, or 202 with an `Azure-AsyncOperation` or `Location` URL.
    async awaitCompletion(first) {
      const asyncUrl = first.headers.get("azure-asyncoperation") ?? undefined;
      const locationUrl = first.headers.get("location") ?? undefined;
      if (asyncUrl !== undefined || (first.status === 202 && locationUrl !== undefined)) {
        await poll(first, asyncUrl, locationUrl);
      }
    },
    armError: (code) => new AzureArmError(undefined, code),
  };

  return Object.freeze({
    ...azureInterfaceOperationSteps(transport),

    async runVmAction(
      vmId: ProviderId,
      action: AzureVmAction,
      onAccepted?: (operationId: string | undefined) => void,
    ) {
      const first = await request("POST", `${arm}${vmId}/${action.action}?${actionQuery(action)}`);
      const asyncUrl = first.headers.get("azure-asyncoperation") ?? undefined;
      const locationUrl = first.headers.get("location") ?? undefined;
      const operationId = operationIdOf(asyncUrl);
      onAccepted?.(operationId);
      if (first.status === 202 && (asyncUrl !== undefined || locationUrl !== undefined)) {
        await poll(first, asyncUrl, locationUrl);
      }
      return operationId === undefined ? {} : { operationId };
    },

    // At the scope of a virtual machine (VM Operations) or of a network interface or network
    // security group (interface Operations).
    async permissionsForResource(scope: ProviderId): Promise<readonly AzurePermission[]> {
      const permissions: AzurePermission[] = [];
      const query = new URLSearchParams({ "api-version": AZURE_PERMISSIONS_API_VERSION });
      let next: string | undefined =
        `${arm}${scope}/providers/Microsoft.Authorization/permissions?${query.toString()}`;
      while (next !== undefined) {
        const response = await request("GET", next);
        const body = (await response.json()) as {
          value?: { actions?: unknown; notActions?: unknown }[];
          nextLink?: unknown;
        } | null;
        for (const entry of body?.value ?? []) {
          const strings = (list: unknown) =>
            Array.isArray(list)
              ? list.filter((item): item is string => typeof item === "string")
              : [];
          permissions.push({
            actions: strings(entry.actions),
            notActions: strings(entry.notActions),
          });
        }
        next =
          typeof body?.nextLink === "string" && body.nextLink !== "" ? body.nextLink : undefined;
      }
      return permissions;
    },
  });
}
