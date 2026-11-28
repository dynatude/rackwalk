// The access and audit sections that every started backend needs since access-and-audit
// (`validateConfig`, check 5). The tests and the benchmark that build a Backend_Configuration
// of their own add these sections, and run with the test option `plainHttpForTests` in place of a
// `server.tls` section, so they serve plain HTTP in-process.
//
// The Identity_Provider here is a placeholder that nothing contacts. The client secret is a
// Secret_Reference to the variable RACKWALK_TEST_OIDC_CLIENT_SECRET; `validateConfig` checks only
// its form, never its value. `createBackend` resolves it at startup unless the test option
// `identityProvider` gives the client (access-and-audit design choice 19), so a test that starts
// a backend without that option passes `TEST_ACCESS_ENV` in its `env`.

/** An `access` section that passes every startup check. */
export const TEST_ACCESS_CONFIG = {
  identityProvider: {
    issuer: "https://idp.test.invalid/realms/rackwalk",
    clientId: "rackwalk-test",
    clientSecret: { secretRef: { env: "RACKWALK_TEST_OIDC_CLIENT_SECRET" } },
  },
  roleGroups: { Member: ["rackwalk-users"], Administrator: ["rackwalk-admins"] },
} as const;

/**
 * The environment in which the client secret of `TEST_ACCESS_CONFIG` resolves; its value is a
 * placeholder that nothing contacts.
 */
export const TEST_ACCESS_ENV: Readonly<Record<string, string>> = Object.freeze({
  RACKWALK_TEST_OIDC_CLIENT_SECRET: "rackwalk-test-oidc-client-secret-placeholder",
});

/** An `audit` section that passes every startup check. */
export const TEST_AUDIT_CONFIG = { output: { stdout: true } } as const;

/**
 * The configuration with the test `access` and `audit` sections added, where it gives none of its
 * own. Non-object input is returned as it is, so tests of malformed input keep their input.
 */
export function withAccessAndAudit<T>(config: T): T {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    return config;
  }
  return { access: TEST_ACCESS_CONFIG, audit: TEST_AUDIT_CONFIG, ...config };
}
