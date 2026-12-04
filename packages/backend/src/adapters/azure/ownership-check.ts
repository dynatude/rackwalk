// The ownership check of a `verify-azure` sign-in (keyless-connections design.md, design choices 5
// and 12; criterion 2.19). With the Administrator's delegated ARM token, it reads
// `GET /subscriptions/<subscriptionId>?api-version=2022-12-01`: a 200 answer passes, and any other
// answer fails with the provider's error code (ARM's `error.code`, else `HTTP <status>`). The
// token goes to the ARM endpoint only, and nothing here logs.

/** The Subscriptions API version of the subscription reads. */
export const AZURE_SUBSCRIPTIONS_API_VERSION = "2022-12-01";

/** The result of the ownership check. */
export type AzureOwnershipCheckResult =
  | { readonly outcome: "passed" }
  | {
      readonly outcome: "failed";
      /** The HTTP status, where ARM answered. */
      readonly status?: number;
      /** The provider's error code, or `HTTP <status>`, or `NetworkError` where ARM was not reached. */
      readonly errorCode: string;
    };

export interface AzureOwnershipCheckInput {
  /** The ARM endpoint, such as `https://management.azure.com`. */
  readonly armEndpoint: string;
  readonly subscriptionId: string;
  /** The delegated ARM access token of the Administrator. */
  readonly accessToken: string;
  /** Default the global `fetch`. */
  readonly fetch?: typeof fetch;
}

/** Reads the subscription with the Administrator's token and answers whether ARM answered 200. */
export async function checkAzureOwnership(
  input: AzureOwnershipCheckInput,
): Promise<AzureOwnershipCheckResult> {
  const fetchArm = input.fetch ?? fetch;
  const url = `${input.armEndpoint.replace(/\/+$/, "")}/subscriptions/${encodeURIComponent(
    input.subscriptionId,
  )}?api-version=${AZURE_SUBSCRIPTIONS_API_VERSION}`;
  let response: Response;
  try {
    response = await fetchArm(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${input.accessToken}`, Accept: "application/json" },
    });
  } catch {
    return { outcome: "failed", errorCode: "NetworkError" };
  }
  if (response.status === 200) {
    await response.body?.cancel();
    return { outcome: "passed" };
  }
  const body = (await response.json().catch(() => undefined)) as
    | { error?: { code?: unknown } }
    | undefined;
  const code = body?.error?.code;
  return {
    outcome: "failed",
    status: response.status,
    errorCode: typeof code === "string" && code !== "" ? code : `HTTP ${response.status}`,
  };
}
