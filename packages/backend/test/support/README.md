# Backend test support

Test-only code for `@rackwalk/backend`: the fixture Extension (`fixture-extension.ts`), the
fast-check arbitraries (`arb/`) that the unit, property, and integration tests share, and a fake
clock, fake timers, and a fake ticker for the adapter runtime (`fake-runtime.ts`), and the
`access` and `audit` sections that every Backend_Configuration of a test needs since
access-and-audit (`access-config.ts`), and an audit output in memory that records the Audit_Entry
lines and can be told to fail at `open()` or to reject the next writes (`memory-audit-output.ts`),
and a fake Identity_Provider that signs in a configured User or fails with a configured reason
(`fake-identity-provider.ts`), and a SessionStore with an in-memory AuditLog that starts a
Session of a given Role and returns its cookie header, for the server-level tests behind the
access gate (`test-session.ts`), and an in-process OpenID Connect issuer that serves discovery,
the JWKS, and the token endpoint through a `fetch` function for `OpenIdClient`'s `fetchForTests`,
checks the client secret and PKCE S256, signs ID tokens with `jose`, and can override `nonce`,
`iss`, and `aud` or fail the next discoveries (`test-issuer.ts`), and a self-signed ECDSA P-256
certificate for `localhost` and `127.0.0.1`, written as DER at test time because `node:crypto`
cannot make one, for the tests that start the server over TLS (`self-signed-certificate.ts`), and a whole
backend under `plainHttpForTests` with the fake Identity_Provider and an in-memory audit output,
which signs Users of a given Role in through `/auth/sign-in` and `/auth/callback` and returns the
`cookie` and `Origin` headers for requests and sockets, for the backend-level tests and the
benchmarks (`signed-in-backend.ts`), and an in-process `node:http` fake authorization server that
plays IAM Identity Center (OIDC `RegisterClient`, authorize, and `CreateToken`; SSO
`ListAccountRoles` and `GetRoleCredentials`) and Microsoft Entra ID (authorize and token with
refresh and the ARM scope check), checks PKCE S256, is configured with roles per account, refused
codes, and lifetimes, and records every request, for the AWS and Azure Cloud_Sign_In tests
(`fake-authorization-server.ts`).

Fakes of the AWS SDK (`AwsSdk`) and the Azure ARM APIs (`AzureApis`, through `createApis`) that
serve a given instance set to `AwsClient` and `AzureClient`, refuse chosen requests for lack of
permission, fail authentication, and record every request (`mock-aws-client.ts`,
`mock-azure-client.ts`), with the arbitraries of provider instances, read outcomes, and
permission answers for the Production_Adapter properties (`arb/provider.ts`).

For the storage properties of generic-resources: Inventories that mix Generic_Resources and
Storage_Resources with and without a status, resource listings with Storage_Type and left-out
lists, and mapping inputs whose Previous_Layout holds Storage_Resources as former Generic_Equipment
(`arb/storage.ts`), and the Generic module without Storage_Resource, Storage_Equipment, and
Storage_Rack (`generic-without-storage.ts`).

Nothing here is imported from `src/`, listed in `src/extensions/modules.ts`, or compiled into
`dist/`. The package `tsconfig.json` builds `src/` only.
