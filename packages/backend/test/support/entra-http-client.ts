// An HTTP client for `@azure/identity` credentials that reaches the fake authorization server
// (keyless-connections tasks.md, task 11.1). MSAL, under `@azure/identity`, refuses an authority
// that is not `https:`, while the fake serves plain HTTP on 127.0.0.1. The test therefore starts
// the fake with `azureAuthorityHost: ENTRA_TEST_AUTHORITY_HOST`, so that the fake's discovery
// documents, token issuers, and client assertion audiences name that host, and hands the
// credential this client, which sends each request for `{ENTRA_TEST_AUTHORITY_HOST}/<path>` to
// `{fake.azureServedHost}/<path>` over plain HTTP. Any other URL is refused, so no test reaches
// Entra ID.
import type { EntraAppCredentialOptions } from "../../src/adapters/azure/entra-app.js";
import type { FakeAuthorizationServer } from "./fake-authorization-server.js";

/** The `https:` authority host that the fake names in place of its own origin. */
export const ENTRA_TEST_AUTHORITY_HOST = "https://login.entra.test";

type HttpClient = NonNullable<EntraAppCredentialOptions["httpClient"]>;
type PipelineRequest = Parameters<HttpClient["sendRequest"]>[0];
type PipelineResponse = Awaited<ReturnType<HttpClient["sendRequest"]>>;
type HttpHeaders = PipelineResponse["headers"];

/** Response headers in the shape of `@azure/core-rest-pipeline`'s `HttpHeaders`. */
function headersOf(response: Response): HttpHeaders {
  const map = new Map<string, { name: string; value: string }>();
  response.headers.forEach((value, name) => {
    map.set(name.toLowerCase(), { name, value });
  });
  const headers: HttpHeaders = {
    get: (name) => map.get(name.toLowerCase())?.value,
    has: (name) => map.has(name.toLowerCase()),
    set: (name, value) => {
      map.set(name.toLowerCase(), { name, value: String(value) });
    },
    delete: (name) => {
      map.delete(name.toLowerCase());
    },
    toJSON: () => Object.fromEntries([...map.values()].map(({ name, value }) => [name, value])),
    *[Symbol.iterator]() {
      for (const { name, value } of map.values()) yield [name, value] as [string, string];
    },
  };
  return headers;
}

/** The HTTP client of the credentials under test, which sends Entra ID requests to the fake. */
export function entraTestHttpClient(fake: FakeAuthorizationServer): HttpClient {
  return {
    async sendRequest(request: PipelineRequest): Promise<PipelineResponse> {
      if (!request.url.startsWith(`${ENTRA_TEST_AUTHORITY_HOST}/`)) {
        throw new Error(`The test HTTP client refuses ${request.url}.`);
      }
      const url = `${fake.azureServedHost}${request.url.slice(ENTRA_TEST_AUTHORITY_HOST.length)}`;
      const body = request.body;
      const response = await fetch(url, {
        method: request.method,
        headers: request.headers.toJSON(),
        ...(typeof body === "string" ? { body } : {}),
      });
      return {
        request,
        status: response.status,
        headers: headersOf(response),
        bodyAsText: await response.text(),
      };
    },
  };
}

/** The credential options of the credentials under test: the fake, and no instance discovery. */
export function entraTestCredentialOptions(
  fake: FakeAuthorizationServer,
): EntraAppCredentialOptions {
  return { httpClient: entraTestHttpClient(fake), disableInstanceDiscovery: true };
}
