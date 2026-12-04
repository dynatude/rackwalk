# Implementation Plan: access-and-audit

## Overview

This plan adds sign-in, Roles, Cloud_Identities, and the Audit_Log to the existing workspace. hall-model and hall-view are built in `@rackwalk/contract`, `@rackwalk/backend`, and `@rackwalk/client`, so no task recreates a package, the hall data, or the client shell. The tasks add the new areas that the design names (`packages/backend/src/auth/`, `packages/backend/src/audit/`, `packages/client/src/access/`, and `packages/client/src/overlays/AccountPanel.tsx`) and change the existing modules that the design lists under "Backend, contract, and client changes this spec requires".

The order follows the design's split between pure cores and impure shells. The contract changes come first, then the Backend_Configuration checks, then the pure backend cores with their property tests: the Audit_Entry builder and the append-only Audit_Log, Role assignment and the access decision, the return path, the Session deadline, and the Cloud_Identity vault. The shells follow: the TLS server and the access gate, the State_Sync socket and the per-Role hall data views, the sign-in, Session, settings, and Cloud_Identity routes, and the wiring in `createBackend`, after which the existing backend tests sign in through a fake Identity_Provider. The client changes come last: the transport's ended-Session state, the activity reports, the Rackwalk_Settings stored on the backend, the Cloud_Sign_In popup, the AccountPanel, and the bootstrap.

Commands follow `rackwalk-tech.md` and always run once: `npm install`, `npm run build` (`tsc -b`), `npm run typecheck`, `npm test` (`vitest run`), and `npm run lint` (`biome check`). `npm run build` runs before `npm run typecheck` and `npm test`, because both use the build output of the workspace packages that a package imports. No task starts Vitest in watch mode, `tsc --watch`, `node --watch`, or the Vite dev server.

## Tasks

- [x] 1. Add the access types, the moved Rackwalk_Settings, and the configuration sections to the contract
  - [x] 1.1 Add the access types and the Permission_Matrix
    - New `packages/contract/src/access.ts`: `Role`, `ROLES`, the `RackwalkAction` union with one action per row of the Permission_Matrix, `PERMISSION_MATRIX`, `isPermitted(role, action)`, `permittedActions(role)`, `AUTH_PATHS`, `ACCESS_ROUTES`, `SESSION_ENDED_CLOSE_CODE` = 4401, `CloudIdentityStatus`, `SessionInfo`, `CloudIdentitiesMessage`, and `CloudSignInResultMessage`, as the design's Data Models give them (design choice 8)
    - Compile-time checks at the end of the file, as `connection.ts` makes for `CloudConnectionStatus`, that `CloudIdentityStatus` and `SessionInfo` are JSON and that `CloudIdentityStatus` holds only scalars and the Cloud_Sign_In descriptor
    - Export the module from `packages/contract/src/index.ts`
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 3.4, 3.9_
  - [x] 1.2 Move the Rackwalk_Settings into the contract
    - New `packages/contract/src/settings.ts`: move `RackwalkSettings`, `WALKING_SPEED_RANGE`, `COMPONENT_DRAW_DISTANCE_RANGE`, `FOCUS_SWITCH_KEY_MAX_LENGTH`, and `DEFAULT_SETTINGS` unchanged from `packages/client/src/settings/settings.ts`, and add `rackwalkSettingsSchema`, a strict Zod object with those ranges whose `viewLayersOn` is a record of at most 256 entries with keys of 1 to 128 characters (design choice 15)
    - Export the module from `packages/contract/src/index.ts`; `packages/client/src/settings/settings.ts` re-exports the moved names and keeps `sanitizeSettings` and `applyPatch`, so the existing client settings tests pass unchanged
    - _Requirements: 1.15, 1.16_
  - [x] 1.3 Add the session messages to the wire and make the Cloud_Sign_In descriptor nullable
    - `packages/contract/src/wire.ts`: `StateSyncServerMessage` gains `CloudIdentitiesMessage` and `CloudSignInResultMessage`, with the type guards `isCloudIdentitiesMessage` and `isCloudSignInResultMessage`; keep the compile-time JSON checks passing
    - `packages/contract/src/adapter.ts`: `CloudAdapter.cloudSignIn` becomes `CloudSignInDescriptor | null` for a Cloud_Adapter that offers no Cloud_Sign_In (decisions item 35); the Simulated_Adapter keeps `SIMULATED_CLOUD_SIGN_IN`; update every backend and client reader of `cloudSignIn` so that `npm run build` passes
    - _Requirements: 3.1, 3.9, 3.11_
  - [x] 1.4 Add the access, audit, TLS, and Cloud_Sign_In sections to the Backend_Configuration schema
    - `packages/contract/src/schemas/backend-config.ts`: the optional `access` section (`identityProvider` with `issuer`, `clientId`, `clientSecret` as a `credentialConfigSchema` value, `scopes`, `groupsClaim` default `groups`, `displayNameClaims` default `name`, `preferred_username`, `email`; `roleGroups` for Member and Administrator; `sessionIdleTimeoutMinutes`; `sessionMaxLifetimeHours`), the optional `audit.output` (`{ file }` or `{ stdout: true }`), `server.publicUrl`, `server.trustProxy` (`false` by default, or a list of proxy addresses), and `server.tls` (`certificateFile` and `privateKey` as a `credentialConfigSchema` value), as "Backend_Configuration additions" gives them
    - An optional `cloudSignIn` on each Cloud_Connection with scalar `options` and named `credentials`, each a `credentialConfigSchema` value (design choice 16)
    - `CORE_SETTING_RANGES` gains Session_Idle_Timeout (5 to 480, unit `minutes`, default 30) and Session_Max_Lifetime (1 to 168, unit `hours`, default 12), with the units `minutes` and `hours` in the range message
    - Keep `z.toJSONSchema` generation and the existing schema tests passing
    - _Requirements: 3.12, 5.1, 5.2, 5.3, 5.4, 5.6_
  - [x] 1.5 Write unit tests for the contract additions
    - `packages/contract/src/access.test.ts`: each Role's permitted actions match the rows of the Permission_Matrix in `requirements.md`, and `permittedActions` lists exactly the permitted ones
    - `packages/contract/src/settings.test.ts`: `DEFAULT_SETTINGS` passes `rackwalkSettingsSchema`; out-of-range values, unknown keys, and an oversized `viewLayersOn` are rejected
    - `packages/contract/src/wire.test.ts` additions: the two new type guards accept their messages and reject the other server messages
    - A schema test beside `backend-config.ts`: the example sections parse, and a Session_Idle_Timeout of 4 or 481 minutes and a Session_Max_Lifetime of 0 or 169 hours are out of range with the unit in the message
    - _Requirements: 1.16, 2.3, 3.9, 5.2_

- [x] 2. Check the new settings at startup and treat Cloud_Sign_In secrets as credentials
  - [x] 2.1 Add the new startup faults to `validateConfig`
    - `packages/backend/src/config/validate-config.ts`: the faults `access-not-configured` (no `access` or no `identityProvider`), `role-groups-empty`, `audit-output-not-configured`, and `tls-not-configured` (no `server.tls`, unless the caller passes the test option `plainHttpForTests`); a `publicUrl` that does not use `https` outside `plainHttpForTests`; and the existing `plain-text-credential` and `config-setting-out-of-range` checks extended to the client secret, the TLS private key, every Cloud_Sign_In secret, and the two Session settings
    - Every message names the setting or the Secret_Reference through `describeSecretReference` and holds no credential value
    - `packages/backend/src/config/secrets.ts`: add `SecretText`, which wraps a string like `SecretValue` and prints as `[redacted]` through `String`, `JSON.stringify`, and `util.inspect`
    - _Requirements: 1.9, 3.12, 5.1, 5.2, 5.4, 5.6_
  - [x] 2.2 Resolve the Cloud_Sign_In secrets with the Cloud_Connection's credentials
    - `packages/backend/src/inventory/inventory-service.ts`: resolve the `cloudSignIn.credentials` of a Cloud_Connection together with its own credentials before each authentication attempt, so that an unreadable one marks the Cloud_Connection Unavailable as hall-model Requirement 1, criterion 23 states; the resolved values reach the Cloud_Sign_In flow only (task 5.3), never the Cloud_Adapter's read requests
    - _Requirements: 3.12_
  - [x] 2.3 Write unit tests for the configuration checks
    - `validate-config.test.ts` additions: one case per new fault, a Session setting out of range with the unit in the message, a plain-text client secret, TLS private key, and Cloud_Sign_In secret each report the setting name without the value, and a group listed under both Roles is accepted
    - `inventory-service.test.ts` addition: an unreadable Cloud_Sign_In secret marks the Cloud_Connection Unavailable, and the recorded error names the Secret_Reference only
    - _Requirements: 3.12, 5.1, 5.2, 5.4, 5.6_

- [x] 3. Implement the Audit_Log
  - [x] 3.1 Implement the Audit_Entry builder
    - New `packages/backend/src/audit/audit-entry.ts`: `AuditEventType`, `AuditOutcome`, `AuditEntryId`, the `AuditEvent` union of this spec's events (each with the fields its entry needs and no field of a secret type), `AuditEntry` as the Data Models give it, the pure `buildAuditEntry(event, id, now)`, and the pure `auditLine(entry)`, one JSON line ending in `\n`
    - The outcome comes from a fixed table per event type: `sign-in-failed` Failed, `session-timeout` Timed_Out, `authorization-error` Rejected, every other event of this spec Succeeded; the timestamp is ISO 8601 UTC with milliseconds; the Role is `null` where no Role exists yet (Open point 6); a failed sign-in without an identity records `unknown`; the reason of a failed sign-in is the Identity_Provider error or that the groups map to no Role (design choice 13)
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.9_
  - [x] 3.2 Implement the audit outputs
    - New `packages/backend/src/audit/audit-output.ts`: the `AuditOutput` interface, `FileAuditOutput` (opened at `open()` with the flags `a`, each line written through the file handle and accepted when `datasync()` resolves), and `StdoutAuditOutput` (accepted when the `process.stdout.write` callback reports no error) (design choice 12)
    - New `packages/backend/test/support/memory-audit-output.ts`: `MemoryAuditOutput`, which records lines and can be told to reject the next writes or to fail at `open()`
    - _Requirements: 4.6, 4.8, 5.6_
  - [x] 3.3 Implement the AuditLog queue
    - New `packages/backend/src/audit/audit-log.ts`: `AuditLog` with `write(event)` and `close()` only, no read, update, or delete; writes pass through one promise queue in order; the entry identifier is `crypto.randomUUID()`; the clock comes from the `Clock` of `adapters/runtime.ts`
    - `write` resolves `{ ok: true, id }` only after the output accepted the line and `{ ok: false }` otherwise; a failure is recorded as an `audit-write-failed` problem naming the event type and the error code only, and the queue goes on with the next record
    - _Requirements: 4.6, 4.7, 4.8_
  - [x] 3.4 Write the audit event arbitraries
    - New `packages/backend/test/support/arb/audit-events.ts`: `arbAuditEvent` covering every event type of this spec, with and without a target, a reason, a Cloud_Identity name, a Role, and an identity, and with reason texts that hold control characters and secret-looking values; plus a set of known secret strings that the property tests check for
    - _Requirements: 4.1, 4.4, 4.9_
  - [x] 3.5 Write property test for the Audit_Entry builder
    - `packages/backend/src/audit/audit-entry.property.test.ts`
    - **Property 12: The Audit_Entry builder sets the outcome, redacts secrets, and records the required fields**
    - **Validates: Requirements 4.1, 4.4, 4.5, 4.9**
  - [x] 3.6 Write property test for the append-only audit output
    - `packages/backend/src/audit/audit-log.append-only.property.test.ts`, against `MemoryAuditOutput` with generated rejections
    - **Property 13: The audit output is append-only and ordered**
    - **Validates: Requirements 4.6, 4.7, 4.8**
  - [x] 3.7 Write unit tests for the audit outputs and the queue
    - `packages/backend/src/audit/audit-output.test.ts`: a temporary file keeps earlier lines after a reopen, a write is accepted only after `datasync()`, a file that cannot be opened rejects `open()`, and a failing `process.stdout.write` callback reports the write as failed
    - `packages/backend/src/audit/audit-log.test.ts`: a failed write is reported to the writer, the next write still lands, the problem names the event type and error code only, and the `AuditLog` object offers no read, update, or delete member
    - _Requirements: 4.6, 4.7, 4.8, 5.6_

- [x] 4. Implement Role assignment, the access decision, the return path, and Sessions
  - [x] 4.1 Implement Role assignment and the access decision
    - New `packages/backend/src/auth/roles.ts`: the pure `assignRole(groups, roleGroups)`: Administrator when any group maps to Administrator, else Member when any maps to Member, else no Role; exact, case-sensitive group names (design choice 7)
    - New `packages/backend/src/auth/decide-access.ts`: `AccessDeclaration` (`public`, `session`, `action`, `page`), `AccessDecision`, and the pure `decideAccess(declaration, session)` of design choice 3, which reads `isPermitted` from the contract
    - _Requirements: 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4_
  - [x] 4.2 Implement the return-path check
    - New `packages/backend/src/auth/return-to.ts`: the pure `safeReturnTo(value)` of "Sign-in routes": keeps a value that starts with one `/`, does not start with `//` or `/\` or `/auth/`, holds no control character or backslash, and has at most 2,048 characters; anything else becomes `/`
    - _Requirements: 1.1, 1.11_
  - [x] 4.3 Implement the SessionStore and the Session deadline
    - New `packages/backend/src/auth/session-store.ts`: `UserId` (the JSON of `[issuer, subject]`), `UserIdentity`, `SessionKey`, `Session`, `SessionLimits`, `SessionEndCause`, the pure `sessionDeadline(session, limits)`, and the `SessionStore` of "SessionStore and the sweeper"
    - `start` draws 32 random bytes for the cookie value and a separate random `tag`, and keys the record by the base64url SHA-256 of the cookie value, so each sign-in gets a new Session identifier (design choice 2); `lookup` ends a Session whose deadline has passed; `recordActivity` moves only `lastActivityAt`; `recordRequest` keeps the most recent client IP address
    - `end` runs the steps of design choice 5 through injected narrow collaborators: write the Audit_Entry (`session-timeout` Timed_Out for the two timeouts, `sign-out` Succeeded, `session-end` Succeeded with the reason "The Rackwalk_Backend stopped." for a stop), then delete the record, end the Session's Cloud_Identities, and close its State_Sync sockets; a failed audit write is logged and the Session still ends
    - `sweep(now)` ends every Session past its deadline and `endAll` ends every Session (design choice 20); the clock and timers come from `adapters/runtime.ts`
    - _Requirements: 1.3, 1.7, 1.8, 1.13, 1.14, 3.6, 4.1_
  - [x] 4.4 Write the access arbitraries
    - New `packages/backend/test/support/arb/access.ts`: group lists and group-to-Role mappings (overlapping, empty, and case-differing names included), access declarations of every kind over every `RackwalkAction`, Session states (none, or a Session with a Role), Session limits within the configured ranges, and sequences of activity reports with their times
    - _Requirements: 1.3, 1.4, 1.5, 1.7, 1.14, 2.3_
  - [x] 4.5 Write property test for the access decision
    - `packages/backend/src/auth/decide-access.matrix.property.test.ts`, against a reference table built from the Permission_Matrix in `requirements.md`
    - **Property 1: The access decision matches the Permission_Matrix**
    - **Validates: Requirements 1.1, 1.2, 2.1, 2.2, 2.3**
  - [x] 4.6 Write property test for viewing and Cloud_Identity access
    - `packages/backend/src/auth/decide-access.every-role.property.test.ts`
    - **Property 2: Every signed-in User may view every Data_Hall and use a Cloud_Identity**
    - **Validates: Requirements 2.4**
  - [x] 4.7 Write property test for Role assignment
    - `packages/backend/src/auth/roles.property.test.ts`
    - **Property 3: Role assignment from Identity_Provider groups**
    - **Validates: Requirements 1.3, 1.4, 1.5**
  - [x] 4.8 Write property test for the return path
    - `packages/backend/src/auth/return-to.property.test.ts`, over arbitrary strings and generated near-miss paths (`//host`, `/\host`, `/auth/x`, control characters, 2,049 characters)
    - **Property 6: The return path stays on Rackwalk**
    - **Validates: Requirements 1.1, 1.11**
  - [x] 4.9 Write property test for the Session deadline
    - `packages/backend/src/auth/session-store.deadline.property.test.ts`, on the fake clock of `test/support/fake-runtime.ts`
    - **Property 4: Session deadline is the earlier of the two limits, moved only by activity**
    - **Validates: Requirements 1.7, 1.14**
  - [x] 4.10 Write unit tests for the SessionStore
    - `packages/backend/src/auth/session-store.test.ts`: the store keeps only the hash of the cookie value; two sign-ins give two Session identifiers; `end` writes its Audit_Entry before deleting the record, ends the Cloud_Identities, and closes the sockets; a failed audit write still ends the Session; `sweep` ends an idle Session and a Session at its maximum lifetime with Timed_Out entries that carry the last client IP address; `endAll` writes one `session-end` entry per Session
    - _Requirements: 1.7, 1.8, 1.13, 1.14, 4.1_

- [x] 5. Implement the Cloud_Identity vault and the Cloud_Sign_In flows
  - [x] 5.1 Implement the Cloud_Identity credentials wrapper
    - New `packages/backend/src/auth/cloud-identity/credentials.ts`: `CloudCredentials`, which holds its value in a private field, gives it only through `reveal()`, and prints as `[redacted]` through `String`, `JSON.stringify`, and `util.inspect` (design choice 11)
    - _Requirements: 3.4, 3.14, 4.9_
  - [x] 5.2 Implement the vault
    - New `packages/backend/src/auth/cloud-identity/vault.ts`: `VaultRecord`, `VaultState`, `VaultEvent`, the pure `vaultReduce(state, event)`, the pure `renewAt(issuedAt, expiresAt) = expiresAt - min(5 minutes, (expiresAt - issuedAt) / 2)`, and the `CloudIdentityVault` shell with `status`, `connect`, `disconnect`, `endSession`, and `credentialsFor(key, userId, connectionId)`, which returns the credentials of a `connected` record only when the Session belongs to that User (design choice 11)
    - The shell schedules renewal where the flow renews without the User and retries a failed renewal every 30 seconds until the expiry; at the expiry a record that was not renewed becomes `expired` and its credentials are deleted; a disconnect or the end of a Session deletes the record and calls the flow's `revoke` where it has one, waiting at most 5 seconds and logging a failure by error code only; each connect, renewal failure, expiry, and removal is reported through an injected listener, which task 9.1 turns into the Audit_Entry and the status push
    - The vault writes nothing to SQLite, a file, or a log
    - _Requirements: 3.2, 3.5, 3.6, 3.7, 3.8, 3.13, 3.14_
  - [x] 5.3 Implement the Cloud_Sign_In flow interface and the simulated flow
    - New `packages/backend/src/auth/cloud-identity/flow.ts`: `CloudSignInFlow`, `CloudSignInContext`, `CloudSignInStep`, `ResolvedCloudSignInSettings`, and the pending sign-in store (10 minutes, at most 1,000 at a time with the oldest dropped first, each owned by the Session that started it, so a lookup from another Session finds nothing) (design choice 10)
    - New `packages/backend/src/auth/cloud-identity/simulated-flow.ts`: answers `connected` at once with the Cloud_Identity name `Simulated identity of <displayed name>`, no expiry, and credentials that carry the User identity and groups for vm-operations
    - _Requirements: 3.2, 3.3, 3.11, 3.12_
  - [x] 5.4 Give each Cloud_Connection its Cloud_Sign_In flow
    - `packages/backend/src/adapters/factory.ts`: return at most one `CloudSignInFlow` per Cloud_Connection beside its Cloud_Adapter, the simulated flow for the Simulated_Adapter; a Cloud_Adapter without a flow reports `cloudSignIn: null`
    - _Requirements: 3.1, 3.3_
  - [x] 5.5 Write the vault event arbitraries
    - New `packages/backend/test/support/arb/vault-events.ts`: sequences of vault events across several Sessions, Users, and Cloud_Connections, including events for absent pairs, connects after expiry and disconnect, and issue and expiry times with the issue time before the expiry time
    - _Requirements: 3.6, 3.7, 3.13_
  - [x] 5.6 Write property test for vault isolation
    - `packages/backend/src/auth/cloud-identity/vault.isolation.property.test.ts`
    - **Property 7: The Cloud_Identity vault keeps each User's credentials to that User and Cloud_Connection**
    - **Validates: Requirements 3.5, 3.6, 3.11, 3.13**
  - [x] 5.7 Write property test for vault transitions
    - `packages/backend/src/auth/cloud-identity/vault.reduce.property.test.ts`
    - **Property 8: Vault transitions are a function of the event sequence**
    - **Validates: Requirements 3.2, 3.6, 3.8**
  - [x] 5.8 Write property test for the renewal time
    - `packages/backend/src/auth/cloud-identity/vault.renew-at.property.test.ts`
    - **Property 9: Renewal happens before expiry**
    - **Validates: Requirements 3.7**
  - [x] 5.9 Write unit tests for the credentials, the vault shell, and the flows
    - `credentials.test.ts`: `String`, `JSON.stringify`, `util.inspect`, and template literals print `[redacted]`
    - `vault.test.ts` on the fake clock: renewal before expiry, a failed renewal retried every 30 seconds, expiry marks the record expired and reports it, revocation on disconnect and Session end with the 5-second limit, and a revocation failure still deletes the credentials
    - `flow.test.ts`: a pending sign-in expires after 10 minutes, the oldest is dropped beyond 1,000, and a lookup from another Session finds nothing; `simulated-flow.test.ts`: the name and the carried User and groups
    - `factory.test.ts` additions: the Simulated_Adapter's Cloud_Connection gets the simulated flow
    - _Requirements: 3.2, 3.4, 3.6, 3.7, 3.8, 3.11_

- [x] 6. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 7. Put the TLS server, the access gate, and the per-Role hall data views in front of the existing routes
  - [x] 7.1 Add the new backend dependencies
    - `packages/backend/package.json`: `openid-client` 6.9.1 and `@fastify/cookie` 11.1.5 in `dependencies`, and `jose` 6.2.18 in `devDependencies` for the test issuer (design, "Backend, contract, and client changes"); run `npm install` once, which updates the committed `package-lock.json`
    - _Requirements: none directly; these are the libraries of design choices 1 and 2_
  - [x] 7.2 Implement the access gate
    - `packages/backend/src/server/http-errors.ts`: the 401 and 403 error bodies
    - New `packages/backend/src/auth/gate.ts`: a global `onRequest` hook that reads `__Host-rackwalk-session` through `@fastify/cookie`, looks the Session up, decorates `request.session`, applies `decideAccess` to the route's `config.access` (a request outside `/api/` and `/auth/` is `{ kind: "page" }`), and calls `recordRequest`; a page without a Session is a 302 to `/auth/sign-in?returnTo=<path and query>`, an API request or State_Sync upgrade without a Session is a 401, and a forbidden request writes exactly one `authorization-error` Audit_Entry (action, target from the route parameters, Rejected, "The Role <Role> is not permitted to <action text>.") and answers 403 before any handler runs
    - The Origin check of design choice 4: every `POST`, `PUT`, `PATCH`, and `DELETE`, and every State_Sync upgrade, whose `Origin` is absent or differs from `server.publicUrl` is a 403 logged with the method and path only, without an Audit_Entry
    - An `onRoute` hook that throws at startup for a route under `/api/` or `/auth/` without `config.access` (design choice 3)
    - New `packages/backend/test/support/test-session.ts`: builds a `SessionStore` with an in-memory `AuditLog` and starts a Session of a given Role, returning the cookie header, for the server-level tests
    - _Requirements: 1.1, 1.2, 2.1, 2.2, 4.3_
  - [x] 7.3 Serve over TLS and register the gate in the server
    - `packages/backend/src/server/create-server.ts`: Node's `https` server with `minVersion: "TLSv1.2"`, the certificate chain and the resolved private key passed in by the caller, `Strict-Transport-Security: max-age=31536000` on every response, `trustProxy` from `server.trustProxy`, `@fastify/cookie`, and the gate of task 7.2 registered before every route; the test option `plainHttpForTests` turns TLS off (design choices 14 and 18); the cookie header stays redacted in the request log
    - Update `create-server.static.test.ts`, `hall-routes.test.ts`, `hall-endpoints.requirements.test.ts`, and `scoped-updates.integration.test.ts` to send a Session cookie from `test/support/test-session.ts`, so they pass
    - _Requirements: 1.1, 1.2, 1.9_
  - [x] 7.4 Bind State_Sync sockets to their Session
    - New `packages/backend/src/auth/session-clients.ts`: `SessionClients` with `add`, `remove`, `send`, and `closeAll`, which unregisters each socket from the hub and closes it with `SESSION_ENDED_CLOSE_CODE` and the reason "The Session has ended."
    - `packages/backend/src/server/state-sync-socket.ts`: an upgrade without a valid Session is accepted and closed at once with 4401, without registration; an upgrade with a Session registers the socket with the hub under the Session's view and with `SessionClients`, and removes it from both on close; the route declares `view-data-halls`
    - Update `state-sync-socket.test.ts` so it passes with a Session cookie
    - _Requirements: 1.10, 1.13, 2.4_
  - [x] 7.5 Project State_Sync updates per view
    - `packages/backend/src/sync/project.ts`: `HallDataView`, the pure `redactStatus(status, view)`, and `projectUpdate(update, openDataHalls, view)`, which for the `member` view replaces each `connection-status` change by one without `unavailableError` and for the `administrator` view returns what it returns today
    - `packages/backend/src/sync/hub.ts`: `register(client, view)` and the grouping key `[view, sortedRelevantHalls]`, so each update is projected and serialized at most twice per group of open Data_Halls (design choice 9)
    - Update `project.test.ts`, `project.property.test.ts`, and `hub.test.ts` to the new signatures so they pass
    - _Requirements: 2.6_
  - [x] 7.6 Serve the hall data per view and declare the hall data routes
    - `packages/backend/src/hall-data/hall-data-service.ts`: `layoutAndState(id, view)`, which builds the `member` JSON and gzip Buffers only while the Cloud_Connection_Status carries an `unavailableError` and otherwise shares the `administrator` Buffers
    - `packages/backend/src/server/hall-routes.ts`: every hall data route and the search route declare `{ kind: "action", action: "view-data-halls" }`, and the Layout-and-state route takes the view from `request.session` (`administrator` exactly when the Role's permitted actions include `view-administrator-records`)
    - Update `hall-data-service.test.ts` and `hall-data-service.consistency.property.test.ts` to the new signature so they pass
    - _Requirements: 2.4, 2.6_
  - [x] 7.7 Write property test for the per-view redaction
    - `packages/backend/src/sync/project.redaction.property.test.ts`, with Cloud_Connection_Status values with and without `unavailableError` generated in `packages/backend/test/support/arb/connection-status.ts` (or the existing status arbitrary where one exists)
    - **Property 10: The Unavailable error reaches only the Administrator view**
    - **Validates: Requirements 2.6**
  - [x] 7.8 Write property test for the authorization-error entries
    - `packages/backend/src/auth/gate.authorization-entry.property.test.ts`: generated `action` routes and Roles through Fastify's `inject`, with a `MemoryAuditOutput` and a handler that records whether it ran
    - **Property 14: Exactly one authorization-error entry per denied request**
    - **Validates: Requirements 2.2, 4.3**
  - [x] 7.9 Write unit tests for the gate, the server, the socket, and the views
    - `gate.test.ts`: a page without a cookie is a 302 with the path and query in `returnTo`; an `/api` request without a cookie is a 401; a cross-origin `POST` and a State_Sync upgrade without `Origin` are a 403 without an Audit_Entry; a route under `/api/` without `config.access` makes server creation reject
    - New `create-server.test.ts`: HSTS on every response and the `onRoute` declaration check; `state-sync-socket.test.ts` additions: an upgrade without a Session closes with 4401 and is never registered
    - `hub.test.ts` additions: a Member and an Administrator with the same open Data_Halls fall into two groups; `hall-data-service.test.ts` additions: a Member's Layout-and-state response omits `unavailableError` and an Administrator's carries it, and both views share Buffers while no error is recorded
    - _Requirements: 1.1, 1.2, 1.13, 2.6_

- [x] 8. Implement the sign-in, Session, settings, and Cloud_Identity routes
  - [x] 8.1 Implement the Identity_Provider client
    - New `packages/backend/src/auth/identity-provider.ts`: `IdentityProviderClient`, `SignInStart`, `PendingSignIn`, `SignInCompletion`, and `OpenIdClient` over `openid-client` 6.9.1 (`discovery`, `buildAuthorizationUrl` with PKCE S256, `state`, and `nonce`, `authorizationCodeGrant`, `buildEndSessionUrl`) (design choice 1)
    - Discovery runs at the first sign-in and is cached; a failed discovery fails that sign-in with a fixed reason and is retried at the next one; the groups come from `groupsClaim` and the displayed name from the first present claim of `displayNameClaims`; an `error` and `error_description` in the callback and an error of the token exchange become `failed` with the provider's text cut to 500 characters with control characters removed
    - New `packages/backend/test/support/fake-identity-provider.ts`: a fake `IdentityProviderClient` that the tests and the benchmark configure with an identity, groups, or a failure
    - _Requirements: 1.3, 1.6, 4.5_
  - [x] 8.2 Implement the sign-in routes and pages
    - New `packages/backend/src/auth/pages.ts`: the denial page, the signed-out page, and the Cloud_Sign_In result page (which closes itself), short server-rendered HTML with every inserted text HTML-escaped, loading no script or client asset except the result page's inline close
    - New `packages/backend/src/auth/sign-in-routes.ts`: `GET /auth/sign-in`, `GET /auth/callback`, `POST /auth/sign-out`, and `GET /auth/signed-out` as "Sign-in routes" gives them: pending sign-ins kept 10 minutes, at most 10,000, oldest dropped, under the `__Host-rackwalk-sign-in` cookie; a single-use match of the query `state` and the cookie; `assignRole`; the denial page with a `sign-in-failed` Audit_Entry for a failure, for no Role, and for a callback without a matching pending sign-in; `SessionStore.start`, a `sign-in` Audit_Entry, the `__Host-rackwalk-session` cookie (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`), and a 303 to `safeReturnTo(returnTo)` for a success; sign-out ends the Session, clears the cookie, and answers `{ redirectTo }` with the end-session URL or `/auth/signed-out`
    - _Requirements: 1.1, 1.3, 1.4, 1.5, 1.6, 1.8, 4.1, 4.5_
  - [x] 8.3 Store the Rackwalk_Settings per User
    - `packages/backend/src/storage/storage.ts` and `packages/backend/src/storage/sqlite-storage.ts`: `loadSettings(userId)` and `saveSettings(userId, settings, now)` over the `user_settings` table of "Backend: SQLite"; a row whose schema version differs or whose JSON fails `rackwalkSettingsSchema` reads as not found with a problem, as `readStoredLayoutRow` treats layouts, and the next save replaces it
    - _Requirements: 1.15, 1.16_
  - [x] 8.4 Implement the Session routes
    - New `packages/backend/src/auth/session-routes.ts`: `GET /api/session` with a `SessionInfo` builder (displayed name, Role, `permittedActions`, the vault's Cloud_Identity status for every Cloud_Connection, the stored Rackwalk_Settings or `null`, the Session_Idle_Timeout in milliseconds, and the `sessionTag`), `POST /api/session/activity` (no body, 204, `recordActivity` at the time of receipt), and `PUT /api/settings` (the whole `RackwalkSettings`, at most 16 KiB, 204 or 400 with a fixed message); all `{ kind: "session" }` with `cache-control: no-store`
    - _Requirements: 1.12, 1.15, 1.16, 2.5, 3.4, 3.9_
  - [x] 8.5 Implement the Cloud_Identity routes
    - New `packages/backend/src/auth/cloud-identity/routes.ts`: `GET /auth/cloud/:connectionId/start`, `GET /auth/cloud/callback`, `POST /auth/cloud/choose`, and `DELETE /api/cloud-identities/:connectionId`, all `{ kind: "action", action: "use-cloud-identity" }`, as "CloudSignInFlow, the vault, and the Cloud_Identity routes" gives them
    - The start route answers the result page "This Cloud_Connection offers no cloud sign-in." where there is no flow, and resolves the Cloud_Sign_In secrets through the `SecretResolver`, failing with a reason that names the Secret_Reference when one is unreadable; a `redirect` step carries the pending identifier as the OAuth `state`; a `choose` step renders the form page
    - On `connected`: `vault.connect`, a `cloud-sign-in` Audit_Entry with the Cloud_Identity name, and a `cloud-identities` message through `SessionClients`; on `failed`: the vault unchanged, a `cloud-sign-in-failed` Audit_Entry with the reason, and a `cloud-sign-in-result` message; a disconnect writes `cloud-identity-disconnected` and pushes the status
    - _Requirements: 3.1, 3.2, 3.3, 3.6, 3.11, 3.12, 4.2_
  - [x] 8.6 Write property test for the credential-free SessionInfo
    - `packages/backend/src/auth/session-routes.session-info.property.test.ts`, over generated vault states and Sessions, checking the serialized `SessionInfo` and `CloudIdentityStatus` against the revealed credentials, the Secret_References, and the ID token
    - **Property 11: Cloud_Identity status and SessionInfo carry no credential**
    - **Validates: Requirements 3.4, 3.9**
  - [x] 8.7 Write property test for the Rackwalk_Settings round trip
    - `packages/backend/src/storage/sqlite-storage.settings.property.test.ts`, with `RackwalkSettings` inside and outside their ranges and arbitrary values generated in `packages/backend/test/support/arb/settings.ts`
    - **Property 15: Rackwalk_Settings round-trip through storage and validation**
    - **Validates: Requirements 1.15, 1.16**
  - [x] 8.8 Write unit tests for the Identity_Provider client
    - `identity-provider.test.ts`: `OpenIdClient` against an in-process test issuer whose keys and ID tokens are built with `jose`: the authorization URL carries PKCE S256, `state`, and `nonce`; a wrong nonce, issuer, or audience fails; an `error_description` with control characters and 600 characters is cut and cleaned; a failed discovery fails one sign-in and the next one retries
    - _Requirements: 1.3, 1.6_
  - [x] 8.9 Write unit tests for the sign-in routes and pages
    - `sign-in-routes.test.ts` against the fake Identity_Provider: the redirect and the sign-in cookie; a callback whose `state` differs from the cookie fails without a token exchange; a pending sign-in is single-use; groups mapping to no Role give the denial page and a `sign-in-failed` entry with that reason; a success sets the Session cookie attributes and redirects to the safe return path; sign-out answers the end-session URL or `/auth/signed-out`
    - `pages.test.ts`: inserted text is HTML-escaped and the denial page asks the person to contact an Administrator
    - _Requirements: 1.3, 1.5, 1.6, 1.8, 4.1, 4.5_
  - [x] 8.11 Send Cognito's own sign-out parameters where the issuer is a Cognito user pool
    - In `packages/backend/src/auth/identity-provider.ts`, `endSessionUrl` checks whether the configured issuer is a Cognito user pool: an `https` URL with host `cognito-idp.<region>.amazonaws.com` and a path of one segment, the pool id. For such an issuer it returns the discovered `end_session_endpoint` with the query parameters `client_id` (the configured client id) and `logout_uri` (`input.postLogoutRedirectUri`) and no `id_token_hint`. Every other issuer keeps `buildEndSessionUrl` with `id_token_hint` and `post_logout_redirect_uri`. A missing `end_session_endpoint` or a failed discovery still returns `undefined`, and the method still never throws (design choice 1)
    - Unit tests in `packages/backend/src/auth/identity-provider.test.ts`: a Cognito user pool issuer gets `client_id` and `logout_uri` on the discovered endpoint and no `id_token_hint` or `post_logout_redirect_uri`; a non-Cognito issuer keeps the standard parameters; a host that only resembles Cognito (for example `cognito-idp.us-east-1.amazonaws.com.example.com`, or an `http` URL) keeps the standard form
    - Update the code comment in `packages/backend/src/auth/sign-in-routes.ts` that describes the sign-out answer so it mentions the Cognito form
    - _Requirements: 1.8_
  - [x] 8.10 Write unit tests for the Session, settings, and Cloud_Identity routes
    - `session-routes.test.ts`: `GET /api/session` for a Member and an Administrator, the activity report moves the idle deadline, `PUT /api/settings` stores valid settings and answers 400 for invalid or oversized ones, and every response carries `no-store`
    - `cloud-identity/routes.test.ts`: the simulated flow connects at once with its name and entry; a `choose` step with several roles; a failed flow leaves the vault unchanged and sends the reason; an unreadable Cloud_Sign_In secret names the Secret_Reference; a callback from another Session finds nothing; disconnect removes the credentials and writes its entry
    - `sqlite-storage.test.ts` additions: a row with another schema version reads as not found with a problem
    - _Requirements: 1.12, 1.16, 2.5, 3.2, 3.6, 3.11, 4.2_

- [x] 9. Wire the Auth_Service and the Audit_Log into the Rackwalk_Backend
  - [x] 9.1 Add the startup step, the wiring, and the stop order to `createBackend`
    - `packages/backend/src/backend.ts`: a step between the Cloud_Connections and the storage that resolves the Identity_Provider client secret and the TLS private key through their Secret_References, reads the certificate file, and opens the audit output; the faults `client-secret-unreadable`, `tls-unreadable`, and `audit-output-unwritable` are reported through `startupFaultReport` without any credential value (design choice 19)
    - Build the `AuditLog`, the `SessionStore` with the 1-second sweeper, the `CloudIdentityVault`, `SessionClients`, the flows from the adapter factory, and the routes of tasks 8.2, 8.4, and 8.5; connect the vault's listener to the Cloud_Identity Audit_Entries (`cloud-identity-expired` among them) and the `cloud-identities` push; give later specs the vault's `credentialsFor`
    - `stop()` ends every Session through `endAll`, then closes the server, then closes the audit output (design choice 20)
    - Test-only options that no Backend_Configuration can set: `plainHttpForTests`, an `IdentityProviderClient`, and an `AuditOutput`
    - _Requirements: 1.9, 1.13, 3.6, 3.8, 4.2, 5.1, 5.3, 5.5, 5.6_
  - [x] 9.2 Sign in from the existing backend-level tests and the bench
    - New `packages/backend/test/support/signed-in-backend.ts`: starts `createBackend` with `plainHttpForTests`, the fake Identity_Provider, and a `MemoryAuditOutput`, signs in a User of a given Role through `/auth/sign-in` and `/auth/callback`, and returns the cookie and the `Origin` header for requests and sockets
    - Update `backend.test.ts`, `backend.integration.test.ts`, `main.test.ts`, the `sync/*.integration.test.ts` files, and `packages/backend/bench/support/scale-hall.ts` to use it, so `npm test` and the benchmarks pass
    - _Requirements: none directly; this keeps the hall-model and hall-view tests running behind the gate_
  - [x] 9.3 Add the new sections to the example Backend_Configuration
    - `packages/backend/config/example.simulated.json`: `server.publicUrl`, `server.tls` with a certificate path and a private key Secret_Reference, an `access` section with a placeholder issuer, an `env` Secret_Reference for the client secret, and example `roleGroups`, and `audit.output` as `{ "stdout": true }`, each with a comment that says what a developer replaces (Open point 3)
    - Update `example-config.test.ts` and `example.smoke.test.ts`: the example passes `validateConfig`, and the smoke test starts it with `plainHttpForTests`, the fake Identity_Provider, and a `MemoryAuditOutput`
    - _Requirements: 5.1_
  - [x] 9.4 Write the gate integration test
    - `packages/backend/test/access-gate.integration.test.ts`: on a started backend, a page without a cookie is a 302 to `/auth/sign-in`, an `/api` request is a 401, a State_Sync upgrade without a Session closes with 4401, a cross-origin `POST` is a 403, and a stub route declaring a `manage-*` action is a 403 with exactly one Audit_Entry for a Member and allowed for an Administrator
    - _Requirements: 1.1, 1.2, 2.1, 2.2, 4.3_
  - [x] 9.5 Write the Session lifecycle integration test
    - `packages/backend/test/session-lifecycle.integration.test.ts` on the fake clock: activity reports keep a Session open past the Session_Idle_Timeout; without them the Session ends, the next request is a 401, and its sockets close with 4401 within 5 seconds; the Session_Max_Lifetime ends a Session despite activity; sign-out ends it at once; each end writes its Audit_Entry and deletes the Session's Cloud_Identity credentials
    - _Requirements: 1.7, 1.8, 1.12, 1.13, 1.14, 3.6, 4.1_
  - [x] 9.6 Write the Cloud_Sign_In integration test
    - `packages/backend/test/cloud-sign-in.integration.test.ts`: start, connect, the `cloud-identities` and `cloud-sign-in-result` socket messages, `GET /api/session` showing the name, disconnect, and the Audit_Entries; with a renewable test flow on the fake clock, renewal before expiry, and with a non-renewable one, the `expired` state, the push, and the `cloud-identity-expired` entry; a Member and an Administrator are both allowed
    - _Requirements: 3.1, 3.2, 3.6, 3.7, 3.8, 3.9, 3.13, 4.2_
  - [x] 9.7 Write the TLS and startup smoke test
    - `packages/backend/test/tls.smoke.test.ts`: the backend listens over HTTPS with a self-signed certificate and key (generated in the test, or a fixture pair under `test/support/fixtures/` where `node:crypto` cannot create the certificate), refuses a TLS 1.1 client, answers with `Strict-Transport-Security`; startup fails without `server.tls`, with an unreadable private key, with an unreadable client secret, and with an audit file that cannot be opened, each report without a credential value
    - _Requirements: 1.9, 5.3, 5.5, 5.6_
  - [x] 9.8 Write the audit ordering integration test
    - `packages/backend/test/audit-ordering.integration.test.ts`: many concurrent sign-ins, sign-outs, and denied requests on a started backend land in the `MemoryAuditOutput` in write order, one JSON line each, with unique identifiers
    - _Requirements: 4.4, 4.6_

- [x] 10. Checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

- [x] 11. Implement the client side of access
  - [x] 11.1 Detect an ended Session in the transport
    - `packages/client/src/transport/backend-client.ts`: an HTTP 401 from any request reports the end of the Session; `onClose` passes the close code; the socket listener receives `CloudIdentitiesMessage` and `CloudSignInResultMessage`; `post`, `put`, and `delete` helpers that send `credentials: "same-origin"`
    - `packages/client/src/transport/hall-session.ts`: a `session-ended` state, entered on a 401 or the close code 4401, that cancels every reconnection and retry timer and does not show the Disconnected_Banner; other close codes still reconnect as hall-view designs it (design choice 17)
    - _Requirements: 1.10, 1.11_
  - [x] 11.2 Fetch the SessionInfo and build the sign-in URL
    - New `packages/client/src/access/sign-in-redirect.ts`: the pure `signInUrl(location)`, `/auth/sign-in?returnTo=<path and query>`
    - New `packages/client/src/access/session-info.ts`: `fetchSessionInfo(client)`, where a 401 reports the end of the Session
    - _Requirements: 1.11, 1.15, 2.5, 3.9_
  - [x] 11.3 Implement the activity reports
    - New `packages/client/src/access/activity.ts`: `ActivityState`, `ActivityEvent`, the pure `nextReport(state, event)` of design choice 6, and a shell that listens at the document for `keydown`, `pointerdown`, `pointermove`, and `wheel`, sends `POST /api/session/activity`, and runs the scheduled timer
    - _Requirements: 1.12_
  - [x] 11.4 Write property test for the activity-report schedule
    - `packages/client/src/access/activity.property.test.ts`, with input and timer event sequences generated in `packages/client/test/support/arb/activity.ts`
    - **Property 5: The activity-report schedule follows every input within a minute and never reports twice within a minute**
    - **Validates: Requirements 1.12**
  - [x] 11.5 Store the Rackwalk_Settings on the backend
    - `packages/client/src/settings/settings.ts`: `BackendSettings` behind the existing `Settings` interface, started from `SessionInfo.settings`; it keeps the settings in memory, sends `PUT /api/settings` after 1 second without further change, and sends a pending change with `keepalive` when the page is hidden; where `SessionInfo.settings` is `null`, it takes the values that `LocalStorageSettings` stored in this browser, stores them on the backend, and removes the local key (design choice 15)
    - _Requirements: 1.15, 1.16_
  - [x] 11.6 Implement the Cloud_Sign_In popup handling
    - New `packages/client/src/access/cloud-sign-in.ts`: `startCloudSignIn(connectionId, deps)` opens `/auth/cloud/<connectionId>/start` in a popup, polls whether it is closed, reports "The sign-in window was closed before the sign-in completed." when it closes 2 seconds before any result arrives, and reports a blocked popup so the panel can show a link that opens the start route in a new tab; the result itself arrives over the State_Sync socket
    - _Requirements: 3.1, 3.11_
  - [x] 11.7 Implement the AccountPanel
    - New `packages/client/src/overlays/AccountPanel.tsx`: the displayed name and Role, a sign-out control that posts `/auth/sign-out` and navigates to the returned `redirectTo`, and one row per Cloud_Connection: the connected Cloud_Identity's name with a disconnect control, "Sign in at the provider again" for an expired one, the connect control for none, "This Cloud_Connection offers no cloud sign-in" where the descriptor is `null`, and the reason of the last failed Cloud_Sign_In
    - The panel takes part in the Overlay_Panel focus model of hall-view design choice 10 and announces status changes in the Screen_Reader_Live_Region
    - _Requirements: 1.8, 3.1, 3.10, 3.11_
  - [x] 11.8 Wire access into the bootstrap
    - `packages/client/src/app/bootstrap.ts` and `packages/client/src/main.ts`: fetch `SessionInfo` before the hall-view startup flow and redirect to `signInUrl` on a 401; create `BackendSettings`; start the activity reporter; feed `cloud-identities` and `cloud-sign-in-result` messages into the AccountPanel's state; on the transport's `session-ended` state navigate to `signInUrl(location)`; make the low-frame-rate offer once per `sessionTag` in place of the tab-lifetime flag (hall-view design choice 17)
    - `packages/client/src/app/Shell.tsx`: show the AccountPanel among the Overlay_Panels
    - `packages/client/vite.config.ts`: proxy `/auth` beside `/api`, with `secure: false` for a backend with a self-signed certificate
    - Update `bootstrap.test.ts` and `packages/client/test/app.integration.test.ts` so the fake backend serves `SessionInfo` and they pass
    - _Requirements: 1.10, 1.11, 1.12, 1.15, 2.5, 3.9, 3.10_
  - [x] 11.9 Write unit tests for the transport
    - `backend-client.test.ts` and `hall-session.test.ts` additions: a 401 and the close code 4401 enter `session-ended`, cancel the reconnection timers, and show no Disconnected_Banner; a close with another code still reconnects; the session messages reach the listener; `signInUrl` keeps the path and query
    - _Requirements: 1.10, 1.11_
  - [x] 11.10 Write unit tests for the backend-stored settings
    - `settings.test.ts` additions: changes are sent once after 1 second without further change, a pending change is sent with `keepalive` when the page is hidden, and the local settings are moved to the backend and removed on the first Session without stored settings
    - _Requirements: 1.15, 1.16_
  - [x] 11.11 Write DOM tests for the AccountPanel and the popup
    - `AccountPanel.test.ts` (`// @vitest-environment happy-dom`): each Cloud_Identity state shows its row, a failed Cloud_Sign_In shows the provider's reason, a closed popup shows the fixed message after 2 seconds, a blocked popup shows the link, status changes reach the Screen_Reader_Live_Region, and the panel passes an `axe-core` check
    - _Requirements: 3.1, 3.10, 3.11_

- [x] 12. Final checkpoint - Ensure all tests pass
  - Run `npm run build`, `npm run typecheck`, `npm test`, and `npm run lint` once each, in that order. Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP: every property, unit, DOM, and integration test. The test support (the arbitraries of tasks 3.4, 4.4, and 5.5, `MemoryAuditOutput`, the fake Identity_Provider, `test-session.ts`, and `signed-in-backend.ts`) is not optional, because the existing tests and the benchmarks need it once the gate is in place; it never reaches the build output.
- Each property test implements one design property, runs at least 100 fast-check iterations through the shared `vitest.setup.ts`, sits next to the source file it covers as `<name>.<topic>.property.test.ts`, and is tagged `Feature: access-and-audit, Property {number}: {property text}`. Property 5 is a client test; all others are backend tests, because `@rackwalk/contract` has no `fast-check` dependency.
- Tasks 7.2 to 7.6 put the gate in front of every existing route. The server-level tests switch to a Session cookie in tasks 7.3, 7.4, and 7.6, and the backend-level tests and the benchmarks in task 9.2, so some backend tests fail between task 7.3 and task 9.2. No checkpoint falls in that span.
- Every new dependency is declared in the package that imports it: `openid-client` and `@fastify/cookie` in the backend `dependencies`, `jose` in the backend `devDependencies`. No non-test `src/` file imports `vitest`, `fast-check`, `jose`, `happy-dom`, or `axe-core`, and the pure cores (`roles.ts`, `decide-access.ts`, `return-to.ts`, `sessionDeadline`, `vaultReduce`, `renewAt`, `redactStatus`, `buildAuditEntry`, `nextReport`) import neither `openid-client`, `fastify`, `three`, nor the DOM.
- The example Backend_Configuration of task 9.3 names a placeholder Identity_Provider, so running it needs a local Identity_Provider and a development certificate that a developer supplies (Open point 3). The AWS and Azure Cloud_Sign_In flows come with administration, and the use of `credentialsFor` for Operations comes with vm-operations.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.4"] },
    { "id": 1, "tasks": ["1.2", "1.3", "2.1", "3.1", "4.1", "4.2", "5.1"] },
    { "id": 2, "tasks": ["1.5", "2.2", "3.2", "3.4", "4.4", "4.8", "5.2", "5.3"] },
    { "id": 3, "tasks": ["2.3", "3.3", "3.5", "4.5", "4.6", "4.7", "5.4", "5.5"] },
    { "id": 4, "tasks": ["3.6", "3.7", "4.3", "5.6", "5.7", "5.8", "5.9"] },
    { "id": 5, "tasks": ["4.9", "4.10"] },
    { "id": 6, "tasks": ["6"] },
    { "id": 7, "tasks": ["7.1", "7.5", "8.3"] },
    { "id": 8, "tasks": ["7.2", "7.7", "8.1"] },
    { "id": 9, "tasks": ["7.4", "7.6", "8.2", "8.4"] },
    { "id": 10, "tasks": ["7.3", "7.8", "8.5", "8.6", "8.7", "8.8", "8.9"] },
    { "id": 11, "tasks": ["7.9", "8.10", "8.11"] },
    { "id": 12, "tasks": ["9.1"] },
    { "id": 13, "tasks": ["9.2", "9.3"] },
    { "id": 14, "tasks": ["9.4", "9.5", "9.6", "9.7", "9.8"] },
    { "id": 15, "tasks": ["10"] },
    { "id": 16, "tasks": ["11.1", "11.6"] },
    { "id": 17, "tasks": ["11.2", "11.3", "11.5", "11.7", "11.9"] },
    { "id": 18, "tasks": ["11.4", "11.8", "11.10", "11.11"] },
    { "id": 19, "tasks": ["12"] }
  ]
}
```
