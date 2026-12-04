# Design Document: access-and-audit

## Overview

access-and-audit puts a sign-in in front of Rackwalk, gives every signed-in User one of two Roles, lets each User connect a Cloud_Identity per Cloud_Connection, and writes an Audit_Log of sign-ins, Session ends, Cloud_Identity events, and authorization errors. It is the third Rackwalk spec. It adds a new `src/auth/` and `src/audit/` area to `@rackwalk/backend`, a new `src/access/` area and one Overlay_Panel to `@rackwalk/client`, and new shared types and constants to `@rackwalk/contract`. It changes the existing modules only where they must know about a Session: the Fastify server (`create-server.ts`), the State_Sync socket route (`state-sync-socket.ts`), the update hub and its projection (`hub.ts`, `project.ts`), the HallDataService (`hall-data-service.ts`), the Backend_Configuration schema and checks (`backend-config.ts`, `validate-config.ts`), the `Storage` interface (`storage.ts`, `sqlite-storage.ts`), the composition root (`backend.ts`), and, on the client, the transport (`backend-client.ts`, `hall-session.ts`), the settings store (`settings.ts`), and the bootstrap.

The design rests on five ideas:

1. **The Auth_Service is one gate in front of every route.** Every Fastify route declares what it needs: nothing (the sign-in pages), a Session (the User's own Session requests), or a Session whose Role the Permission_Matrix permits for one named action. One `onRequest` hook reads the Session cookie, looks the Session up, and applies the declaration before any handler runs. A route that declares nothing under `/api/` or `/auth/` makes startup fail, so a new route cannot be left open by mistake (design choice 3). The decision itself is a pure function of the route's declaration, the Session, and the Permission_Matrix, which makes Requirement 2, criterion 3 a model-based property.

2. **Sessions and Cloud_Identity credentials live in memory only.** The Rackwalk_Backend is one Node.js process (hall-model design, "Deployment shape"). A Session is an in-memory record found through the SHA-256 hash of a random cookie value. The credentials of each Cloud_Identity sit in an in-memory vault keyed by Session and Cloud_Connection, so Requirement 3, criterion 14 holds because nothing is stored outside memory, and Requirement 3, criterion 13 holds by the shape of the vault (design choices 2 and 11). A restart of the Rackwalk_Backend ends every Session, and the Users sign in again.

3. **The provider, not Rackwalk, authorizes Operations.** This spec provides the Cloud_Identity credentials and the generic Cloud_Sign_In machinery: a `CloudSignInFlow` interface that each Cloud_Adapter type implements, a popup-based sign-in in the Rackwalk_Client, and the vault. The simulated flow is built here. The AWS IAM Identity Center and Microsoft Entra ID flows come with administration (administration Requirement 2), and vm-operations reads the vault to submit Operations (vm-operations Requirement 6).

4. **The Audit_Log is an append-only JSON Lines output.** The Rackwalk_Backend writes each Audit_Entry as one JSON line to a file or to the standard output, in order, and reports each write as accepted only after the output has taken it (Requirement 4, criteria 6 and 8). It keeps no copy, offers no read, change, or removal, and leaves retention and search to the system that collects the output (decisions item 36).

5. **Pure cores, impure shells, as in hall-model and hall-view.** Role assignment, the Permission_Matrix decision, the Session deadline, the activity-report schedule, the renewal schedule of Cloud_Identity credentials, the vault transitions, the per-Role redaction of the Unavailable error, the Audit_Entry builder, and the return-path check are pure functions with no clock, socket, or file. The OpenID Connect exchange, the timers, the sockets, and the audit output are thin shells around them.

### Scope and non-goals

In scope: everything in `requirements.md` Requirements 1 to 5.

Out of scope here, as the Requirements Introduction states: the Cloud_Sign_In and the permission check of AWS and Azure and the Audit_Entries for Cloud_Connection changes and applied Layout_Definitions and Topology_Definitions (administration); every Operation, the use of the Cloud_Identity credentials to submit Operations and permission checks, the simulated permission rule of vm-operations Requirement 1, criterion 2, and the panel controls that start the Cloud_Sign_In next to an Operation (vm-operations); the routes that only Administrators may use, which administration adds and which this spec's gate already protects; and the 2D Fallback_View (fallback-view).

## Architecture

### Component map

```mermaid
flowchart TB
  subgraph Client[Rackwalk_Client]
    BOOT[bootstrap]
    ACC[access: SessionInfo, activity reporter, session-ended handling]
    ACCP[AccountPanel overlay]
    BSET[BackendSettings]
    HS[hall-session transport]
  end

  subgraph Backend[Rackwalk_Backend]
    TLS[Fastify 5 over TLS 1.2+]
    GATE[Auth gate - onRequest hook]
    SIGN[Sign-in routes /auth/*]
    OIDC[IdentityProviderClient - openid-client 6]
    SES[SessionStore - memory]
    SWEEP[Session sweeper - 1 s]
    SC[SessionClients - sockets per Session]
    VAULT[CloudIdentityVault - memory]
    FLOWS[CloudSignInFlows per Cloud_Connection]
    AUD[AuditLog]
    OUT[(audit output: JSON Lines file or stdout)]
    SETR[Settings routes]
    DB[(SQLite: stored_layout, user_settings)]
    HUB[UpdateHub - grouped by open halls and view]
    HDS[HallDataService - member and administrator views]
    WS[State_Sync socket route]
  end

  IDP[(Identity_Provider)]
  PROV[(Cloud provider sign-in)]

  BOOT --> ACC --> HS
  ACCP --> ACC
  BSET --> SETR
  HS -->|HTTPS + cookie| TLS --> GATE
  GATE --> SES
  GATE --> AUD
  SIGN --> OIDC --> IDP
  SIGN --> SES
  SIGN --> AUD
  SIGN --> FLOWS --> PROV
  FLOWS --> VAULT
  SWEEP --> SES
  SES --> VAULT
  SES --> SC --> WS
  SES --> AUD
  VAULT --> SC
  AUD --> OUT
  SETR --> DB
  WS --> HUB
  GATE --> HDS
```

### Sign-in flow

The sign-in is the OpenID Connect authorization code flow with PKCE (S256), a `state` value, and a `nonce`, through `openid-client` 6 (design choice 1).

```mermaid
sequenceDiagram
  participant B as Browser
  participant R as Rackwalk_Backend
  participant I as Identity_Provider
  B->>R: GET / (no Session cookie)
  R-->>B: 302 /auth/sign-in?returnTo=/
  B->>R: GET /auth/sign-in?returnTo=/
  R->>R: new pending sign-in (state, nonce, PKCE verifier, returnTo)
  R-->>B: 302 to authorization endpoint + Set-Cookie __Host-rackwalk-sign-in=state
  B->>I: sign in
  I-->>B: 302 /auth/callback?code&state
  B->>R: GET /auth/callback?code&state (cookie state)
  R->>I: token request (code, verifier, client secret)
  I-->>R: ID token (iss, sub, nonce, groups)
  R->>R: assignRole(groups); none -> denial page + Audit_Entry Failed
  R->>R: start Session, Audit_Entry sign-in Succeeded
  R-->>B: 303 returnTo + Set-Cookie __Host-rackwalk-session
  B->>R: GET /api/session
  R-->>B: SessionInfo (Role, permitted actions, Cloud_Identities, Rackwalk_Settings)
  B->>R: WebSocket STATE_SYNC_PATH (cookie)
```

### Session lifecycle

```mermaid
stateDiagram-v2
  [*] --> Active: sign-in confirmed, Role assigned (Req 1.3)
  Active --> Active: activity report (Req 1.12) moves the idle deadline
  Active --> Ended: sign-out (Req 1.8) - Succeeded
  Active --> Ended: no activity report within Session_Idle_Timeout (Req 1.7) - Timed_Out
  Active --> Ended: Session_Max_Lifetime reached (Req 1.14) - Timed_Out
  Active --> Ended: Rackwalk_Backend stops (design choice 20)
  Ended --> [*]: Cloud_Identity credentials deleted and revoked (Req 3.6), sockets closed with 4401 within 5 s (Req 1.13)
```

The deadline of a Session is the earlier of `lastActivityAt + Session_Idle_Timeout` and `startedAt + Session_Max_Lifetime`, where `lastActivityAt` starts at `startedAt` and moves only with an activity report (design choice 5).

### Cloud_Sign_In flow

```mermaid
sequenceDiagram
  participant C as Rackwalk_Client (hall tab)
  participant P as Popup window
  participant R as Rackwalk_Backend
  participant X as Provider sign-in
  C->>P: window.open(/auth/cloud/{connectionId}/start)
  P->>R: GET start (Session cookie)
  R->>R: flow.begin -> redirect, choose, connected, or failed
  alt redirect
    R-->>P: 302 provider sign-in (state = pending id)
    P->>X: sign in at the provider
    X-->>P: 302 /auth/cloud/callback?state&...
    P->>R: GET callback (Session cookie)
    R->>R: flow.callback -> choose, connected, or failed
  end
  opt choose (several roles at the provider)
    R-->>P: form page with the choices
    P->>R: POST /auth/cloud/choose (pending id, choice)
    R->>R: flow.choose -> connected or failed
  end
  R->>R: vault.connect or keep unchanged; Audit_Entry
  R-->>C: socket message cloud-identities (+ cloud-sign-in-result)
  R-->>P: result page, which closes itself
```

### Design choices

These numbered choices are the points that `requirements.md` and `decisions.md` left to design. Later specs may cite them as "access-and-audit design.md, design choice N"; the numbers are stable.

1. **OpenID Connect through `openid-client` 6.9.1.** The Auth_Service is a confidential client of the Identity_Provider and uses the authorization code flow with PKCE (S256), a random `state`, and a random `nonce`, with `openid-client`'s `discovery`, `buildAuthorizationUrl`, `authorizationCodeGrant`, and `buildEndSessionUrl`. `openid-client` is maintained, implements the OpenID Connect and OAuth 2.0 checks (issuer, audience, expiry, nonce, state, PKCE), runs on Node's Web Crypto, and has two dependencies, `jose` and `oauth4webapi`, from the same author. Discovery runs at the first sign-in and is cached; a failed discovery fails that sign-in and is retried at the next one, so the Rackwalk_Backend starts while the Identity_Provider is unreachable. The Role comes from a configured groups claim of the ID token (default `groups`, design choice 16), and the displayed name from the first present claim of a configured list (default `name`, `preferred_username`, `email`). The `IdentityProviderClient` interface hides the library, so tests and the benchmark run a fake. Where the issuer is an Amazon Cognito user pool, `https://cognito-idp.<region>.amazonaws.com/<poolId>`, the end-session URL uses Cognito's own form instead of `buildEndSessionUrl`: the discovered `end_session_endpoint` with `client_id` and `logout_uri`, and no `id_token_hint`, because [Cognito's `/logout` endpoint](https://docs.aws.amazon.com/cognito/latest/developerguide/logout-endpoint.html) ignores `id_token_hint` and `post_logout_redirect_uri` and, without `logout_uri`, sends the browser to its sign-in page. The `logout_uri` must be one of the app client's allowed sign-out URLs, which is `<publicUrl>/auth/signed-out`.

2. **Server-side Sessions in memory, found through a hashed cookie.** At sign-in the Auth_Service draws 32 random bytes (`crypto.randomBytes`), sends them base64url-encoded in the cookie `__Host-rackwalk-session` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Path=/`, no `Domain`, no `Max-Age`), and keeps only the SHA-256 hash as the key of the in-memory Session record. A memory dump therefore holds no usable cookie value. Signing out or ending a Session deletes the record, which invalidates the cookie (Requirement 1, criterion 8). A new sign-in always creates a new Session identifier, so a cookie set before sign-in cannot become a Session (no session fixation). `SameSite=Lax` lets the cookie travel on the top-level redirect back from the Identity_Provider and from the provider of a Cloud_Sign_In. Sessions are not persisted: a restart ends every Session (design choice 20), which is acceptable at the scale target of 50 Users and keeps Cloud_Identity credentials out of any store (Requirement 3, criterion 14).

3. **One gate, route declarations, and fail-closed startup.** Every route carries `config.access`, one of `{ kind: "public" }`, `{ kind: "session" }`, or `{ kind: "action", action }`. A global `onRequest` hook resolves the Session and calls the pure `decideAccess(declaration, session, now)`, which returns `allow`, `unauthenticated`, or `forbidden`. Requests whose path is not under `/api/` or `/auth/` are pages: the built client of `@fastify/static`, which carries no route config, is treated as `{ kind: "page" }`. An `onRoute` hook throws at startup for any route under `/api/` or `/auth/` without `config.access`, so `createServer` rejects and the backend does not start. The outcomes:
   - a page request without a Session: `302` to `/auth/sign-in?returnTo=<path and query>` (Requirement 1, criterion 1);
   - an API request or State_Sync upgrade without a Session: `401` with the error body of `http-errors.ts` (Requirement 1, criterion 2), and, for the socket, see design choice 5;
   - a request whose Role the Permission_Matrix denies for the action: `403`, and exactly one Audit_Entry (Requirement 2, criterion 2; Requirement 4, criterion 3).

   The User's own Session requests (`GET /api/session`, the activity report, the Rackwalk_Settings, and sign-out) are `{ kind: "session" }`: the Permission_Matrix holds no row for them, and every signed-in User may make them (Open point 2).

4. **Same-origin checks for state-changing requests and the socket.** `SameSite=Lax` does not cover every cross-site request, so the gate also rejects with `403` every `POST`, `PUT`, `PATCH`, and `DELETE`, and every State_Sync upgrade, whose `Origin` header is absent or differs from the origin of `server.publicUrl`. This blocks cross-site request forgery and cross-site WebSocket hijacking. Such a rejection is not an authorization error of the Permission_Matrix, so it writes no Audit_Entry; it is logged as a warning with the method and the path only (Open point 8).

5. **Session deadlines, the sweeper, and the State_Sync close code.** `sessionDeadline(session, settings) = min(session.lastActivityAt + idleTimeout, session.startedAt + maxLifetime)` is pure. The `SessionStore` checks it on every lookup, so a request that arrives after the deadline finds no Session, and a sweeper on a 1-second timer ends every Session whose deadline has passed even when no request arrives. Ending a Session, by whatever cause, runs one `endSession` step: write the Audit_Entry (Timed_Out for the two timeouts, Succeeded for a sign-out), delete the Session record, end its Cloud_Identities in the vault (Requirement 3, criterion 6), and close every State_Sync socket of the Session with the close code `SESSION_ENDED_CLOSE_CODE` (4401) and the reason "The Session has ended.", after unregistering each from the hub (Requirement 1, criterion 13). A browser's WebSocket cannot read the HTTP status of a refused upgrade, so the State_Sync route accepts the upgrade of a request without a valid Session and closes it at once with 4401, without registering it. The Rackwalk_Client treats 4401, like an HTTP 401, as the end of the Session (design choice 17). With the 1-second sweeper and the 1-second close grace period of `create-server.ts`, the sockets are closed within about 2 seconds of the deadline, inside the 5 seconds of Requirement 1, criterion 13.

6. **The activity report schedule.** The Rackwalk_Client listens at the document for `keydown`, `pointerdown`, `pointermove`, and `wheel` (walking in the Hall_View is keyboard input) and records only the time of the latest input. The pure `nextReport(state, event)` decides the reports: after an input, if no report was sent in the last 60 seconds, a report is sent at once; otherwise one report is scheduled at the time the last report was sent plus 60 seconds, unless one is already scheduled. So every input is followed by a report within 60 seconds, and two reports are never closer than 60 seconds (Requirement 1, criterion 12; decisions item 4). A report is `POST /api/session/activity` with no body; the Auth_Service sets `lastActivityAt` to the time it receives the report. Other requests, such as State_Sync traffic and the Layout-and-state fetch, do not count as User activity, as Requirement 1, criterion 7 counts reports only.

7. **Role assignment.** `assignRole(groups, roleGroups)` is pure: Administrator when any of the User's groups is mapped to Administrator, else Member when any is mapped to Member, else no Role (Requirement 1, criteria 3 to 5). Group names compare exactly, case-sensitively, as the Identity_Provider sends them. With no Role, the callback answers with the denial page, which tells the person to contact an Administrator, starts no Session, and writes a `sign-in-failed` Audit_Entry with the reason that the person's groups map to no Role (Requirement 4, criterion 5). The groups are read at sign-in only (Requirement 1, criterion 3) and kept in the Session for the simulated Cloud_Sign_In of vm-operations Requirement 1, criterion 2; they are never sent to the client.

8. **The Permission_Matrix in the contract.** `@rackwalk/contract` exports `ROLES`, the `RackwalkAction` union, `PERMISSION_MATRIX`, and `isPermitted(role, action)`, so that the backend gate and the Rackwalk_Client read the same table. The actions are one per row of the matrix in `requirements.md`: `view-data-halls`, `use-cloud-identity`, `manage-cloud-connections`, `manage-layout-definitions`, `manage-topology-definitions`, and `view-administrator-records`. The hall data routes, the search route, and the State_Sync socket declare `view-data-halls`; the Cloud_Identity routes declare `use-cloud-identity`. administration's routes will declare the three `manage-*` actions and `view-administrator-records`. Every signed-in User may view every Data_Hall and use a Cloud_Identity whatever the Role (Requirement 2, criterion 4), because both rows say Yes for both Roles.

9. **The Unavailable error reaches Administrators only.** The `unavailableError` of a `CloudConnectionStatus` travels in two places: the `connectionStatus` of each Layout-and-state response and the `connection-status` change of a `hall` part. A pure `redactForView(view, value)` removes `unavailableError` for the `member` view and changes nothing for the `administrator` view (Requirement 2, criterion 6). The view of a request or socket is `administrator` exactly when the Role's permitted actions include `view-administrator-records`.
   - The HallDataService keeps, per Data_Hall, the JSON and gzip Buffers of the `administrator` view as it does now, and builds the `member` Buffers only while the status carries an `unavailableError`; otherwise both views share the same Buffers, so the common case costs nothing extra.
   - The update hub registers each socket with its view and adds the view to the grouping key, so each update is projected and serialized at most twice per group of open Data_Halls.

10. **Cloud_Sign_In flows.** `CloudSignInFlow` is a backend interface, not part of the contract `CloudAdapter`, because it handles secrets. The adapter factory gives each Cloud_Connection at most one flow, beside its Cloud_Adapter, and the Cloud_Adapter's `cloudSignIn` descriptor names it for clients. A flow returns steps: `redirect` (to the provider, carrying the Rackwalk pending identifier as the OAuth `state`), `choose` (the User picks one role where the provider offers several, decisions item 35), `connected` (credentials, the Cloud_Identity name that the provider reports, the expiry where there is one, and whether the provider renews without the User), or `failed` (the provider's reason). The pending sign-ins are kept in memory for 10 minutes, at most 1,000 at a time with the oldest dropped first, and each belongs to the Session that started it, so a callback in another Session finds nothing. The Rackwalk_Client opens the start route in a popup window, so the walk through the hall is not interrupted, and the result reaches the hall tab over the State_Sync socket (`cloud-identities` and `cloud-sign-in-result` messages), so it arrives even where the popup cannot talk to its opener. The popup's result page states the result and closes itself. The simulated flow of the Simulated_Adapter answers `connected` at once with the Cloud_Identity name `Simulated identity of <displayed name>` and credentials that carry the User identity and groups, which vm-operations uses for its permission rule.

   **Amended by keyless-connections (design choices 2 and 5).** A flow may also return a `device` step `{ kind: "device"; url; userCode; intervalMs; expiresAt; flowState }`, for a grant that ends at a provider page instead of a callback, and then implements `poll(ctx, flowState)`, which returns the next step. On a `device` step the Cloud_Identity routes keep the flow state with the pending Cloud_Sign_In, hand the pending identifier to the DevicePoller, send the Session's sockets a `cloud-sign-in-progress` message `{ stage: "approve", userCode, expiresAt }`, and answer the popup with a 302 to `url`. The DevicePoller calls `poll` every `intervalMs` and applies each result through the same step handling as the routes: `connected` and `failed` end the pending Cloud_Sign_In, write the Audit_Entry, and send `cloud-sign-in-result`; `choose` sends `cloud-sign-in-progress` `{ stage: "choose", pendingId, choices }`, and the opener shows the choice and posts it to the choose route. It stops at `expiresAt`, at the 10 minutes of the pending store, when the store drops the pending Cloud_Sign_In, and at the end of the Session. The pending Cloud_Sign_In records the client IP address of the start request for the Audit_Entries that the DevicePoller writes. The AWS flow uses the `device` step (keyless-connections design choice 1). The flow context carries a `purpose`: a normal Cloud_Sign_In of a saved Cloud_Connection, or, for a ConnectionDraft of a Cloud_Connection being created, `setup-aws` (choose an account and a role), `setup-azure` (choose a subscription), or `verify-azure` (the Azure ownership check). The result of a draft purpose is stored in the draft, not in the vault.

11. **The Cloud_Identity vault.** `CloudIdentityVault` holds, per Session key and Cloud_Connection identifier, one record: `connected` with the credentials, the name, the expiry, and the renewal handle, or `expired` with the name. The credentials are a `CloudCredentials` object that, like `SecretValue` in `config/secrets.ts`, prints as `[redacted]` through `String`, `JSON.stringify`, and `util.inspect`, holds its value in a private field, and gives it only through `reveal()`. `credentialsFor(sessionKey, userId, connectionId)` returns the credentials of that Session's `connected` record for that Cloud_Connection when the Session belongs to that User, else none (Requirement 3, criteria 5 and 13). Transitions are pure (`vaultReduce`), and the shell runs the timers and the provider calls:
   - Renewal (Requirement 3, criterion 7): where the flow renews without the User, `renewAt(issuedAt, expiresAt) = expiresAt - min(5 minutes, (expiresAt - issuedAt) / 2)`. A failed renewal is retried every 30 seconds until the expiry.
   - Expiry (Requirement 3, criterion 8): at the expiry, a record that was not renewed becomes `expired`, its credentials are deleted, the change is pushed to the Session's sockets, and a `cloud-identity-expired` Audit_Entry is written.
   - End (Requirement 3, criterion 6): a disconnect or the end of the Session deletes the record and calls the flow's `revoke` where it has one, waiting at most 5 seconds and logging a failure by error code only.
   - A failed or cancelled Cloud_Sign_In leaves the vault unchanged (Requirement 3, criterion 11).
   - Reading (amended by keyless-connections design choices 7 and 9): `readerCredentials(sessionKey, connectionId)` returns the current credentials of that Session's `connected` record for a Quick_Connect Cloud_Connection whose Reading_Cloud_Identity it is, for that Cloud_Connection's reads only (Requirement 3, criterion 5). The readers shell asks for them at each read, so nothing is copied and the credentials leave memory with the owner's Session. `credentialsFor`, which the Operation_Service calls, is unchanged. A flow may implement `tokenFor(credentials, scope)`, which gives a token of another audience from the Cloud_Identity's refresh token, such as the Azure Monitor metrics audience; the vault stores a rotated refresh token as a renewal.

   Nothing writes the credentials to SQLite, a file, or a log. Should a later spec need to store them, it must encrypt them with AES-256-GCM through `node:crypto` under a key that a Secret_Reference names (Requirement 3, criterion 14).

12. **The audit output.** The Backend_Configuration names the audit output as `{ "file": "<path>" }` or `{ "stdout": true }`. Each Audit_Entry is one JSON object on one line, terminated by `\n`, in UTF-8 (JSON Lines). Writes go through one promise queue in order, so each record follows the records written before it (Requirement 4, criterion 6). For a file, the Rackwalk_Backend opens it at startup with the flags `a` (append, create), writes each line through the file handle, and calls `datasync()`; the write is accepted when `datasync()` resolves (Requirement 4, criterion 8). A file that cannot be opened stops startup (Requirement 5, criterion 6). Log rotation works with `copytruncate`, because the handle appends. For the standard output, a write is accepted when `process.stdout.write`'s callback reports no error; each record carries `"record": "rackwalk-audit"` so a collector can tell it from the server's log lines, which also go to the standard output. A failed write is reported to the writer as failed, recorded as an `audit-write-failed` problem that names the event type and the error code only, and the queue goes on with the next record.

13. **Audit_Entry identity and time.** The entry identifier is a random UUID (`crypto.randomUUID`, version 4), unique without coordination (Requirement 4, criterion 4). The timestamp is the Auth_Service clock in epoch milliseconds, written as an ISO 8601 UTC string with milliseconds. The client IP address is Fastify's `request.ip`, which follows `X-Forwarded-For` only from the proxies that `server.trustProxy` lists (design choice 18). An entry that no request causes, a timeout or an expiry, takes the client IP address of the Session's most recent request.

14. **TLS in the Rackwalk_Backend.** The Fastify server listens with Node's `https` server, `minVersion: "TLSv1.2"`, a certificate chain read from the file that `server.tls.certificateFile` names, and a private key read through the Secret_Reference of `server.tls.privateKey` (Requirement 1, criterion 9). A plain-text private key stops startup like every plain-text credential. Every response carries `Strict-Transport-Security: max-age=31536000`. The Rackwalk_Backend does not start without `server.tls`; only `createBackend`'s test option `plainHttpForTests`, which no Backend_Configuration can set, turns TLS off, so the existing tests and the benchmark keep running in-process (Open point 1).

15. **Rackwalk_Settings in SQLite.** The `Storage` interface gains `loadSettings(userId)` and `saveSettings(userId, settings)` over a new `user_settings` table (Requirement 1, criteria 15 and 16; decisions item 38). `RackwalkSettings`, its ranges, its defaults, and a Zod schema move from the client's `settings.ts` into `@rackwalk/contract`, so the backend validates a stored or submitted value with the same ranges that the client uses (hall-view design choice 27). `PUT /api/settings` takes the whole settings object, at most 16 KiB, and answers 400 for a value that the schema rejects. `GET /api/session` returns the stored settings, or `null` where none are stored. The client's `BackendSettings` replaces `LocalStorageSettings` behind the existing `Settings` interface (hall-view design choice 8): it keeps the settings in memory, sends a change after 1 second without further change, and sends a pending change with `keepalive` when the page is hidden. On the first Session of a User for whom nothing is stored, it takes the settings that `LocalStorageSettings` stored in that browser, if any, stores them on the backend, and removes the local key, so a User keeps the settings chosen before this spec.

16. **The Backend_Configuration shape.** The schema in `@rackwalk/contract` gains the sections below (Data Models, "Backend_Configuration additions"). `access.sessionIdleTimeoutMinutes` and `access.sessionMaxLifetimeHours` take the units of the shared glossary, so `CORE_SETTING_RANGES` gains the units `minutes` and `hours`, and the range message reads, for example, "Session_Idle_Timeout must be a whole number from 5 to 480 minutes" (Requirement 5, criterion 2). Every secret of this spec, the Identity_Provider client secret, the TLS private key, and each secret among the Cloud_Sign_In settings of a Cloud_Connection, is a `credentialConfigSchema` value, so the existing plain-text check of `validate-config.ts` covers it (Requirement 3, criterion 12; Requirement 5, criterion 4).

17. **The client's reaction to an ended Session.** An HTTP 401 from any request or the close code 4401 on the State_Sync socket puts the transport into the `session-ended` state: the session controller cancels every reconnection and retry timer and does not show the Disconnected_Banner, and the bootstrap navigates to `/auth/sign-in?returnTo=<current path and query>` (Requirement 1, criteria 10 and 11). This takes precedence over hall-view Requirement 6, criteria 5 to 7. A socket that closes with any other code still reconnects as hall-view designs it; where the Session ended while the socket was down, the reconnection is closed with 4401 and the same rule applies.

18. **Client IP address and proxies.** `server.trustProxy` is `false` by default, so `request.ip` is the TCP peer. Where Rackwalk runs behind a load balancer that forwards TLS connections, the Administrator lists the load balancer's addresses, and Fastify then reads the client address from `X-Forwarded-For` for those peers only.

19. **Startup order.** `createBackend` adds one step between the Cloud_Connections (step 3) and the storage (step 4): resolve the Identity_Provider client secret and the TLS private key through their Secret_References and open the audit output. An unreadable client secret (Requirement 5, criterion 5), an unreadable private key or certificate file, and an audit output that cannot be opened (Requirement 5, criterion 6) each are a startup fault, reported through `startupFaultReport` without any credential value. The checks of Requirement 5, criteria 2, 4, and 6 (an absent audit output) run in `validateConfig` with the other schema checks.

20. **Stopping the Rackwalk_Backend ends the Sessions.** `stop()` ends every open Session before it closes the server: for each it writes a `session-end` Audit_Entry with the outcome Succeeded and the reason "The Rackwalk_Backend stopped.", deletes and revokes its Cloud_Identities, and closes its sockets. The audit output closes after the server, so these entries are written. Requirement 4, criterion 1 does not name this cause (Open point 9).

### Backend, contract, and client changes this spec requires

These are listed in one place, as hall-view does for its changes.

- **Contract.**
  - New `access.ts`: `Role`, `ROLES`, `RackwalkAction`, `PERMISSION_MATRIX`, `isPermitted`, `permittedActions`, `AUTH_PATHS`, `ACCESS_ROUTES`, `SessionInfo`, `CloudIdentityStatus`, `SESSION_ENDED_CLOSE_CODE`, and the session messages `CloudIdentitiesMessage` and `CloudSignInResultMessage`.
  - New `settings.ts`: `RackwalkSettings`, the ranges, the defaults, and `rackwalkSettingsSchema`, moved from `packages/client/src/settings/settings.ts`, which re-exports them.
  - `wire.ts`: `StateSyncServerMessage` gains the two session messages, with type guards `isCloudIdentitiesMessage` and `isCloudSignInResultMessage`.
  - `adapter.ts`: `CloudAdapter.cloudSignIn` becomes `CloudSignInDescriptor | null`, for a Cloud_Connection whose Cloud_Adapter offers no Cloud_Sign_In (decisions item 35). The Simulated_Adapter keeps `SIMULATED_CLOUD_SIGN_IN`.
  - `schemas/backend-config.ts`: the `access` and `audit` sections, `server.publicUrl`, `server.tls`, `server.trustProxy`, a `cloudSignIn` section on each Cloud_Connection, and the ranges of Session_Idle_Timeout and Session_Max_Lifetime in `CORE_SETTING_RANGES`.
- **Backend.**
  - New `src/auth/`: `roles.ts`, `decide-access.ts`, `gate.ts`, `session-store.ts`, `session-clients.ts`, `identity-provider.ts` (with the `openid-client` implementation), `sign-in-routes.ts`, `session-routes.ts`, `return-to.ts`, `pages.ts`, and `cloud-identity/` (`vault.ts`, `flow.ts`, `simulated-flow.ts`, `routes.ts`, `credentials.ts`).
  - New `src/audit/`: `audit-entry.ts`, `audit-log.ts`, `audit-output.ts`.
  - `server/create-server.ts`: the `https` options, `@fastify/cookie`, the gate hook, the `onRoute` declaration check, HSTS, `trustProxy`, and `access` declarations on the hall data routes. `server/http-errors.ts` gains 401 and 403.
  - `server/state-sync-socket.ts`: the Session lookup, the Origin check, the 4401 close, and registration with `SessionClients` and with the hub's view.
  - `sync/hub.ts` and `sync/project.ts`: the view per client, in the grouping key and the projection.
  - `hall-data/hall-data-service.ts`: `layoutAndState(id, view)` with the `member` Buffers of design choice 9.
  - `storage/storage.ts` and `storage/sqlite-storage.ts`: the `user_settings` table.
  - `adapters/factory.ts`: a `CloudSignInFlow` per Cloud_Connection beside its Cloud_Adapter.
  - `config/validate-config.ts`: the new faults; `backend.ts`: the new startup step, the Auth_Service wiring, and the stop order; `main.ts`: no change beyond what `createBackend` returns.
  - `package.json`: `openid-client` 6.9.1 and `@fastify/cookie` 11.1.5 in `dependencies`; `jose` 6.2.18 in `devDependencies` for the test issuer.
  - `config/example.simulated.json`: the new sections (Open point 3).
- **Client.**
  - New `src/access/`: `session-info.ts`, `activity.ts` (the pure schedule and the shell), `cloud-sign-in.ts` (popup handling), and `sign-in-redirect.ts`.
  - New `src/overlays/AccountPanel.tsx`.
  - `transport/backend-client.ts`: 401 detection, the close code on `onClose`, the session messages, and `POST`, `PUT`, and `DELETE` helpers. `transport/hall-session.ts`: the `session-ended` state.
  - `settings/settings.ts`: `BackendSettings`; `app/bootstrap.ts` and `main.ts`: fetch `SessionInfo` before the startup flow, create `BackendSettings`, start the activity reporter, and redirect on an ended Session. The low-frame-rate offer becomes once per Session through the `sessionTag` of `SessionInfo` in place of the tab-lifetime flag (hall-view design choice 17).
  - `vite.config.ts`: proxy `/auth` beside `/api`, with `secure: false` for a backend with a self-signed certificate in development.

## Components and Interfaces

All shared types live in `@rackwalk/contract`; implementations in `@rackwalk/backend` and `@rackwalk/client`. Types are branded as in hall-model; fields are given fully in Data Models.

### IdentityProviderClient (backend, impure)

```ts
interface IdentityProviderClient {
  /** The authorization URL and the values the callback must check (design choice 1). */
  beginSignIn(input: { redirectUri: string }): Promise<SignInStart>;
  /** Exchanges the code; checks issuer, audience, expiry, state, nonce, and PKCE. */
  completeSignIn(input: { callbackUrl: URL; pending: PendingSignIn }): Promise<SignInCompletion>;
  /** The RP-initiated logout URL where the Identity_Provider offers one. */
  endSessionUrl(input: { idTokenHint: SecretText; postLogoutRedirectUri: string }): Promise<string | undefined>;
}
interface SignInStart { authorizationUrl: string; pending: PendingSignIn; }
interface PendingSignIn { state: string; nonce: string; codeVerifier: SecretText; returnTo: string; createdAt: number; }
type SignInCompletion =
  | { outcome: "ok"; identity: UserIdentity; groups: string[]; idToken: SecretText }
  | { outcome: "failed"; identity?: UserIdentity; reason: string };      // Req 1.6, 4.5
```

`OpenIdClient` implements it over `openid-client` 6.9.1; `test/support/fake-identity-provider.ts` implements it for tests and the benchmark. `completeSignIn` turns an `error` and `error_description` in the callback, and an error of the token exchange, into `failed` with the provider's text, cut to 500 characters with control characters removed (Requirement 1, criterion 6). `SecretText` wraps a string like `SecretValue`.

### Sign-in routes (backend)

All `{ kind: "public" }` except sign-out.

- `GET /auth/sign-in?returnTo=` — with a valid Session, `303` to `returnTo`. Otherwise stores a pending sign-in under its `state` (10 minutes, at most 10,000, oldest dropped), sets `__Host-rackwalk-sign-in=<state>` (`HttpOnly`, `Secure`, `SameSite=Lax`, `Max-Age=600`), and `302` to the authorization URL. `returnTo` passes through `safeReturnTo` (below).
- `GET /auth/callback` — takes the pending sign-in whose `state` equals both the query's `state` and the cookie (once; a second use finds nothing), clears the cookie, and calls `completeSignIn`. On `failed`: the denial page with the reason, and a `sign-in-failed` Audit_Entry (Requirement 4, criteria 1 and 5). On `ok`: `assignRole`; with no Role the denial page of Requirement 1, criterion 5; with a Role, `SessionStore.start`, a `sign-in` Audit_Entry, the Session cookie, and `303` to `returnTo`. A callback without a matching pending sign-in is a failed sign-in with the reason "The sign-in request expired or was not started in this browser."
- `POST /auth/sign-out` — `{ kind: "session" }`. Ends the Session (`sign-out`, Succeeded), clears the cookie, and answers `{ redirectTo }`: the Identity_Provider's end-session URL with `post_logout_redirect_uri` set to `/auth/signed-out` (for a Cognito user pool issuer, the URL carries `client_id` and `logout_uri` set to `/auth/signed-out` instead, design choice 1), or `/auth/signed-out` itself where the Identity_Provider offers none (Requirement 1, criterion 8).
- `GET /auth/signed-out` — a plain page that says the User signed out, with a link to sign in again.

The denial and signed-out pages are short server-rendered HTML documents built by `pages.ts` with every inserted text HTML-escaped; they load no script and no client asset.

```ts
/** A same-origin path to return to after sign-in, or "/" (pure). */
function safeReturnTo(value: string | undefined): string;
```

`safeReturnTo` keeps a value that starts with one `/`, is not `//` or `/\` at the start, holds no control character or backslash, does not start with `/auth/`, and has at most 2,048 characters; anything else becomes `/`. This keeps the redirect after sign-in on Rackwalk (no open redirect).

### SessionStore and the sweeper (backend)

```ts
interface SessionStore {
  start(input: { identity: UserIdentity; groups: string[]; role: Role; idToken: SecretText; ip: string; now: number }): { cookieValue: string; session: Session };
  lookup(cookieValue: string | undefined, now: number): Session | undefined;   // ends a Session past its deadline
  recordActivity(key: SessionKey, now: number): void;                          // Req 1.7, 1.12
  recordRequest(key: SessionKey, ip: string): void;                            // for timeout entries
  end(key: SessionKey, cause: SessionEndCause, now: number): Promise<void>;    // design choice 5
  sweep(now: number): Promise<void>;                                           // every 1 s
  endAll(cause: "backend-stopped", now: number): Promise<void>;                // design choice 20
}
type SessionEndCause = "sign-out" | "idle-timeout" | "max-lifetime" | "backend-stopped";
function sessionDeadline(session: Session, limits: SessionLimits): number;    // pure
```

`end` runs the steps of design choice 5 through injected collaborators: the AuditLog, the CloudIdentityVault, and SessionClients. Its Audit_Entry precedes the deletion, so a write failure is logged and the Session still ends. The clock and the timer come from the `Clock` and `Timers` of `adapters/runtime.ts`, so tests run on fake time.

### Access gate (backend)

```ts
type AccessDeclaration =
  | { kind: "public" } | { kind: "session" } | { kind: "action"; action: RackwalkAction } | { kind: "page" };
type AccessDecision = "allow" | "unauthenticated" | "forbidden";
function decideAccess(declaration: AccessDeclaration, session: Pick<Session, "role"> | undefined): AccessDecision; // pure
```

`gate.ts` registers `onRequest` (the decision, the Origin check of design choice 4, and `recordRequest`), decorates the request with `request.session`, and for `forbidden` writes the `authorization-error` Audit_Entry with the action, the target (the route's parameters, such as a Cloud_Connection identifier), the outcome Rejected, and the reason "The Role <Role> is not permitted to <action text>." before it answers 403. The gate writes the entry once per request and the handler never runs, so the entry is exactly one (Requirement 4, criterion 3).

### Session routes (backend)

- `GET /api/session` — `{ kind: "session" }`. Answers `SessionInfo`: the displayed name, the Role, `permittedActions(role)`, the Cloud_Identity status of every Cloud_Connection, the stored Rackwalk_Settings or `null`, the Session_Idle_Timeout, and the `sessionTag` (Requirement 1, criterion 15; Requirement 2, criterion 5; Requirement 3, criterion 9). The `sessionTag` is a second random value of the Session, never the cookie and not usable as one, which the client uses to make the low-frame-rate offer once per Session.
- `POST /api/session/activity` — `{ kind: "session" }`, no body, `204` (Requirement 1, criterion 12).
- `PUT /api/settings` — `{ kind: "session" }`, the whole `RackwalkSettings`, at most 16 KiB, validated by `rackwalkSettingsSchema`; `204`, or `400` with a fixed message (Requirement 1, criterion 16).

Every response of these routes carries `cache-control: no-store`.

### CloudSignInFlow, the vault, and the Cloud_Identity routes (backend)

```ts
interface CloudSignInFlow {
  readonly descriptor: CloudSignInDescriptor;
  begin(ctx: CloudSignInContext): Promise<CloudSignInStep>;
  callback(ctx: CloudSignInContext, flowState: unknown, query: URLSearchParams): Promise<CloudSignInStep>;
  choose?(ctx: CloudSignInContext, flowState: unknown, choiceId: string): Promise<CloudSignInStep>;
  renew?(credentials: CloudCredentials): Promise<{ outcome: "ok"; credentials: CloudCredentials; expiresAt: number } | { outcome: "failed"; reason: string }>;
  revoke?(credentials: CloudCredentials): Promise<void>;
}
interface CloudSignInContext {
  connection: CloudConnection; settings: ResolvedCloudSignInSettings;   // secrets as SecretValue (Req 3.12)
  user: UserIdentity; groups: readonly string[];
  pendingId: string; callbackUrl: string;                                // pendingId travels as OAuth `state`
}
type CloudSignInStep =
  | { kind: "redirect"; url: string; flowState: unknown }
  | { kind: "choose"; choices: { id: string; label: string }[]; flowState: unknown }
  | { kind: "connected"; identityName: string; credentials: CloudCredentials; expiresAt?: number; renewable: boolean }
  | { kind: "failed"; reason: string };

interface CloudIdentityVault {
  status(key: SessionKey): CloudIdentityStatus[];                               // Req 3.9
  connect(key: SessionKey, connectionId: ConnectionId, step: Extract<CloudSignInStep, { kind: "connected" }>, now: number): void; // Req 3.2
  disconnect(key: SessionKey, connectionId: ConnectionId): Promise<void>;      // Req 3.6
  endSession(key: SessionKey): Promise<void>;                                  // Req 3.6
  credentialsFor(key: SessionKey, userId: UserId, connectionId: ConnectionId): CloudCredentials | undefined; // Req 3.5, 3.13
}
function vaultReduce(state: VaultState, event: VaultEvent): VaultState;        // pure; the shell runs timers and calls
function renewAt(issuedAt: number, expiresAt: number): number;                 // pure (design choice 11)
```

The routes, all `{ kind: "action", action: "use-cloud-identity" }`:

- `GET /auth/cloud/:connectionId/start` — the popup's first page. A Cloud_Connection without a flow answers the result page "This Cloud_Connection offers no cloud sign-in." Otherwise it resolves the secrets of the Cloud_Sign_In settings through the `SecretResolver` (an unreadable one fails the Cloud_Sign_In with a reason that names the Secret_Reference), calls `begin`, and acts on the step.
- `GET /auth/cloud/callback` — finds the pending sign-in by the `state` query parameter within the requesting Session and calls `callback`.
- `POST /auth/cloud/choose` — a same-origin form post with the pending identifier and the choice; calls `choose`.
- `DELETE /api/cloud-identities/:connectionId` — disconnects (Requirement 3, criterion 1), writes a `cloud-identity-disconnected` Audit_Entry, and pushes the status.

On `connected` the vault connects the Cloud_Identity, a `cloud-sign-in` Audit_Entry is written with the Cloud_Identity name, and the status is pushed. On `failed`, the vault is unchanged, a `cloud-sign-in-failed` Audit_Entry is written with the reason, and a `cloud-sign-in-result` message carries the reason to the Session's sockets (Requirement 3, criterion 11; Requirement 4, criterion 2). The `simulated` flow lives in `src/auth/cloud-identity/simulated-flow.ts`; the AWS and Azure flows live with their Production_Adapters in administration.

### SessionClients and the State_Sync socket route (backend)

```ts
interface SessionClients {
  add(key: SessionKey, socket: WebSocket): void;
  remove(key: SessionKey, socket: WebSocket): void;
  send(key: SessionKey, message: CloudIdentitiesMessage | CloudSignInResultMessage): void;
  closeAll(key: SessionKey): void;   // unregister from the hub, close with 4401
}
```

`attachStateSyncClient` gains the Session: without one it closes the socket at once with 4401 (design choice 5); with one it registers the socket with the hub under the Session's view (design choice 9) and with `SessionClients`, and removes it from both when it closes. The Origin check runs in the gate before the upgrade (design choice 4).

### UpdateHub and projection changes (backend)

```ts
type HallDataView = "member" | "administrator";
hub.register(client: HubClient, view: HallDataView): void;
function projectUpdate(update: StateSyncUpdate, openDataHalls: ReadonlySet<DataHallId>, view: HallDataView): StateSyncUpdate;
function redactStatus(status: CloudConnectionStatus, view: HallDataView): CloudConnectionStatus;   // pure
```

The grouping key becomes the JSON of `[view, sortedRelevantHalls]`. `projectUpdate` with the `administrator` view returns exactly what it returns today; with the `member` view it also replaces each `connection-status` change by one whose status has no `unavailableError`.

### HallDataService change (backend)

`layoutAndState(id, view)` returns the Buffers of the view. `dataHallList()` is unchanged, because `DataHallSummary` carries no status. The hall data routes take the view from `request.session`.

### AuditLog and its output (backend)

```ts
interface AuditLog {
  /** Resolves after the output accepted the record, or reports the failure (Req 4.8). */
  write(event: AuditEvent): Promise<{ ok: true; id: AuditEntryId } | { ok: false }>;
  close(): Promise<void>;
}
interface AuditOutput { open(): Promise<void>; append(line: string): Promise<void>; close(): Promise<void>; }
function buildAuditEntry(event: AuditEvent, id: AuditEntryId, now: number): AuditEntry;   // pure
function auditLine(entry: AuditEntry): string;                                            // pure, one line + "\n"
```

`AuditLog` offers no read, update, or delete (Requirement 4, criterion 7). `AuditEvent` is a union of the events of this spec, each with the fields that its entry needs; administration adds its own members (administration Requirement 4). `buildAuditEntry` takes the Role, identity, and IP from the event and the outcome from a fixed table per event type (Requirement 4, criterion 1): `sign-in-failed` Failed, `session-timeout` Timed_Out, `authorization-error` Rejected, and every other event of this spec Succeeded. The event types hold no field of a secret type, so no credential can reach an entry through them (Requirement 4, criterion 9); a reason text is built from fixed text, names, and provider error texts.

`FileAuditOutput` and `StdoutAuditOutput` implement `AuditOutput` (design choice 12); `MemoryAuditOutput` in `test/support/` records lines and can be told to fail.

### Client: SessionInfo, activity, ended Sessions, Cloud_Sign_In, settings

```ts
// access/session-info.ts
function fetchSessionInfo(client: BackendClient): Promise<SessionInfo>;   // 401 -> session ended

// access/activity.ts (pure schedule + shell)
interface ActivityState { lastReportAt: number | null; scheduledAt: number | null; }
type ActivityEvent = { kind: "input"; at: number } | { kind: "timer"; at: number };
function nextReport(state: ActivityState, event: ActivityEvent): { state: ActivityState; sendNow: boolean; schedule: number | null };

// access/cloud-sign-in.ts
function startCloudSignIn(connectionId: ConnectionId, deps: PopupDeps): CloudSignInAttempt;   // window.open + closed polling

// access/sign-in-redirect.ts
function signInUrl(location: { pathname: string; search: string }): string;   // /auth/sign-in?returnTo=...
```

The bootstrap fetches `SessionInfo` first; a 401 there redirects at once. It then creates `BackendSettings` from `SessionInfo.settings`, starts the activity reporter, and runs the hall-view startup flow. The `AccountPanel` Overlay_Panel shows the User's displayed name and Role, a sign-out control, and one row per Cloud_Connection with the state of its Cloud_Identity: the name of a connected Cloud_Identity with a disconnect control, "Sign in at the provider again" for an expired one, the connect control for none, "This Cloud_Connection offers no cloud sign-in" where the descriptor is `null`, and the reason of the last failed Cloud_Sign_In (Requirement 3, criteria 1, 10, and 11). Where the popup is closed before a result arrives, the panel shows "The sign-in window was closed before the sign-in completed." after a grace period of 2 seconds. Where the browser blocks the popup, the panel shows a link that opens the start route in a new tab. The panel takes part in the Overlay_Panel focus model of hall-view design choice 10, and status changes are announced in the Screen_Reader_Live_Region.

## Data Models

### Contract: access types

```ts
type Role = "Member" | "Administrator";
const ROLES = ["Member", "Administrator"] as const;

type RackwalkAction =
  | "view-data-halls" | "use-cloud-identity"
  | "manage-cloud-connections" | "manage-layout-definitions" | "manage-topology-definitions"
  | "view-administrator-records";

const PERMISSION_MATRIX: Readonly<Record<Role, readonly RackwalkAction[]>> = {
  Member: ["view-data-halls", "use-cloud-identity"],
  Administrator: [
    "view-data-halls", "use-cloud-identity",
    "manage-cloud-connections", "manage-layout-definitions", "manage-topology-definitions",
    "view-administrator-records",
  ],
};
function isPermitted(role: Role, action: RackwalkAction): boolean;
function permittedActions(role: Role): RackwalkAction[];

const AUTH_PATHS = {
  signIn: "/auth/sign-in", callback: "/auth/callback", signOut: "/auth/sign-out", signedOut: "/auth/signed-out",
  cloudSignInStart: "/auth/cloud/:connectionId/start", cloudSignInCallback: "/auth/cloud/callback",
  cloudSignInChoose: "/auth/cloud/choose",
} as const;
const ACCESS_ROUTES = {
  session: "/api/session", activity: "/api/session/activity", settings: "/api/settings",
  cloudIdentity: "/api/cloud-identities/:connectionId",
} as const;
const SESSION_ENDED_CLOSE_CODE = 4401;

interface CloudIdentityStatus {                       // Req 3.9; holds no credential
  connectionId: ConnectionId; connectionName: string;
  signIn: CloudSignInDescriptor | null;               // null: no Cloud_Sign_In (decisions item 35)
  state: "none" | "connected" | "expired";
  identityName?: string;                              // as the provider reports it
}
interface SessionInfo {                               // Req 1.15, 2.5, 3.9
  user: { displayName: string };
  role: Role;
  permittedActions: RackwalkAction[];
  cloudIdentities: CloudIdentityStatus[];
  settings: RackwalkSettings | null;
  sessionIdleTimeout: number;                         // milliseconds
  sessionTag: string;                                 // public, random, not a credential
}
interface CloudIdentitiesMessage { type: "cloud-identities"; identities: CloudIdentityStatus[]; }
interface CloudSignInResultMessage {
  type: "cloud-sign-in-result"; connectionId: ConnectionId;
  outcome: "connected" | "failed"; reason?: string;
}
type StateSyncServerMessage = StateSyncUpdate | OpenDataHallsAck | CloudIdentitiesMessage | CloudSignInResultMessage;
```

Compile-time checks, as `connection.ts` makes for `CloudConnectionStatus`, assert that `CloudIdentityStatus` and `SessionInfo` are JSON and that `CloudIdentityStatus` holds only scalars and the descriptor, so no credential can be added to them by accident (Requirement 3, criterion 4).

### Contract: Rackwalk_Settings

The `RackwalkSettings` interface, `WALKING_SPEED_RANGE`, `COMPONENT_DRAW_DISTANCE_RANGE`, `FOCUS_SWITCH_KEY_MAX_LENGTH`, and `DEFAULT_SETTINGS` move unchanged from the client. `rackwalkSettingsSchema` is a strict Zod object with those ranges; `viewLayersOn` is a record of at most 256 entries with keys of 1 to 128 characters. `sanitizeSettings` and `applyPatch` stay in the client, which reads stored values field by field as before.

### Backend: Session, identity, and vault records

```ts
type UserId = Brand<string, "UserId">;          // JSON.stringify([issuer, subject]); unambiguous
interface UserIdentity { issuer: string; subject: string; displayName: string; }
type SessionKey = Brand<string, "SessionKey">;  // base64url SHA-256 of the cookie value

interface Session {
  key: SessionKey; tag: string;
  userId: UserId; identity: UserIdentity; groups: readonly string[]; role: Role;
  startedAt: number; lastActivityAt: number;    // epoch ms (Req 1.7, 1.14)
  lastRequestIp: string;
  idToken: SecretText;                          // only for the end-session URL
}
interface SessionLimits { idleTimeout: number; maxLifetime: number; }   // ms

type VaultRecord =
  | { state: "connected"; identityName: string; credentials: CloudCredentials;
      issuedAt: number; expiresAt?: number; renewable: boolean }
  | { state: "expired"; identityName: string };
type VaultState = ReadonlyMap<SessionKey, { userId: UserId; byConnection: ReadonlyMap<ConnectionId, VaultRecord> }>;
type VaultEvent =
  | { kind: "connect"; key: SessionKey; userId: UserId; connectionId: ConnectionId; record: Extract<VaultRecord, { state: "connected" }> }
  | { kind: "renewed"; key: SessionKey; connectionId: ConnectionId; credentials: CloudCredentials; expiresAt: number }
  | { kind: "expire"; key: SessionKey; connectionId: ConnectionId }
  | { kind: "disconnect"; key: SessionKey; connectionId: ConnectionId }
  | { kind: "end-session"; key: SessionKey }
  | { kind: "sign-in-failed"; key: SessionKey; connectionId: ConnectionId };
```

### Backend: Audit_Entry

```ts
type AuditEventType =
  | "sign-in" | "sign-in-failed" | "sign-out" | "session-timeout" | "session-end"
  | "cloud-sign-in" | "cloud-sign-in-failed" | "cloud-identity-disconnected" | "cloud-identity-expired"
  | "authorization-error";                       // administration adds its event types
type AuditOutcome = "Accepted" | "Rejected" | "Succeeded" | "Failed" | "Timed_Out";

interface AuditEntry {                           // Req 4.4
  record: "rackwalk-audit";
  id: AuditEntryId;                              // UUID v4
  eventType: AuditEventType;
  user: { identity: { issuer: string; subject: string } | "unknown"; displayName?: string };
  role: Role | null;                             // null where no Role exists yet (Open point 6)
  timestamp: string;                             // ISO 8601 UTC with ms
  clientIp: string | null;
  action: string;                                // "sign-in", "sign-out", or a RackwalkAction
  target?: { type: "cloud-connection"; id: ConnectionId; name: string } | { type: "route"; path: string; params: Record<string, string> };
  cloudIdentity?: string;                        // the name the provider reports (Req 4.2)
  outcome: AuditOutcome;
  reason?: string;
}
```

One line of the audit output, for example:

```json
{"record":"rackwalk-audit","id":"2f0c6a1e-6a55-4b55-9a64-61f9e2f7d0b4","eventType":"cloud-sign-in","user":{"identity":{"issuer":"https://login.example.com","subject":"8d1f"},"displayName":"Ana Ruiz"},"role":"Member","timestamp":"2026-11-28T09:14:03.512Z","clientIp":"10.2.0.17","action":"use-cloud-identity","target":{"type":"cloud-connection","id":"aws-prod","name":"AWS production"},"cloudIdentity":"AWSReservedSSO_Operator/ana.ruiz","outcome":"Succeeded"}
```

### Backend: SQLite

The `Storage` interface adds:

```ts
interface Storage {
  // ... loadLayouts, saveLayout, close (hall-model)
  loadSettings(userId: UserId): { found: true; settings: RackwalkSettings } | { found: false; problem?: StoredSettingsProblem };
  saveSettings(userId: UserId, settings: RackwalkSettings, now: number): void;
}
```

```sql
CREATE TABLE IF NOT EXISTS user_settings (
  user_id        TEXT PRIMARY KEY,   -- UserId
  settings_json  TEXT NOT NULL,      -- RackwalkSettings as JSON
  schema_version INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL    -- epoch ms
);
```

A row whose schema version differs or whose JSON fails `rackwalkSettingsSchema` reads as not found with a problem, as `readStoredLayoutRow` treats layouts, and the next save replaces it. The table holds no credential.

### Backend_Configuration additions

```jsonc
{
  "server": {
    "host": "0.0.0.0",
    "port": 8443,
    "publicUrl": "https://rackwalk.example.com",          // origin for redirects and the Origin check
    "trustProxy": false,                                  // or a list of proxy addresses (design choice 18)
    "tls": {
      "certificateFile": "tls/rackwalk.crt",              // PEM chain; a path, not a secret
      "privateKey": { "secretRef": { "store": "rackwalk.key" } }
    }
  },
  "access": {
    "identityProvider": {
      "issuer": "https://login.example.com/realms/ops",
      "clientId": "rackwalk",
      "clientSecret": { "secretRef": { "env": "RACKWALK_OIDC_CLIENT_SECRET" } },   // Req 5.3 to 5.5
      "scopes": ["openid", "profile", "email"],
      "groupsClaim": "groups",
      "displayNameClaims": ["name", "preferred_username", "email"]
    },
    "roleGroups": { "Member": ["rackwalk-users"], "Administrator": ["rackwalk-admins"] },  // Req 5.1
    "sessionIdleTimeoutMinutes": 30,                       // 5 to 480 (Req 5.2)
    "sessionMaxLifetimeHours": 12                          // 1 to 168 (Req 5.2)
  },
  "audit": { "output": { "file": "../var/audit.jsonl" } }  // or { "stdout": true } (Req 5.6)
}
```

A Cloud_Connection gains an optional `"cloudSignIn": { "options": { ... }, "credentials": { "<name>": { "secretRef": ... } } }`, whose `options` are scalars that each flow reads and whose `credentials` are the secrets of the Cloud_Sign_In settings (Requirement 3, criterion 12). The Inventory_Service resolves these credentials together with the Cloud_Connection's own before each authentication attempt, so an unreadable one marks the Cloud_Connection Unavailable, as hall-model Requirement 1, criterion 23 states for every credential of a Cloud_Connection. administration adds the form fields for them (administration Requirement 1, criteria 9 and 10).

`access` and `audit` are optional in the schema, so `validateConfig` can report their absence by setting name: `access-not-configured` and `audit-output-not-configured` (Requirement 5, criterion 6). `roleGroups` must map at least one group, since otherwise nobody can sign in. `publicUrl` must use `https` unless the test option `plainHttpForTests` is set. A group listed under both Roles is allowed and gives Administrator (Requirement 1, criterion 4).

The new startup faults of `validate-config.ts` and `backend.ts`:

| Fault type | When | Requirement |
|---|---|---|
| `config-setting-out-of-range` (existing) | Session_Idle_Timeout or Session_Max_Lifetime outside its range | 5.2 |
| `plain-text-credential` (existing) | the client secret, the TLS private key, or a Cloud_Sign_In secret given as plain text | 5.4, 3.12 |
| `access-not-configured` | no `access` section or no `identityProvider` | 5.1 |
| `role-groups-empty` | `roleGroups` maps no group | 1.3 |
| `audit-output-not-configured` | no `audit.output` | 5.6 |
| `tls-not-configured` | no `server.tls` and not `plainHttpForTests` | 1.9 |
| `client-secret-unreadable` | the client secret's Secret_Reference cannot be read | 5.5 |
| `tls-unreadable` | the certificate file or the private key cannot be read | 1.9 |
| `audit-output-unwritable` | the audit file cannot be opened for append, or standard output is not writable | 5.6 |

Every message names the setting or the Secret_Reference (`describeSecretReference`) and holds no credential value.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The testable core of this spec is pure: the access decision, Role assignment, the Permission_Matrix, the Session deadline and activity schedule, the vault transitions and renewal timing, the per-view redaction, the Audit_Entry builder, the return-path check, and the settings schema. These are tested directly with fast-check. The OpenID Connect exchange, the sockets, the timers, the audit output, and TLS are covered by the example, integration, and smoke tests in the Testing Strategy, because they do not vary meaningfully with generated input or exercise external services.

### Property 1: The access decision matches the Permission_Matrix

*For all* access declarations (public, session, action, page), Roles, and Session presence (none, or a Session with a Role), `decideAccess` returns `allow` for a public declaration; for a session or page declaration, `allow` with a Session and `unauthenticated` without one; and for an action declaration, `allow` exactly when a Session is present and `isPermitted(role, action)` holds, `unauthenticated` when no Session is present, and `forbidden` otherwise; and `isPermitted(role, action)` equals membership of the action in `PERMISSION_MATRIX[role]`.

**Validates: Requirements 1.1, 1.2, 2.1, 2.2, 2.3**

### Property 2: Every signed-in User may view every Data_Hall and use a Cloud_Identity

*For all* Roles, `isPermitted(role, "view-data-halls")` and `isPermitted(role, "use-cloud-identity")` are true, so the access decision for the hall data routes, the search route, the State_Sync socket, and the Cloud_Identity routes is `allow` for any Session whatever its Role.

**Validates: Requirements 2.4**

### Property 3: Role assignment from Identity_Provider groups

*For all* group lists and group-to-Role mappings, `assignRole` returns Administrator when any of the groups maps to Administrator, otherwise Member when any maps to Member, otherwise no Role; in particular groups that map to both Roles give Administrator, and groups that map to no Role give no Role.

**Validates: Requirements 1.3, 1.4, 1.5**

### Property 4: Session deadline is the earlier of the two limits, moved only by activity

*For all* Sessions, Session limits, and sequences of activity reports, `sessionDeadline` equals the minimum of the last activity time plus the Session_Idle_Timeout and the start time plus the Session_Max_Lifetime; recording an activity report moves the idle part forward and never moves the maximum-lifetime part; and a lookup at a time at or after the deadline finds no Session.

**Validates: Requirements 1.7, 1.14**

### Property 5: The activity-report schedule follows every input within a minute and never reports twice within a minute

*For all* sequences of input and timer events with their times, the reports that `nextReport` produces satisfy: every input is followed by a report at most 60 seconds later, and no two reports are closer than 60 seconds.

**Validates: Requirements 1.12**

### Property 6: The return path stays on Rackwalk

*For all* strings, `safeReturnTo` returns a value that begins with a single `/`, is not a scheme-relative or backslash prefix, holds no control character or backslash, does not begin with `/auth/`, and is at most 2,048 characters; and it returns the input unchanged exactly when the input already satisfies these conditions, and `/` otherwise.

**Validates: Requirements 1.1, 1.11**

### Property 7: The Cloud_Identity vault keeps each User's credentials to that User and Cloud_Connection

*For all* sequences of vault events and any Session key, User identity, and Cloud_Connection identifier, `credentialsFor(key, userId, connectionId)` returns credentials exactly when the vault holds a `connected` record for that key and Cloud_Connection whose Session belongs to that User, and never the credentials of another Session, another User, or another Cloud_Connection; and a `disconnect`, an `end-session`, an `expire`, or a `sign-in-failed` event leaves no readable credentials for the pair it names.

**Validates: Requirements 3.5, 3.6, 3.11, 3.13**

### Property 8: Vault transitions are a function of the event sequence

*For all* sequences of vault events, the vault state after folding them with `vaultReduce` is determined by the sequence alone (no clock or I/O), a `connect` after an `expire` or a `disconnect` restores a `connected` record, and an `expire` or a `disconnect` for an absent pair changes nothing (idempotent on absence).

**Validates: Requirements 3.2, 3.6, 3.8**

### Property 9: Renewal happens before expiry

*For all* issue and expiry times with the issue time before the expiry time, `renewAt` returns a time strictly after the issue time and strictly before the expiry time, so a renewable Cloud_Identity is renewed while its credentials are still valid.

**Validates: Requirements 3.7**

### Property 10: The Unavailable error reaches only the Administrator view

*For all* Cloud_Connection_Status values, `redactStatus(status, "administrator")` equals the status, and `redactStatus(status, "member")` equals it with `unavailableError` removed and every other field unchanged; and a State_Sync update projected for a `member` client carries no `unavailableError` in any `connection-status` change, while the `administrator` projection carries the status unchanged.

**Validates: Requirements 2.6**

### Property 11: Cloud_Identity status and SessionInfo carry no credential

*For all* vault states and Sessions, every `CloudIdentityStatus` and every `SessionInfo` the Rackwalk_Backend builds holds only the scalar fields and the Cloud_Sign_In descriptor that their types declare, and no `CloudCredentials`, Secret_Reference, or ID token value; in particular the status carries at most the Cloud_Identity name that the provider reports.

**Validates: Requirements 3.4, 3.9**

### Property 12: The Audit_Entry builder sets the outcome, redacts secrets, and records the required fields

*For all* audit events, `buildAuditEntry` produces an entry whose outcome is Failed for a failed sign-in, Timed_Out for a Session timeout, Rejected for an authorization error, and Succeeded otherwise; which carries a unique identifier, the event type, the User identity (or unknown for a failed sign-in without one), the Role (or null), a UTC timestamp, the client IP, the action, the target where the event has one, and the reason where the event has one; and whose serialized line is a single line of valid JSON that contains no credential value, no Secret_Reference, and no ID token.

**Validates: Requirements 4.1, 4.4, 4.5, 4.9**

### Property 13: The audit output is append-only and ordered

*For all* sequences of audit writes against a memory output, the output holds exactly one line per accepted write, in the order the writes were made, each a well-formed JSON object terminated by a newline; a write resolves as accepted only after the output has taken its line and as failed when the output rejects it; and no operation changes or removes a line already written.

**Validates: Requirements 4.6, 4.7, 4.8**

### Property 14: Exactly one authorization-error entry per denied request

*For all* requests whose declaration is an action the Session's Role is not permitted, the gate writes exactly one `authorization-error` Audit_Entry, with the action, the target, the outcome Rejected, and the authorization reason, and the route handler does not run.

**Validates: Requirements 2.2, 4.3**

### Property 15: Rackwalk_Settings round-trip through storage and validation

*For all* `RackwalkSettings` within their ranges, serializing and storing them and reading them back with `rackwalkSettingsSchema` yields equal settings; and *for all* arbitrary values, the schema either rejects the value or yields settings all of whose fields are within the ranges of hall-view design choice 27.

**Validates: Requirements 1.15, 1.16**

## Error Handling

Errors fall into startup faults that stop the process, sign-in and Cloud_Sign_In faults shown to the User, and runtime faults the backend absorbs.

### Startup faults (abort and report)

`validateConfig` and the new startup step of `createBackend` add the faults in the table of "Backend_Configuration additions". Each aborts with a non-zero exit and a secret-free message through `startupFaultReport`: a Session timeout setting out of range (Requirement 5, criterion 2); a plain-text client secret, TLS private key, or Cloud_Sign_In secret (Requirement 3, criterion 12; Requirement 5, criterion 4); a missing `access`, `identityProvider`, or `audit.output`, or an empty `roleGroups` (Requirement 5, criteria 1 and 6); a missing `server.tls` without `plainHttpForTests` (Requirement 1, criterion 9); an unreadable client secret (Requirement 5, criterion 5); an unreadable certificate or private key; and an audit output that cannot be opened for append (Requirement 5, criterion 6). Fail-fast is correct: a Rackwalk that cannot authenticate, cannot serve TLS, or cannot audit must not run. A route under `/api/` or `/auth/` without an `access` declaration also stops startup (design choice 3), so a new route cannot be left open.

### Sign-in and Cloud_Sign_In faults (shown to the User)

- **Failed sign-in at the Identity_Provider.** The callback shows the denial page with the provider's reason, cut and control-character-free, and writes a `sign-in-failed` entry; the Session and the browser stay otherwise unchanged (Requirement 1, criterion 6; Requirement 4, criteria 1 and 5).
- **Groups map to no Role.** The denial page tells the person to contact an Administrator; no Session starts; a `sign-in-failed` entry records the reason (Requirement 1, criterion 5; Requirement 4, criterion 5).
- **Expired or forged sign-in callback.** A callback with no matching pending sign-in, or whose `state` does not equal the cookie, is a failed sign-in with a fixed reason; no token exchange runs.
- **Discovery failure.** A failed Identity_Provider discovery fails that one sign-in with a fixed reason and is retried at the next sign-in, so the Rackwalk_Backend runs while the Identity_Provider is briefly unreachable (design choice 1).
- **Failed or cancelled Cloud_Sign_In.** The vault is unchanged, a `cloud-sign-in-failed` entry records the reason, and the `AccountPanel` shows it; a closed popup shows a fixed message after a grace period; a blocked popup offers a link (Requirement 3, criterion 11).
- **Unreadable Cloud_Sign_In secret.** The Cloud_Sign_In fails with a reason that names the Secret_Reference, never its value.

### Runtime faults (absorb, record, keep serving)

- **Audit write failure.** Reported to the writer as failed, recorded as an `audit-write-failed` problem with the event type and error code only, and the queue continues; administration uses the failed result to reject a change that cannot be recorded (Requirement 4, criterion 8; decisions item 36).
- **Cross-site request.** A state-changing request or socket upgrade with a wrong or absent Origin is a 403, logged with the method and path only, with no Audit_Entry (design choice 4).
- **Session ended during use.** The sweeper or a lookup past the deadline ends the Session; the next request gets 401 and the socket is closed with 4401, and the Rackwalk_Client redirects to sign-in (design choices 5 and 17).
- **Renewal failure.** Retried every 30 seconds until the expiry; at the expiry the Cloud_Identity becomes expired, its credentials are deleted, and the `AccountPanel` shows that the User must sign in at the provider again (Requirement 3, criterion 8).
- **Revocation failure at sign-out or Session end.** The credentials are deleted regardless; the failed revocation is logged by error code only (Requirement 3, criterion 6).
- **Stored settings unreadable.** Treated as no stored settings, as a stored Layout is; the next save replaces the row.

### Secret handling

The Identity_Provider client secret, the TLS private key, the Cloud_Identity credentials, and the ID token are held only in memory, wrapped so they print as `[redacted]` (`SecretText`, `CloudCredentials`), used only where handed to the Identity_Provider, the TLS server, or the provider, and never written to a log, an error, a client response, or an Audit_Entry. The Session cookie value is never logged (the existing redaction of `create-server.ts` covers the cookie header) and is held only as its SHA-256 hash. Error text names a Secret_Reference, never its value.

## Testing Strategy

Testing follows `rackwalk-tech.md`: Vitest 4 with fast-check 4, run once with `vitest run` (never watch mode), Biome 2 with `noUndeclaredDependencies`, and `tsc` for types. The new backend code lives under `packages/backend/src/auth/` and `packages/backend/src/audit/`, with unit and property tests beside each file and integration tests in `packages/backend/test/`; the new client code lives under `packages/client/src/access/` with its tests beside it. Shared fast-check arbitraries and fakes go in each package's `test/support/`. A `src/` file that is not a test imports neither `vitest` nor `fast-check`; the pure cores import no `openid-client`, `fastify`, `three`, or DOM, so they compile into the production bundle and pass `noUndeclaredDependencies`.

### Property-based tests

Each of the 15 correctness properties is one fast-check property test, at least 100 iterations, tagged `Feature: access-and-audit, Property {number}: {property text}`. They exercise the pure cores directly: `decideAccess`/`isPermitted` (1, 2), `assignRole` (3), `sessionDeadline` and `recordActivity` (4), `nextReport` (5), `safeReturnTo` (6), `vaultReduce`/`credentialsFor` and `renewAt` (7, 8, 9), `redactStatus`/`projectUpdate` (10), the `SessionInfo`/`CloudIdentityStatus` builders with the JSON and scalar compile-time guards (11), `buildAuditEntry`/`auditLine` (12), `MemoryAuditOutput` with the `AuditLog` queue (13, 14), and `rackwalkSettingsSchema` with the storage round-trip (15). Shared arbitraries: group lists and role mappings (overlapping and empty included); access declarations and Session states; vault event sequences across several Sessions, Users, and Cloud_Connections; Cloud_Connection_Status values with and without `unavailableError`; audit events of every type; and `RackwalkSettings` within and outside their ranges, plus arbitrary strings for `safeReturnTo` and the settings schema. The gate model property (1, 14) runs `decideAccess` against a reference table and asserts the one-entry-per-denial count on a fake AuditLog.

### Unit and example tests

For behaviour that does not vary meaningfully with input: the sign-in route flow against a fake `IdentityProviderClient` (redirect with PKCE and state, the cookie, the callback's state-and-cookie match, role assignment, the denial page, and the single-use pending sign-in); sign-out and the end-session URL; the simulated Cloud_Sign_In flow end to end (connected at once, the Cloud_Identity name, the credentials that carry the User and groups); the choose step with several roles; `FileAuditOutput` writing and reopening with append (one integration test with a temporary file and `datasync`), and `StdoutAuditOutput`; the per-Role redaction in a real Layout-and-state response for a Member and an Administrator; and the client's `BackendSettings` debounce, the `SessionInfo` fetch, the `AccountPanel` contents for each Cloud_Identity state, and the migration of the local settings on the first Session.

### Integration tests (few, representative)

- **Gate end to end:** a page request without a cookie gets a 302 to `/auth/sign-in`; an `/api` request gets 401; a socket upgrade without a Session is accepted and closed with 4401; a cross-origin `POST` gets 403; an Administrator-only route (a stub declaring a `manage-*` action) gets 403 for a Member with exactly one Audit_Entry and `allow` for an Administrator.
- **Session lifecycle on a fake clock:** idle timeout and maximum-lifetime end the Session, the sweeper closes the sockets with 4401 within 5 seconds, and activity reports keep it open (Requirement 1, criteria 7, 12, 13, 14).
- **Cloud_Sign_In over the popup routes:** start, callback, connect, the `cloud-identities` and `cloud-sign-in-result` socket messages, disconnect, and the Audit_Entries; renewal and expiry on the fake clock.
- **TLS and HSTS smoke:** the server listens over HTTPS with a self-signed certificate (generated in the test with `jose`/`node:crypto`), answers a request, and sets `Strict-Transport-Security`; a config without `server.tls` fails startup.
- **Audit ordering:** many concurrent writes land in order, one line each, through the `MemoryAuditOutput`.

### Why not property-based everywhere

The OpenID Connect exchange and the real TLS handshake are external-protocol behaviour, verified against a fake Identity_Provider and a self-signed certificate with a few examples. The sockets, timers, and the audit file are I/O, integration-tested on a fake clock and a temporary file. The sign-in and Cloud_Sign_In page contents are textual and example-tested. Running these 100+ times would add cost without finding more faults; the properties concentrate on the pure access, Session, vault, redaction, and audit logic where generated input reveals edge cases.

## Open Points

These points were decided in the design without changing `requirements.md`; each can be revised in review.

1. **TLS is on unless a test turns it off.** Requirement 1, criterion 9 requires TLS, but the existing in-process tests and benchmarks of hall-model and hall-view use plain HTTP. The design keeps TLS mandatory in every Backend_Configuration and adds a test-only `plainHttpForTests` option on `createBackend` that no configuration can set (design choice 14). An alternative is a configuration that allows plain HTTP behind a trusted proxy that terminates TLS; the design does not take it, to keep criterion 9 literal.
2. **The User's own Session requests carry no Permission_Matrix row.** `GET /api/session`, the activity report, the Rackwalk_Settings routes, and sign-out are `{ kind: "session" }`, permitted to every signed-in User (design choice 3). The Permission_Matrix of Requirement 2 holds no row for them, which matches its statement that it covers only the Rackwalk-only actions.
3. **The example Backend_Configuration gains the new sections.** `config/example.simulated.json` needs an `access`, `audit`, and `server.tls` section to start under this spec. Because the example has no real Identity_Provider, running it needs a local one or the `plainHttpForTests` path; the design notes this and leaves the exact example to the tasks.
4. **Session storage is in memory, so a restart signs everyone out.** design choice 20. This keeps Cloud_Identity credentials out of any store (Requirement 3, criterion 14) and is acceptable at 50 Users; a persistent Session store would need encrypted credential storage and is out of scope.
5. **The activity report is a dedicated endpoint, not inferred from traffic.** Requirement 1, criterion 7 counts reports, and criterion 12 defines the report; the design sends an explicit `POST /api/session/activity` rather than treating every request as activity, so a background State_Sync stream does not keep a Session open without User input (decisions item 4).
6. **An Audit_Entry's Role may be null.** Requirement 4, criterion 4 lists the User's Role among the fields, but a failed sign-in and a sign-in event have no assigned Role yet. The design records `null` there, consistent with decisions item 17's note that sign-in events record no Data_Hall Role.
7. **The displayed name claim is configurable.** Requirement 3, criterion 2 and the Audit_Log use a human-readable name; the Identity_Provider claim that holds it varies by provider, so `displayNameClaims` lists the claims to try in order (design choice 1), defaulting to `name`, `preferred_username`, `email`.
8. **Cross-site protection is added though the requirements do not name it.** `SameSite=Lax` plus an Origin check on state-changing requests and the socket (design choice 4) guards against CSRF and cross-site WebSocket hijacking. This is implied by Requirement 1's intent that only the signed-in User acts, and adds no user-visible behaviour.
9. **Stopping the backend ends Sessions with a Succeeded entry.** Requirement 4, criterion 1 names sign-in, sign-out, and the two timeouts, not a backend stop. The design writes a `session-end` entry with Succeeded for the stop (design choice 20) so the Audit_Log explains why the Sessions ended; an alternative is to write nothing, which the requirement would also allow.
