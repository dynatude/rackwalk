// The observer of the Azure Cloud_Sign_In without a Rackwalk_Entra_App, shared by the preservation
// test (keyless-connections tasks.md, task 2; Property 2, criterion 3.1) and the property test of
// the Azure sign-in (task 11.3; Property 14), which both compare it with the golden data
// `preservation/azure-sign-in-without-entra-app.json` recorded on the unfixed code.
//
// `observeAzureSignIn` runs `begin`, `callback`, and `renew` of the flow against a recording
// `fetch` that answers the token requests as the input says, and answers the authorize URL, the
// token and renewal requests, and the steps, with the PKCE challenge and verifier replaced.
import { createHash } from "node:crypto";
import type { ConnectionId } from "@rackwalk/contract";
import fc from "fast-check";
import { vi } from "vitest";
import {
  type AzureCloudSignInFlowOptions,
  createAzureCloudSignInFlow,
} from "../../src/adapters/azure/sign-in-flow.js";
import type { CloudSignInContext } from "../../src/auth/cloud-identity/flow.js";
import { SecretValue } from "../../src/config/secrets.js";

/** The golden file and what it states. */
export const AZURE_SIGN_IN_GOLDEN = {
  name: "azure-sign-in-without-entra-app",
  property:
    "For any tenant, client, and endpoint in a deployment that names no Rackwalk_Entra_App, the authorize URL, the token requests, and the renewal requests of the Azure Cloud_Sign_In equal F's (criterion 3.1).",
  seed: 20_261_208,
} as const;

interface AzureTokenAnswer {
  readonly status: 200 | 400;
  readonly idToken: boolean;
  readonly refreshToken: boolean;
  readonly expiresIn: number;
  readonly name: string | null;
  readonly username: string | null;
}

export interface AzureSignInCase {
  readonly tenantId: string;
  readonly clientId: string | null;
  readonly clientSecret: string | null;
  readonly endpoint: string | null;
  readonly publicUrl: string;
  readonly pendingId: string;
  readonly callback: "code" | "error" | "no-code";
  readonly token: AzureTokenAnswer;
  readonly renew: AzureTokenAnswer;
}

const uuidArb = fc.uuid({ version: 4 });

const azureTokenAnswerArb: fc.Arbitrary<AzureTokenAnswer> = fc.record({
  status: fc.constantFrom(200 as const, 200 as const, 200 as const, 400 as const),
  idToken: fc.boolean(),
  refreshToken: fc.boolean(),
  expiresIn: fc.integer({ min: 300, max: 5_400 }),
  name: fc.option(fc.constantFrom("Ana Ruiz", "Bo Chen", " "), { nil: null }),
  username: fc.option(fc.constantFrom("ana@contoso.example", "bo@fabrikam.example"), { nil: null }),
});

export const azureSignInCaseArb: fc.Arbitrary<AzureSignInCase> = fc.record({
  tenantId: fc.oneof(
    { arbitrary: uuidArb, weight: 4 },
    { arbitrary: fc.constantFrom("contoso.onmicrosoft.com", "fabrikam.example"), weight: 2 },
    { arbitrary: fc.constant("not a tenant"), weight: 1 },
  ),
  clientId: fc.option(uuidArb, { nil: null, freq: 8 }),
  clientSecret: fc.option(fc.stringMatching(/^[A-Za-z0-9~._-]{16,24}$/), { nil: null }),
  endpoint: fc.constantFrom(
    null,
    "https://management.azure.com",
    "https://management.chinacloudapi.cn/",
    "https://management.usgovcloudapi.net",
    "https://arm.example.test/",
  ),
  publicUrl: fc.constantFrom(
    "https://rackwalk.example.com",
    "https://ops.example.net:8443",
    "http://127.0.0.1:8081",
  ),
  pendingId: fc.stringMatching(/^[A-Za-z0-9_-]{43}$/),
  callback: fc.constantFrom<AzureSignInCase["callback"]>(
    "code",
    "code",
    "code",
    "code",
    "code",
    "code",
    "code",
    "code",
    "error",
    "no-code",
  ),
  token: azureTokenAnswerArb,
  renew: azureTokenAnswerArb,
});

function unsignedJwt(claims: Record<string, unknown>): string {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "none", typ: "JWT" })}.${part(claims)}.`;
}

function azureTokenBody(
  answer: AzureTokenAnswer,
  round: number,
): { status: number; body: unknown } {
  if (answer.status !== 200) {
    return {
      status: 400,
      body: {
        error: "invalid_grant",
        error_description: `AADSTS70008: The grant ${round} is invalid.`,
      },
    };
  }
  const claims = {
    tid: "tenant",
    oid: "11111111-1111-4111-8111-111111111111",
    ...(answer.name === null ? {} : { name: answer.name }),
    ...(answer.username === null ? {} : { preferred_username: answer.username }),
  };
  return {
    status: 200,
    body: {
      token_type: "Bearer",
      expires_in: answer.expiresIn,
      access_token: unsignedJwt({ ...claims, aud: "https://management.azure.com", round }),
      ...(answer.idToken ? { id_token: unsignedJwt({ ...claims, aud: "client", round }) } : {}),
      ...(answer.refreshToken ? { refresh_token: `azure-refresh-${round}` } : {}),
    },
  };
}

/** An authorize URL with its PKCE challenge replaced by whether it matches the verifier. */
function authorizeUrlOf(url: string): { url: string; params: [string, string][] } {
  const parsed = new URL(url);
  return {
    url: `${parsed.origin}${parsed.pathname}`,
    params: [...parsed.searchParams].map(([key, value]) =>
      key === "code_challenge" ? [key, "<challenge>"] : [key, value],
    ),
  };
}

/** The clock of the recorded run: 2026-12-03T09:00:00Z. */
const AZURE_NOW = Date.UTC(2026, 11, 3, 9, 0, 0);

/**
 * Observes the Azure Cloud_Sign_In on one input; `flowOptions` are passed to
 * `createAzureCloudSignInFlow` beside the clock.
 */
export async function observeAzureSignIn(
  input: AzureSignInCase,
  flowOptions: Omit<AzureCloudSignInFlowOptions, "now"> = {},
): Promise<unknown> {
  const requests: { url: string; method: string; form: Record<string, string> }[] = [];
  let challenge: string | undefined;
  let verifierMatches: boolean | null = null;
  let round = 0;
  const recordingFetch = async (url: string | URL, init?: RequestInit): Promise<Response> => {
    const form = Object.fromEntries(new URLSearchParams(String(init?.body ?? "")));
    const verifier = form["code_verifier"];
    if (verifier !== undefined) {
      verifierMatches = createHash("sha256").update(verifier).digest("base64url") === challenge;
      form["code_verifier"] = "<verifier>";
    }
    requests.push({ url: String(url), method: init?.method ?? "GET", form });
    round += 1;
    const answer = form["grant_type"] === "refresh_token" ? input.renew : input.token;
    const { status, body } = azureTokenBody(answer, round);
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  vi.stubGlobal("fetch", recordingFetch);
  try {
    const flow = createAzureCloudSignInFlow({ ...flowOptions, now: () => AZURE_NOW });
    const ctx: CloudSignInContext = {
      purpose: "connect",
      connection: {
        id: "azure-preservation" as ConnectionId,
        name: "Azure preservation",
        adapterType: "azure",
        credentials: {},
        capabilityRemovals: [],
        excludedResourceTypes: [],
        ...(input.endpoint === null ? {} : { endpoint: input.endpoint }),
      },
      settings: {
        options: {
          tenantId: input.tenantId,
          ...(input.clientId === null ? {} : { clientId: input.clientId }),
        },
        credentials:
          input.clientSecret === null ? {} : { clientSecret: new SecretValue(input.clientSecret) },
      },
      user: { issuer: "https://login.example.com", subject: "8d1f", displayName: "Ana Ruiz" },
      groups: [],
      pendingId: input.pendingId,
      callbackUrl: new URL("/auth/cloud/callback", input.publicUrl).href,
    };
    const begun = await flow.begin(ctx);
    if (begun.kind !== "redirect") {
      return { begin: begun.kind === "failed" ? begun : { kind: begun.kind }, requests };
    }
    challenge = new URL(begun.url).searchParams.get("code_challenge") ?? undefined;
    const query =
      input.callback === "code"
        ? new URLSearchParams({ code: "azure-code-1", state: input.pendingId })
        : input.callback === "error"
          ? new URLSearchParams({
              error: "access_denied",
              error_description: "AADSTS65004: The user declined to consent.",
              state: input.pendingId,
            })
          : new URLSearchParams({ state: input.pendingId });
    const step = await flow.callback(ctx, begun.flowState, query);
    const callback =
      step.kind === "connected"
        ? {
            kind: step.kind,
            identityName: step.identityName,
            expiresAt: step.expiresAt,
            renewable: step.renewable,
          }
        : step.kind === "failed"
          ? step
          : { kind: step.kind };
    let renewal: unknown = null;
    if (step.kind === "connected" && flow.renew !== undefined) {
      const renewed = await flow.renew(step.credentials);
      renewal =
        renewed.outcome === "ok"
          ? { outcome: renewed.outcome, expiresAt: renewed.expiresAt }
          : renewed;
    }
    return {
      begin: { kind: begun.kind, ...authorizeUrlOf(begun.url) },
      callback,
      renewal,
      requests,
      verifierMatches,
    };
  } finally {
    vi.unstubAllGlobals();
  }
}
