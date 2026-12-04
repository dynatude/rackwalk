# Keyless Connections Bugfix Design

## Overview

This design fixes the three defects of `bugfix.md`:

1. The AWS Cloud_Sign_In registers Rackwalk at IAM Identity Center as a public client for the authorization-code grant with the server's callback as redirect URI. IAM Identity Center refuses that registration for any redirect that is not on the loopback interface, so the AWS Cloud_Sign_In fails on every server.
2. Every saved AWS and Azure Cloud_Connection reads with a long-lived key, and each Azure Cloud_Connection needs an Entra app registration of its own.
3. The Rackwalk_Backend assumes any `roleArn` with its own AWS identity, with no ExternalId and the fixed role session name `rackwalk-read`, so an Administrator can read an account of another organization (the confused-deputy problem).

The fix has five parts:

- **The AWS Cloud_Sign_In moves to the OAuth 2.0 device authorization grant** of IAM Identity Center. The Cloud_Sign_In flow interface gains a `device` step and a `poll` call. The Rackwalk_Backend polls IAM Identity Center itself and tells the Rackwalk_Client the user code and the outcome over the State_Sync socket, so nothing depends on the popup returning to Rackwalk.
- **Each saved AWS and Azure Cloud_Connection gets a Connection_Kind**: Quick_Connect, Always_On, or Stored_Key. Existing rows read as Stored_Key, so they keep working unchanged.
- **Quick_Connect reads through a Reading_Cloud_Identity**: one Qualifying_Cloud_Identity of any connected User, never stored and never kept past its owner's Session. While nobody qualifies, the Cloud_Connection is in the No_Reader state, which the Rackwalk_Client shows through the Stale_Indicator with a reason and a Cloud_Sign_In control.
- **Always_On reads without a stored key**: on AWS through the `RackwalkReader` role that the Reader_Template creates, which trusts only the Rackwalk_AWS_Role and only with the deployment's ExternalId; on Azure through the Rackwalk_Entra_App with client credentials per tenant, after an ownership check.
- **Every `AssumeRole` of a saved AWS Cloud_Connection sends the ExternalId and a role session name that holds the Cloud_Connection's identifier**, and the Stored_Keys_Setting lets a deployment that serves several organizations refuse stored keys.

Every Operation and every permission check keeps running under the requesting User's own Cloud_Identity, whatever the Connection_Kind. Cloud_Connections of the Backend_Configuration, simulated Cloud_Connections, and saved Stored_Key Cloud_Connections in a deployment that does not refuse stored keys behave as before.

The design follows the Rackwalk stack: TypeScript ESM, Fastify 5 routes, Zod 4 for the Backend_Configuration and the admin requests, `better-sqlite3` behind `Storage`, pure cores with impure shells, branded keys, epoch milliseconds, and no secret in any log, error, or response. Tests use Vitest 4 and fast-check 4, with at least 100 runs per property and the tag `// Feature: keyless-connections, Property N: <title>`.

## Glossary

- **Bug_Condition (C)**: The inputs that trigger one of the defects: an AWS Cloud_Sign_In on a server whose `server.publicUrl` is not on the loopback interface, the creation of an AWS or Azure Cloud_Connection that should read without a stored key, the creation of an Azure Cloud_Connection without its own app registration in a deployment that names the Rackwalk_Entra_App, the creation of a stored-key Cloud_Connection in a deployment that refuses stored keys, and the `AssumeRole` of a saved AWS Cloud_Connection. `isBugCondition` below states it.
- **Property (P)**: The behavior that the fixed backend shows for every input in C. `expectedBehavior` below states it.
- **Preservation**: The behavior that must not change for inputs outside C: configured Cloud_Connections, simulated Cloud_Connections, the Azure Cloud_Sign_In without a Rackwalk_Entra_App, saved Stored_Key Cloud_Connections where the Stored_Keys_Setting is not set, Operations, the vault rules, the Audit_Entries that exist today, and the Cloud_Connection_Status of every Cloud_Connection that is not Quick_Connect.
- **F and F'**: The backend and client before the fix (F) and after it (F').
- **`device` step**: The new step of `CloudSignInStep` (`auth/cloud-identity/flow.ts`) that sends the popup to a provider page and continues by polling. It carries the verification URL, the user code, the polling interval, and the expiry.
- **DevicePoller**: The new backend component (`auth/cloud-identity/device-poller.ts`) that calls a flow's `poll` for each pending Cloud_Sign_In in the `device` stage, on the injected timers.
- **Cloud_Sign_In progress message**: The new session message `cloud-sign-in-progress` of the State_Sync socket, which carries the user code while a `device` step waits and the choices of a `choose` step that the Rackwalk_Client shows in the opener.
- **ConnectionDraft**: A Cloud_Connection that an Administrator is creating and that has no saved row yet. It holds the identifier allocated for it, the name, the Connection_Kind, and, after its Cloud_Sign_In, the chosen account and role or tenant and subscription, the Cloud_Identity of the sign-in, or the result of the Azure ownership check. Drafts live in memory in the `ConnectionDraftStore` (`auth/cloud-identity/drafts.ts`).
- **ReaderState**: The pure state of reader selection (`inventory/reading-identities.ts`): for each Quick_Connect Cloud_Connection, its Qualifying_Cloud_Identities and its Reading_Cloud_Identity, if any.
- **`connectionKinds` section**: The new Backend_Configuration section that holds the Stored_Keys_Setting, the Rackwalk_AWS_Role and the Reader_Template location, and the Rackwalk_Entra_App.
- **ExternalIdStore**: The backend component (`administration/external-id.ts`) that generates the deployment's ExternalId once and keeps it in the new `deployment_value` table.
- **Reader_Template file**: `packages/backend/templates/aws/rackwalk-reader.template.json`, the CloudFormation template (JSON, so tests read it without a YAML dependency) that the deployment publishes to S3.
- Terms of `bugfix.md` (Connection_Kind, Quick_Connect, Always_On, Stored_Key, ExternalId, Rackwalk_AWS_Role, Rackwalk_Entra_App, Reader_Template, Qualifying_Cloud_Identity, Reading_Cloud_Identity, No_Reader, Stored_Keys_Setting) keep their meaning.

## Bug Details

### Bug Condition

The defects show in four places of the current code:

- `createAwsCloudSignInFlow().begin` (`packages/backend/src/adapters/aws/sign-in-flow.ts`) calls `RegisterClient` with `grantTypes: ["authorization_code", "refresh_token"]` and `redirectUris: [ctx.callbackUrl]`. IAM Identity Center refuses that registration unless the callback is on the loopback interface.
- `missingFields` in `packages/backend/src/administration/administration-service.ts` requires an access key or a `roleArn` for AWS and the four service principal values for Azure, and `REQUIRED_SIGN_IN_OPTIONS.azure` requires `clientId`. No request without a stored key or a per-connection app registration can pass.
- `AwsClient#assumeRole` (`packages/backend/src/adapters/aws/client.ts`) sends `new AssumeRoleCommand({ RoleArn, RoleSessionName: "rackwalk-read" })`, with no ExternalId.
- `backendConfigSchema` (`packages/contract/src/schemas/backend-config.ts`) is strict and has no setting that refuses stored keys.

The inputs below are stated in the vocabulary of the fix. F has no Connection_Kind and no `connectionKinds` section, so it rejects or fails such inputs, which is the defect.

**Formal Specification:**
```
FUNCTION isBugCondition(X)
  INPUT: X, one request to the Rackwalk_Backend together with the deployment that serves it
  OUTPUT: boolean

  CASE X.kind OF
    "aws-cloud-sign-in":                                    // bugfix 1.1, 1.2
      RETURN NOT isLoopback(X.deployment.server.publicUrl)
    "create-connection":
      RETURN (X.adapterType IN {aws, azure}
              AND X.connectionKind IN {quick-connect, always-on})          // 1.3, 1.4
          OR (X.adapterType = azure
              AND X.deployment.connectionKinds.azure.entraApp IS PRESENT
              AND X.cloudSignIn.options.clientId IS ABSENT)                 // 1.5
          OR (X.deployment.connectionKinds.storedKeys = "refused"
              AND holdsStoredKey(X))                                        // 1.7
    "assume-role":                                          // 1.6
      RETURN X.connection.isSaved AND X.connection.adapterType = aws
    OTHERWISE:
      RETURN false
  END CASE
END FUNCTION

FUNCTION holdsStoredKey(X)
  RETURN (X.adapterType = aws   AND X.credentials HAS ANY OF {accessKeyId, secretAccessKey, sessionToken})
      OR (X.adapterType = azure AND X.credentials HAS clientSecret)
END FUNCTION

FUNCTION isLoopback(url)
  RETURN host(url) IN {"127.0.0.1", "[::1]", "localhost"} OR host(url) IN 127.0.0.0/8
END FUNCTION
```

### Examples

- An Operator on `https://rackwalk.example.com` clicks "Connect with AWS IAM Identity Center". Expected: the popup opens the AWS verification page with the user code filled in, and the account panel shows the same code. Actual: the popup shows "The cloud sign-in failed: Registering Rackwalk failed at AWS IAM Identity Center: Requested client type must use loopback interface for redirect".
- An Administrator who may not create IAM access keys wants to connect account `111122223333`. Expected: Quick_Connect signs the Administrator in at IAM Identity Center, lists the accounts and roles, and saves the Cloud_Connection with no read credentials. Actual: the create request is rejected with "The AWS credentials need an access key (accessKeyId and secretAccessKey) or a roleArn".
- A saved AWS Cloud_Connection `5f0c…` with `roleArn` `arn:aws:iam::444455556666:role/Reader`. Expected: `AssumeRole` carries `ExternalId` equal to the deployment's ExternalId and `RoleSessionName` `rackwalk-5f0c…`. Actual: `AssumeRole` carries `RoleSessionName` `rackwalk-read` and no ExternalId, so any account whose role trusts Rackwalk's identity can be read, and its CloudTrail cannot tell the Cloud_Connections apart.
- An Azure Cloud_Connection without `cloudSignIn.options.clientId` in a deployment that names the Rackwalk_Entra_App. Expected: accepted, and the Azure Cloud_Sign_In runs through the Rackwalk_Entra_App. Actual: rejected with "The Cloud_Sign_In settings need clientId".
- Edge case: the Operator's backend runs on `https://127.0.0.1:8081`. F registers the loopback callback and the sign-in can work. F' uses the device grant there too (decisions item 1), so there is one AWS flow.
- Edge case: a Backend_Configuration Cloud_Connection with a `roleArn` and no `externalId` Secret_Reference. It is outside C: F' sends the same `AssumeRole` as F (criterion 3.4, design choice 11).

## Expected Behavior

### Preservation Requirements

**Unchanged Behaviors:**
- The Azure Cloud_Sign_In of a Cloud_Connection in a deployment that names no Rackwalk_Entra_App: the same authorization-code flow with PKCE, tenant, authority, scopes, and refresh-token renewal, through the Cloud_Connection's own app registration (criterion 3.1).
- After an AWS access token exists: the role listing, the one-role and several-roles cases, the no-role message, `GetRoleCredentials`, the Cloud_Identity name `<role> in AWS account <id>`, and renewal through the refresh token (criterion 3.2).
- Operations and permission checks use only the requesting User's own Cloud_Identity; no Reading_Cloud_Identity and no read credentials of a Cloud_Connection reach them (criterion 3.3).
- Cloud_Connections of the Backend_Configuration: Secret_References, the startup abort for plain-text credentials, read-only in management, and the same `AssumeRole` input for a `roleArn` without an `externalId` Secret_Reference (criterion 3.4).
- Saved Stored_Key Cloud_Connections where the Stored_Keys_Setting is not set: accepted, encrypted at rest, read as before (criterion 3.5).
- The pending Cloud_Sign_In store: 10 minutes, 1,000 at most with the oldest dropped first, found only from the starting Session (criterion 3.6).
- The User enters no provider password, key, or token into Rackwalk (criterion 3.7).
- Disconnect, Session end, revocation, and expiry of Cloud_Identities (criterion 3.8).
- Always_On and Stored_Key Cloud_Connections that fail to authenticate are marked Unavailable, recorded for Administrators, and retried once per Refresh_Interval (criterion 3.9).
- The Audit_Entries that exist today, with the administration entry written before the change takes effect (criterion 3.10).
- Only Administrators create, change, or delete Cloud_Connections (criterion 3.11).
- Simulated Cloud_Connections have no Connection_Kind and behave as before (criterion 3.12).
- The Production_Adapters report the same Inventory, Capability_Set, Regions, and records for the same readable resources, and send read requests only (criterion 3.13).
- No credential, Cloud_Sign_In secret, or Cloud_Identity credential appears in a response or a log (criterion 3.14).
- One `AssumeRole` is shared among concurrent requests, and its credentials are kept until five minutes before they expire (criterion 3.15).

**Scope:**
All inputs for which `isBugCondition` is false are unaffected by the fix. This includes:
- every request concerning a simulated Cloud_Connection;
- every read, `AssumeRole`, and Cloud_Sign_In of a Backend_Configuration Cloud_Connection, apart from the `externalId` Secret_Reference that such a Cloud_Connection may now name;
- every create, change, test, read, and delete of a saved Stored_Key Cloud_Connection in a deployment whose Stored_Keys_Setting is not set, apart from the ExternalId and role session name of its `AssumeRole` (which are in C);
- every Azure Cloud_Sign_In in a deployment that names no Rackwalk_Entra_App;
- every Operation and permission check;
- the Cloud_Connection_Status of every Cloud_Connection that is not Quick_Connect, which gains no field.

## Hypothesized Root Cause

1. **The AWS grant was chosen for a callback that IAM Identity Center cannot accept** (administration design choice 10). `RegisterClient` accepts only `public` clients ([RegisterClient](https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/API_RegisterClient.html) states that the service supports only the public client type), and the provider refuses a public authorization-code client whose redirect is not on the loopback interface, as the refusal text of bugfix 1.1 shows. The AWS CLI meets that rule because its callback runs on the User's own machine: since version 2.22.0 it uses the authorization code with PKCE by default and offers `--use-device-code` for the device grant ([AWS CLI adds PKCE-based authorization for SSO](https://aws.amazon.com/blogs/developer/aws-cli-adds-pkce-based-authorization-for-sso/); [`aws sso login`](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/sso/login.html)). A server's `/auth/cloud/callback` is never on the loopback interface. The fake authorization server of the tests (`test/support/fake-authorization-server.ts`) accepts any redirect URI, so no test noticed.
2. **The flow interface has no step that continues without a callback.** `CloudSignInStep` offers `redirect`, `choose`, `connected`, and `failed` only, and `registerCloudIdentityRoutes` continues a Cloud_Sign_In only from the callback route or the choice form. A grant that ends at a provider page, as the device grant does, cannot be expressed.
3. **The read path knows only stored credentials.** administration design choice 18 ties every Production_Adapter's reads to the `CredentialSource` of the Cloud_Connection, which holds resolved Secret_References only, and access-and-audit Requirement 3, criterion 5 forbids using a Cloud_Identity for anything but its owner's Operations. No Connection_Kind exists, so `missingFields` must demand a key.
4. **`#assumeRole` has a fixed input.** The `AssumeRoleCommand` takes the `roleArn` and the constant `ROLE_SESSION_NAME = "rackwalk-read"`. No ExternalId exists in the deployment, and the session name is the same for every Cloud_Connection.
5. **The Azure flow reads its client from each Cloud_Connection.** `settingsOf` in `adapters/azure/sign-in-flow.ts` requires `options.clientId`, and the Backend_Configuration has no Entra app of the deployment.
6. **The Backend_Configuration has no setting for stored keys**, and `backendConfigSchema` rejects unknown keys.

## Correctness Properties

Property 1: Bug Condition - Keyless connections and a working AWS sign-in

_For any_ input X where `isBugCondition(X)` holds, the fixed backend SHALL satisfy `expectedBehavior(X, F'(X))`:

```
FUNCTION expectedBehavior(X, result)
  CASE X.kind OF
    "aws-cloud-sign-in":
      RETURN result.registration.clientType = "public"
         AND result.registration.grantTypes = {device_code, refresh_token}
         AND result.registration.redirectUris IS ABSENT
         AND result.firstStep.kind = "device"
         AND result.firstStep.url = verificationUriComplete
         AND result.firstStep.userCode = userCode
    "create-connection":
      IF X.deployment.connectionKinds.storedKeys = "refused" AND holdsStoredKey(X) THEN
        RETURN result.error.kind = "stored-keys-refused" AND nothing was saved
      ELSE
        RETURN result.saved.connectionKind = X.connectionKind
           AND storedReadCredentialNames(result.saved) =
                 {}                          IF X.connectionKind = quick-connect
                 {roleArn}                   IF always-on AND adapterType = aws
                 {tenantId, subscriptionId}  IF always-on AND adapterType = azure
                 as today                    IF stored-key
    "assume-role":
      RETURN result.command.ExternalId = deploymentExternalId
         AND result.command.RoleSessionName = roleSessionName(X.connection.id)
  END CASE
END FUNCTION
```

**Validates: Requirements 2.1, 2.5, 2.6, 2.7, 2.8, 2.14, 2.15, 2.16, 2.18, 2.20, 2.22**

Property 2: Preservation - Inputs outside the bug condition

_For any_ input X where `isBugCondition(X)` does not hold, the fixed backend SHALL produce the same result as the original backend: the same validation outcome and saved row for a create, change, or test; the same provider requests for a read, an `AssumeRole`, a Cloud_Sign_In, an Operation, or a permission check; the same Cloud_Connection_Status; and the same Audit_Entries.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.9, 3.10, 3.11, 3.12, 3.13, 3.15**

Property 3: Device grant polling

_For any_ device authorization with an interval `i` seconds and an expiry `e` seconds, and _for any_ sequence of `CreateToken` answers made of `AuthorizationPendingException` and `SlowDownException` followed by an access token, `AccessDeniedException`, `ExpiredTokenException`, or nothing, the DevicePoller SHALL wait at least the current interval before each `CreateToken`, add 5 seconds to the interval after each `SlowDownException`, continue after `AuthorizationPendingException`, end connected or at the choice of role after the access token, end failed as cancelled after `AccessDeniedException`, end failed with the message to start again after `ExpiredTokenException`, and call `CreateToken` no more after `min(e, 600)` seconds from the start.

**Validates: Requirements 2.3, 2.4, 3.6**

Property 4: AssumeRole input

_For any_ AWS Cloud_Connection identifier, `roleArn`, ExternalId, and origin (saved of any Connection_Kind, or Backend_Configuration with or without an `externalId` Secret_Reference), `assumeRoleInput` SHALL give: for a saved Cloud_Connection, the deployment's ExternalId and `roleSessionName(id)`; for a Backend_Configuration Cloud_Connection, the `externalId` value where it names one and none otherwise, and `rackwalk-read`. `roleSessionName(id)` SHALL match `[\w+=,.@-]{2,64}`, SHALL equal `rackwalk-<id>` where that string matches, and SHALL differ for different identifiers.

**Validates: Requirements 2.15, 3.4, 3.15**

Property 5: ExternalId generated once

_For any_ sequence of reads of the deployment's ExternalId, across any number of restarts over one SQLite file, the ExternalIdStore SHALL generate the value exactly once, from 32 random bytes as base64url (43 characters, which match the STS pattern `[\w+=,.@:\/-]*` and the length 2 to 1,224), and SHALL return that same value at every later read.

**Validates: Requirements 2.17**

Property 6: Qualifying_Cloud_Identity

_For any_ Quick_Connect Cloud_Connection and Cloud_Identity, the qualifying check SHALL hold exactly when, on AWS, the Cloud_Identity's account and role equal the saved account and role, or, on Azure, the Cloud_Identity's tenant equals the saved tenant and the permissions that `Microsoft.Authorization/permissions` reports at the saved subscription hold an entry whose `actions` contain `*` or `*/read` (without regard to letter case) and whose `notActions` contain no pattern that matches a read action.

**Validates: Requirements 2.10**

Property 7: Reader selection, pause, and resume

_For any_ sequence of Cloud_Identity events (connect, renew, disconnect, expiry, Session end) on any set of Sessions for one Quick_Connect Cloud_Connection, the ReaderState SHALL have at most one Reading_Cloud_Identity; it SHALL be a Qualifying_Cloud_Identity that a live Session holds; it SHALL stay the same while that Cloud_Identity stays connected; it SHALL move to another Qualifying_Cloud_Identity, the one connected first, when it ends; the Cloud_Connection SHALL be in the No_Reader state exactly while no Session holds a Qualifying_Cloud_Identity; and no read, Activity read included, SHALL be sent in the No_Reader state or with the credentials of a Cloud_Identity that is not the Reading_Cloud_Identity.

**Validates: Requirements 2.11, 2.12, 2.13, 3.3, 3.8**

Property 8: No_Reader display

_For any_ Cloud_Connection_Status and estimated server time, the banner model SHALL show the Stale_Indicator with the reason "Nobody who can read this account is connected" and the Cloud_Sign_In control exactly when the status carries `noReader`, SHALL never show the Unavailable_Banner because of `noReader`, and SHALL give the same model as before the fix for every status without `noReader`.

**Validates: Requirements 2.12, 3.9**

Property 9: Stored_Keys_Setting

_For any_ create, change, or test request of a saved Cloud_Connection, and _for any_ stored Cloud_Connection it changes: where the Stored_Keys_Setting refuses stored keys, the request SHALL be rejected with `stored-keys-refused` exactly when the merged draft holds an AWS access key or an Azure client secret as read credentials; where the setting is not set, the decision SHALL be the same as before the fix.

**Validates: Requirements 2.22, 3.5**

Property 10: Connection_Kind of stored rows

_For any_ `saved_connection` document written before the fix, the store SHALL read an AWS or Azure row as Stored_Key and a simulated row with no Connection_Kind, with every other field unchanged; and _for any_ saved Cloud_Connection of any Connection_Kind, saving and loading SHALL give back the same Connection_Kind and settings.

**Validates: Requirements 3.5, 3.12**

Property 11: Azure ownership check

_For any_ create or change of an Azure Always_On Cloud_Connection that sets a tenant and a subscription, the AdministrationService SHALL save it exactly when the requesting Session holds a ConnectionDraft, not older than 10 minutes, whose Cloud_Sign_In ran in that tenant and whose ownership check read that subscription; otherwise it SHALL reject the request with `ownership-not-verified` and save nothing.

**Validates: Requirements 2.19**

Property 12: Reader_Template and quick-create link

_For any_ Rackwalk_AWS_Role ARN, Reader_Template URL, and ExternalId, the quick-create link SHALL hold the template URL, the stack name `Rackwalk`, and the parameters `param_ExternalId` and `param_RackwalkPrincipal` with those values, URL-encoded; and the Reader_Template file SHALL hold one role `RackwalkReader` whose trust policy allows only `sts:AssumeRole` only to the `RackwalkPrincipal` parameter, only with `sts:ExternalId` equal to the `ExternalId` parameter, whose read policy equals the read actions of the AWS client, and whose output is the role's ARN.

**Validates: Requirements 2.14, 2.16**

Property 13: Audit_Entries of reading and ownership

_For any_ start or stop of reading under a Reading_Cloud_Identity and any pass or fail of an ownership check, the Audit_Log SHALL record one Audit_Entry with the event type, the Cloud_Connection as the target, the name of the Cloud_Identity, and the Audit_Outcome (Succeeded for a start, a stop, and a pass; Failed for a fail); and the Audit_Entries of every event that existed before the fix SHALL stay the same.

**Validates: Requirements 2.23, 3.10**

Property 14: Azure sign-in through the Rackwalk_Entra_App

_For any_ Azure Cloud_Connection in a deployment that names the Rackwalk_Entra_App, the authorize and token requests of its Cloud_Sign_In SHALL name the Rackwalk_Entra_App's client and the Cloud_Connection's tenant (the `organizations` authority for a Quick_Connect draft), SHALL be accepted without `cloudSignIn.options.clientId`, and SHALL carry the admin consent link `https://login.microsoftonline.com/<tenant>/adminconsent?client_id=<app>` in the failed result exactly where Entra ID answers that the tenant requires admin consent. _For any_ Azure Cloud_Connection in a deployment that names no Rackwalk_Entra_App, the requests SHALL be the same as before the fix.

**Validates: Requirements 2.7, 2.20, 2.21, 3.1**

Property 15: No secret leaves the backend

_For any_ Cloud_Sign_In, ConnectionDraft, setup view, progress message, Audit_Entry, Administrator record, and log line that the fix adds, the text SHALL hold no device code, client secret of a registered client, access token, refresh token, role credential, Rackwalk_Entra_App secret or certificate, or stored key, and SHALL name a Secret_Reference at most.

**Validates: Requirements 3.7, 3.14**

## Fix Implementation

### Design choices

These numbered choices are stable; later specs may cite them as "keyless-connections design.md, design choice N".

1. **The AWS Cloud_Sign_In is the device authorization grant** (criteria 2.1 to 2.3; decisions items 1 to 3). `begin` calls `RegisterClient` with `clientName: "Rackwalk"`, `clientType: "public"`, `scopes: ["sso:account:access"]`, `grantTypes: ["urn:ietf:params:oauth:grant-type:device_code", "refresh_token"]`, `issuerUrl` where the settings give one, and no `redirectUris`. It then calls `StartDeviceAuthorization` with the client and `startUrl` equal to the Cloud_Connection's `issuerUrl`, and answers a `device` step with `verificationUriComplete`, `userCode`, `interval × 1000` milliseconds, and `now + expiresIn × 1000`. The flow state keeps the region, account, client ID and secret, and the device code; it never leaves the backend. `poll` calls `CreateToken` with the device-code grant: `AuthorizationPendingException` answers the same `device` step, `SlowDownException` answers it with the interval raised by 5 seconds, `AccessDeniedException` fails with "The sign-in at AWS IAM Identity Center was cancelled.", and `ExpiredTokenException` fails with "The approval at AWS IAM Identity Center expired. Start the sign-in again.". An access token goes on exactly as `callback` does today: `ListAccountRoles`, one role connects, several give `choose`, none fails with `noRoleReason` (criterion 3.2). `callback` answers `failed` for AWS, because no AWS step redirects back. The flow runs the same way on a loopback `publicUrl`. The registered client is not cached across sign-ins, as today.
2. **The flow interface gains a polling step, and the backend polls** (criterion 2.4; access-and-audit design choice 10). `CloudSignInStep` gains `{ kind: "device"; url; userCode; intervalMs; expiresAt; flowState }`, and `CloudSignInFlow` gains `poll?(ctx, flowState): Promise<CloudSignInStep>`. On a `device` step the Cloud_Identity routes keep the flow state with the pending Cloud_Sign_In, hand the pending identifier to the DevicePoller, send the Session's sockets a `cloud-sign-in-progress` message `{ stage: "approve", userCode, expiresAt }`, and answer the popup with a 302 to `url`. The backend polls, not the browser, because the device code and the client secret must stay in the backend and because polling keeps going while the popup shows an AWS page. The DevicePoller applies each `poll` result through the same step handling as the routes (`applyStep`), without an HTTP reply: `connected` and `failed` end the pending Cloud_Sign_In, write the Audit_Entry, and send `cloud-sign-in-result`; `choose` sends `cloud-sign-in-progress` `{ stage: "choose", pendingId, choices }`. It stops at `expiresAt`, at the 10 minutes of the pending store, when the store drops the pending Cloud_Sign_In, and at the end of the Session. The role choice is shown in the opener, not in the popup, because an AWS page may sever the opener's handle on the popup through a Cross-Origin-Opener-Policy, after which the opener can neither navigate nor close it. The opener posts the choice to the existing choose route with `Accept: application/json`, which then answers 204, and the outcome arrives over the socket. While the attempt is in the `approve` or `choose` stage, the client ignores the popup's `closed` flag, because a severed handle reads as closed. It ends the attempt on the result or at `expiresAt` plus the 2-second grace, and closes the popup on the result where it still can. The pending Cloud_Sign_In records the client IP address of the start request, for the Audit_Entries that the DevicePoller writes.
3. **Connection_Kind is a field of the saved Cloud_Connection, and existing rows read as Stored_Key** (criteria 2.5, 3.5, 3.12). `CloudConnection` and `ConnectionView` gain `connectionKind?: "quick-connect" | "always-on" | "stored-key"`, present exactly for saved AWS and Azure Cloud_Connections. The `saved_connection` document gains the optional field. `decodeDocument` reads an AWS or Azure document without it as `stored-key`, and the next save writes it. No SQL migration is needed, and `schema_version` stays, because the document is JSON validated by Zod and the new field is optional. An older build reads a Quick_Connect row as a row without credentials, so a downgrade marks such Cloud_Connections Unavailable; downgrades are not supported. The stored read credentials of each kind are: Quick_Connect none; AWS Always_On `roleArn`; Azure Always_On `tenantId` and `subscriptionId`; Stored_Key as today. The values that Quick_Connect needs are Cloud_Sign_In options, which are no secrets: AWS `region`, `issuerUrl`, `accountId`, and the new `roleName`; Azure `tenantId` and the new `subscriptionId`. A change may change the Connection_Kind; it then drops the stored credentials that the new kind does not hold, as `supersededAwsCredentials` does today.
4. **The `connectionKinds` section of the Backend_Configuration** (criteria 2.5, 2.14, 2.18, 2.20, 2.22). `connectionKindsConfigSchema` in `packages/contract/src/schemas/backend-config.ts`, optional, strict:

   ```jsonc
   "connectionKinds": {
     "storedKeys": "allowed",            // the Stored_Keys_Setting: "allowed" (default) or "refused"
     "aws": {                            // Always_On on AWS; offered only where both are set
       "rackwalkRoleArn": "arn:aws:iam::123456789012:role/rackwalk-backend",
       "readerTemplateUrl": "https://example-bucket.s3.us-east-1.amazonaws.com/rackwalk-reader.template.json"
     },
     "azure": {                          // the Rackwalk_Entra_App
       "entraApp": {
         "clientId": "00000000-0000-0000-0000-000000000000",
         "certificate": { "secretRef": { "env": "RACKWALK_ENTRA_CERT_PEM" } }   // or "clientSecret"
       }
     }
   }
   ```

   The ConfigLoader checks: `rackwalkRoleArn` matches `arn:aws[a-z-]*:iam::\d{12}:role/.+`; `readerTemplateUrl` is one of the S3 URL forms that CloudFormation accepts; `entraApp` names exactly one of `certificate` (a PEM holding the certificate and its private key) and `clientSecret`; both are credentials, so a plain-text value aborts startup with the setting name (hall-model Requirement 1, criterion 18), and an unreadable Secret_Reference aborts startup with the reference. The Rackwalk_AWS_Role is the identity of the SDK's default credential chain, for example the task role of the container; `rackwalkRoleArn` names it for the trust policy only. `storedKeys` absent means allowed (criterion 3.5). Azure Quick_Connect and Azure Always_On are offered only where `entraApp` is set, because both run through it (criteria 2.7 and 2.18).
5. **ConnectionDrafts carry the sign-in of a Cloud_Connection that does not exist yet** (criteria 2.6 to 2.8, 2.19). `POST /api/admin/connection-drafts` (action `manage-cloud-connections`) takes `{ adapterType, connectionKind, name, region?, issuerUrl?, tenantId?, subscriptionId? }`, allocates the Cloud_Connection's identifier through the existing allocator (so a draft's Audit_Entries can name its target), and returns `{ draftId, connectionId }`. The popup then opens `GET /auth/cloud/drafts/:draftId/start` (`AUTH_PATHS.cloudSignInDraftStart`), which runs the provider's flow with `ctx.purpose`:
   - `setup-aws`: after the access token, `ListAccounts` gives a `choose` of accounts, then `ListAccountRoles` a `choose` of roles, then `GetRoleCredentials` connects. The `connected` step carries `selection: { accountId, roleName }`.
   - `setup-azure`: the authorization-code flow through the Rackwalk_Entra_App at the `organizations` authority; after the token, `GET /subscriptions` gives a `choose` of subscriptions, the tenant is the token's `tid` claim, and the permission check of design choice 6 runs at the chosen subscription. The `connected` step carries `selection: { tenantId, subscriptionId, qualifies }`.
   - `verify-azure`: the authorization-code flow through the Rackwalk_Entra_App at the draft's tenant; after the token, `GET /subscriptions/<subscriptionId>?api-version=2022-12-01` with the delegated token. A 200 answer passes; any other answer fails with the provider's error code.
   The routes store the result in the draft, not in the vault, send `cloud-sign-in-result` with `draftId` and the selection's label, and write the ownership Audit_Entry for `verify-azure`. The create request then names the `draftId`. For Quick_Connect, the AdministrationService saves the Cloud_Connection with the draft's values and no read credentials, connects the draft's Cloud_Identity into the vault for the Administrator's Session and the new Cloud_Connection (criterion 2.8), writes `cloud-connection-created` and then `cloud-sign-in` (the order of today's two events), registers the Cloud_Connection, and refreshes at once. An Azure selection that does not qualify is refused at save with "Your sign-in cannot read the whole subscription, so Rackwalk could not read it through you.". Drafts belong to the Session that created them, live 10 minutes from creation, number at most 100 with the oldest dropped first, and are dropped with their Cloud_Identity revoked where the flow can when they expire or the Session ends. A draft that is never saved leaves its identifier used, as a deleted Cloud_Connection does.
6. **The qualifying check is a pure predicate over what the vault already holds** (criterion 2.10; decisions item 4). AWS: `AwsCloudIdentity.accountId === options.accountId && roleName === options.roleName`. Azure: `AzureCloudIdentity.tenantId === options.tenantId` (compared without case) and `permitsAllReads(permissions)` (new, `adapters/azure/read-permissions.ts`) over the `Microsoft.Authorization/permissions` answer at `/subscriptions/<id>`, which `adapters/azure/operation-client.ts` already reads for the permission check. `permitsAllReads` holds where one entry's `actions` contain `*` or `*/read` and that entry's `notActions` contain no `*`, `*/read`, or pattern ending in `/read` or `/*`. This is conservative: a role that excludes any read is not counted, because the Cloud_Connection must not show less while one User reads than while another does. The Azure check runs once when the Cloud_Identity connects and again after each renewal, with the Cloud_Identity's own token, and its answer is kept with the reader entry.
7. **Reader selection keeps one Reading_Cloud_Identity and copies no credential** (criteria 2.11, 2.12; decisions items 4 and 5). The pure core `inventory/reading-identities.ts` folds Cloud_Identity events into a `ReaderState`, and `selectReader(current, qualifying)` keeps the current reader while it qualifies and otherwise picks the Qualifying_Cloud_Identity connected first, ties broken by Session key. The shell `inventory/quick-connect-readers.ts` subscribes to the vault's notices (the composition root fans the notices out to the existing listener and to it), runs the qualifying check, and gives each Quick_Connect Cloud_Connection a `CredentialSource` (AWS) or a token credential (Azure) that asks the vault for the Reading_Cloud_Identity's current credentials at each call through a new `CloudIdentityVault.readerCredentials(key, connectionId)`. The vault's `credentialsFor`, which the Operation_Service calls, stays unchanged, so Operations and permission checks can reach only the requester's own Cloud_Identity (criterion 3.3). Because nothing is copied, a Reading_Cloud_Identity's credentials leave Rackwalk's memory with its owner's Session (criterion 3.8). The provider clients cache resolved credentials and SDK clients, and the Azure SDK caches tokens, so the reader sources gain `subscribe(listener)`. On a change of reader, `AwsClient` and `AzureClient` drop their cached credentials and destroy their SDK clients before the next request. The shell also calls `InventoryService.readerChanged(connectionId)`, which clears `authenticated` and asks the RefreshScheduler for an immediate refresh, so reading resumes when a Qualifying_Cloud_Identity connects. In a normal (not draft) AWS Cloud_Sign_In of a Quick_Connect Cloud_Connection, the `choose` step labels the saved role "(reads this account for everyone)".
8. **No_Reader reaches the client through the Stale_Indicator, extended with a reason** (criterion 2.12). `ConnectionAvailability` and `CloudConnectionStatus` gain `noReader?: true`, set only for a Quick_Connect Cloud_Connection in the No_Reader state, so every other status stays byte for byte the same (Property 2). `InventoryService.tick` answers a new `{ outcome: "no-reader" }` without a provider request; the RefreshScheduler handles it as it handles `unavailable` (status set, no retry, no failing-reads count). In the client, `bannerModel` shows the Stale_Indicator while `isStale` holds or `noReader` is set, with `reason: "no-reader"`. The Stale_Indicator then shows "Nobody who can read this account is connected" beside the time of the last refresh (or "awaiting first refresh") and a "Connect" button that calls `startCloudSignIn(connectionId)`. The alternative, a new No_Reader banner, was rejected: criterion 2.12 names the Stale_Indicator; the Stale_Indicator already sits on every Data_Hall of the Cloud_Connection and carries the last-refresh time that this display needs; and a second banner would look like the Unavailable_Banner, which criterion 2.12 rules out. The indicator shows at once in No_Reader instead of after three Refresh_Intervals, because the reason is known. After a restart the vault is empty, so a Quick_Connect Cloud_Connection starts in No_Reader with no Data_Halls until a Qualifying_Cloud_Identity connects; the AccountPanel, which lists every Cloud_Connection with its Cloud_Sign_In control (access-and-audit Requirement 3, criterion 1), shows the same reason there through a new `noReader?: true` on `CloudIdentityStatus`. This needs the hall-view amendment listed under "Spec amendments".
9. **Activity reads under Quick_Connect, with the metrics token and its fallback** (criterion 2.13; open check 9). The Activity reads already run only after a successful authentication through the adapter's own credentials (`InventoryService#onActivity`), so in No_Reader none runs and under a reader they use the reader's credentials. AWS needs nothing more: CloudWatch `GetMetricData` signs with the role credentials, and a permission set without `cloudwatch:GetMetricData` gives the existing `activity-read-failed` record. Azure: the reader's token credential asks the vault for a token of the audience `https://metrics.monitor.azure.com` through a new `VaultFlow.tokenFor?(credentials, scope)`. The Azure flow implements it by redeeming the Cloud_Identity's refresh token at the tenant's token endpoint with `scope=https://metrics.monitor.azure.com/.default`, and the vault stores a rotated refresh token as a renewal. The `@azure/monitor-query-metrics` clients default to that audience ([MetricsClient](https://learn.microsoft.com/en-us/python/api/azure-monitor-querymetrics/azure.monitor.querymetrics.metricsclient?view=azure-python)), and Azure Monitor rejects a token of another audience ([Azure Monitor REST API index](https://learn.microsoft.com/en-us/Azure/azure-monitor/fundamentals/azure-monitor-rest-api-index)). Whether Entra ID issues a delegated token for that audience to the Rackwalk_Entra_App could not be settled from the documentation, so the design covers both outcomes:
   - Entra ID issues it: `metrics:getBatch` runs as for the other Connection_Kinds.
   - Entra ID refuses it (for example `invalid_scope`, `invalid_resource`, `consent_required`, or an `AADSTS65001` or `AADSTS500011` description): `readActivity` returns a provider error with the problem "Microsoft Entra ID issues no Azure Monitor metrics token to Rackwalk's app for <identity>. A Quick_Connect Cloud_Connection on Azure reads no Activity_Values." and the error code, which the existing `activity-read-failed` record shows to Administrators. The refusal is kept per Reading_Cloud_Identity, so Entra ID is not asked again before the reader changes.
   Per-resource `Metrics - List` through Azure Resource Manager was rejected as the fallback: it takes one ARM read per resource per Activity_Interval, about 133 reads per second for the 20,000 VMs and 20,000 network interfaces of the README section 3a example at 300 seconds, which draws on the subscription's ARM read limits that the Inventory reads also use ([ARM throttling](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/request-limits-and-throttling)). Always_On and Stored_Key keep the metrics scope they use today (criterion 3.13); see "Open checks".
10. **AWS Always_On through the Reader_Template, one ExternalId, and a session name per Cloud_Connection** (criteria 2.14 to 2.17; decisions items 7, 8, 10, 13).
    - The Reader_Template file `packages/backend/templates/aws/rackwalk-reader.template.json` takes `ExternalId` (String, MinLength 2, MaxLength 1224, AllowedPattern `[\w+=,.@:\/-]*`) and `RackwalkPrincipal` (String, AllowedPattern of an IAM role ARN). It creates the role `RackwalkReader` with the trust policy `{ Effect: Allow, Principal: { AWS: RackwalkPrincipal }, Action: sts:AssumeRole, Condition: { StringEquals: { sts:ExternalId: ExternalId } } }` and an inline policy with the read actions of README section 2, and outputs `RoleArn`. The read actions are one constant, `AWS_READ_ACTIONS` in the new `adapters/aws/reader-template.ts`, which also gives the policy texts that the Rackwalk_Client shows; a test checks that the template file and the README hold the same list. The constant lists the action of every command that `AwsClient` sends; README section 2 currently names `resource-explorer-2:Search` while the client sends `ListResources`, which the implementation checks against the IAM action list and corrects in both places.
    - The ExternalIdStore keeps the ExternalId in the new table `deployment_value (name TEXT PRIMARY KEY, value TEXT NOT NULL, created_at INTEGER NOT NULL)` under the name `aws-external-id`. `get()` runs `INSERT OR IGNORE` of a fresh value and then `SELECT` in one transaction, so the value is generated once even when two requests need it at once. It is generated at the first `GET /api/admin/connection-setup` or the first `AssumeRole` of a saved Cloud_Connection, whichever comes first. The value is 32 random bytes as base64url, 43 characters, which STS accepts ([AssumeRole](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRole.html): 2 to 1,224 characters of `[\w+=,.@:\/-]`). It is not a secret: the account owner puts it in the trust policy, and it guards against a confused deputy only together with the trust policy that names the Rackwalk_AWS_Role. It is stored in plain text, shown in Cloud_Connection management, and not written to logs.
    - The pure `assumeRoleInput(origin, values, deploymentExternalId)` (new, `adapters/aws/assume-role-input.ts`) gives the `AssumeRoleCommand` input. For a saved Cloud_Connection of any Connection_Kind it gives `ExternalId: deploymentExternalId` and `RoleSessionName: roleSessionName(id)`. `roleSessionName(id)` is `rackwalk-<id>` where that matches `[\w+=,.@-]{2,64}`, which every saved identifier (a UUID) does, and otherwise `rackwalk-<the first 42 characters of id with every other character replaced by "-">-<the first 12 hex digits of SHA-256(id)>`. STS shows the session name in the assumed-role ARN that the connected account's CloudTrail records ([AssumeRole](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRole.html)). `AwsClient` gains `assumeRole: { origin, deploymentExternalId?: () => string }` and keeps sharing one `AssumeRole` among concurrent requests and renewing five minutes before expiry (criterion 3.15). A trust policy without an `sts:ExternalId` condition still accepts the call, so existing saved Stored_Key `roleArn` Cloud_Connections keep reading. A trust policy that conditions on `sts:RoleSessionName` equal to `rackwalk-read` would refuse it; README section 2 says so.
    - The quick-create link uses the form that the CloudFormation documentation gives, `https://<region>.console.aws.amazon.com/cloudformation/home?region=<region>#/stacks/create/review?templateURL=<url>&stackName=Rackwalk&param_ExternalId=<id>&param_RackwalkPrincipal=<arn>`, with the Region of the template's S3 URL ([quick-create links](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-create-stacks-quick-create-links.html)). This corrects the URL in criterion 2.16, which design amends in `bugfix.md` (open check 7). The console still asks the Administrator to acknowledge that the template creates IAM resources (same source).
    - The form accepts the stack's `RoleArn` output as the `roleArn`, checked against `arn:aws[a-z-]*:iam::\d{12}:role/.+`, and the existing Test runs `AssumeRole` with the ExternalId before the Administrator saves.
11. **Backend_Configuration AWS Cloud_Connections keep their `AssumeRole` input** (criteria 2.15 and 3.4). A configured Cloud_Connection sends an ExternalId only where its `credentials` name an `externalId` Secret_Reference, which the existing schema already accepts as a credential name, and keeps the session name `rackwalk-read`. Criterion 2.15 asks for the per-Cloud_Connection session name for saved Cloud_Connections only, and criterion 3.4 asks configured ones to read as before. Keeping `rackwalk-read` for them keeps their `AssumeRole` exactly as it is (Property 4), at the cost that their reads in CloudTrail stay alike. A later change can extend the session name to them.
12. **Azure Always_On reads with the Rackwalk_Entra_App's client credentials per tenant, after the ownership check** (criteria 2.18, 2.19; decisions items 11, 12). The new `adapters/azure/entra-app.ts` builds, per tenant and cached per tenant, a `ClientCertificateCredential` or `ClientSecretCredential` of `@azure/identity` for the Rackwalk_Entra_App with the authority of the Cloud_Connection's endpoint. `AzureApiInput` takes a ready `credential` instead of the service principal triple, so the three read modes (service principal, Rackwalk_Entra_App per tenant, Reading_Cloud_Identity token) share one client. The service principal of the Rackwalk_Entra_App exists in a tenant only after admin consent ([Create an enterprise application from a multitenant application](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/create-service-principal-cross-tenant)), so a token request before consent fails, the Cloud_Connection is marked Unavailable (criterion 3.9), and the recorded problem names the admin consent link. A create, or a change of the tenant or subscription, needs a `verify-azure` draft (design choice 5) of the same Session that matches the tenant and subscription and is not older than 10 minutes; otherwise the AdministrationService rejects it with the new `ownership-not-verified` error. The check proves that the Administrator can read the subscription; without it, an Administrator could name a subscription of another organization that consented to the Rackwalk_Entra_App for its own deployment.
13. **Every Azure Cloud_Sign_In runs through the Rackwalk_Entra_App where one is named** (criteria 2.7, 2.20, 2.21; criterion 3.1). `createAzureCloudSignInFlow({ entraApp })` takes the app from the composition root. Where it is set, `settingsOf` takes the client and its credential from it, the tenant from `cloudSignIn.options.tenantId` or the saved tenant of a Quick_Connect or Always_On Cloud_Connection, and the redirect URI `<publicUrl>/auth/cloud/callback` registered on the app; `REQUIRED_SIGN_IN_OPTIONS.azure` drops `clientId`. Where it is not set, the flow is unchanged. Entra ID answers that a tenant requires admin consent with `consent_required`, or with `access_denied` or `invalid_grant` and an `AADSTS65001`, `AADSTS65004`, `AADSTS90094`, or `AADSTS90008` description; the flow fails with the reason and `adminConsentUrl: https://login.microsoftonline.com/<tenant>/adminconsent?client_id=<app>`, which `cloud-sign-in-result` carries and the Rackwalk_Client shows as a link. Entra ID can also stop at its own "Need admin approval" page without redirecting back; the popup is then closed by the User, so the Azure Quick_Connect and Always_On panels always show the consent link as well.
14. **The Stored_Keys_Setting is enforced in the AdministrationService** (criterion 2.22; decisions items 9 and 13). A pure `storedKeyIssues(draft, setting)` runs in `#check` for create, change, and test. Where `storedKeys` is `"refused"` and the merged draft holds `accessKeyId`, `secretAccessKey`, or `sessionToken` (AWS) or `clientSecret` among the read credentials (Azure), the request is rejected before any Audit_Entry with the new `stored-keys-refused` error (400, "This deployment does not accept stored keys."). A saved `roleArn` is not a stored key (decisions item 13). Stored_Key is not offered in the form. Rows saved before the setting was set keep loading and reading, so no data is lost; their view carries `storedKeysRefused: true`, and the panel tells the Administrator to change the Connection_Kind or delete the Cloud_Connection. The setting does not touch Backend_Configuration Cloud_Connections (criterion 3.4).
15. **Four Audit_Entry event types** (criterion 2.23). `audit-entry.ts` gains:
    - `cloud-connection-reader-started` (Succeeded, action `use-cloud-identity`): the owner's identity, Role, and last client IP; the Cloud_Connection as target; the Cloud_Identity name.
    - `cloud-connection-reader-stopped` (Succeeded, action `use-cloud-identity`): the same fields and a reason: "The Session ended.", "The Cloud_Identity was disconnected.", "The Cloud_Identity expired.", or "The Cloud_Connection was deleted.". A hand-over writes a stop and then a start.
    - `azure-ownership-check` (Succeeded) and `azure-ownership-check-failed` (Failed with the provider's error code), action `manage-cloud-connections`, the draft's Cloud_Connection identifier and name as the target, and the Cloud_Identity name.
    The readers shell looks the owner's Session up in the SessionStore for the identity fields. A failed write is logged by its event type only and reading goes on, as the Cloud_Identity routes do today.
16. **The connection form starts with the Connection_Kind** (criteria 2.5, 2.9, 2.16, 2.18, 2.21). `GET /api/admin/connection-setup` answers a `ConnectionSetupView`: `storedKeysAllowed`, `aws.alwaysOn` (`null`, or the Rackwalk_AWS_Role ARN, the ExternalId, the quick-create link, and the trust and read policy texts), and `azure.entraApp` (`null`, or its client ID and redirect URI). The pure model `admin/connection-form.ts` gains `offeredKinds(adapterType, setup)`, the fields of each kind, the who-sees text of each kind, and the issues of each kind. The who-sees texts (criterion 2.9) are:
    - AWS Quick_Connect: "Every signed-in User sees everything that the role <role> can read in AWS account <id>, and only while a User who holds that role is connected."
    - Azure Quick_Connect: "Every signed-in User sees everything that a reader of the whole subscription can read, and only while such a User is connected."
    - AWS Always_On: "Every signed-in User sees everything that the role RackwalkReader can read, at all times."
    - Azure Always_On: "Every signed-in User sees everything that Rackwalk's app can read with the Reader role on the subscription, at all times."
    - Stored_Key: the existing text of administration decisions item 45.
    `ConnectionsPanel.tsx` renders the kind choice first and then the fields and links of the chosen kind. For Quick_Connect, a "Sign in" button creates the draft and runs the popup; the panel shows the user code, the account and role or subscription chosen, and Save. For AWS Always_On, the panel shows the ExternalId, the two policies as text, the quick-create link, the `roleArn` field, Test, and Save. For Azure Always_On, it shows the admin consent link, the command `az role assignment create --assignee <app> --role Reader --scope /subscriptions/<id>`, the tenant and subscription fields, "Verify with a sign-in", and Save, enabled once verified.
17. **Secrets** (criterion 3.14). Device codes, registered client secrets, tokens, and role credentials live only in flow state, the pending store, drafts, and the vault, all in memory and wrapped in `CloudCredentials` or `SecretValue`, which print `[redacted]`. Progress messages carry the user code only, which is shown to the User by design (criterion 2.2), and the verification URL. Failure reasons pass through `cleanCloudSignInReason`. The Rackwalk_Entra_App secret or certificate is a `SecretValue` resolved at startup.

### Changes Required

Assuming the root cause analysis is correct, the changes by file are:

**`packages/contract/src/connection.ts`**
1. `ConnectionKind`, `CONNECTION_KINDS`; `CloudConnection.connectionKind?`; `CloudConnectionStatus.noReader?: true`. The compile-time check that the status holds scalars only stays.

**`packages/contract/src/schemas/backend-config.ts`**
1. `connectionKindsConfigSchema` (design choice 4) and `connectionKinds: connectionKindsConfigSchema.optional()` in `backendConfigSchema`.
2. `adminConnectionRequestSchema`: `connectionKind` (optional on AWS and Azure; absent means `stored-key`, so today's requests keep their meaning), `draftId`, `cloudSignIn.options.roleName` (AWS) and `cloudSignIn.options.subscriptionId` (Azure).

**`packages/contract/src/admin.ts`**
1. `ConnectionView.connectionKind?` and `storedKeysRefused?`; `ConnectionSetupView`; `ConnectionDraftCreated`; `AdminErrorKind` gains `stored-keys-refused`, `ownership-not-verified`, `draft-not-found`, and `kind-not-offered`. The compile-time checks that a view holds no Secret_Reference extend to the new types.

**`packages/contract/src/access.ts` and `wire.ts`**
1. `AUTH_PATHS.cloudSignInDraftStart` (`/auth/cloud/drafts/:draftId/start`); `ACCESS_ROUTES` or `ADMIN_ROUTES` gain `connectionSetup` and `connectionDrafts`.
2. `CloudSignInProgressMessage` (`cloud-sign-in-progress`, with `connectionId` or `draftId`, `stage`, `userCode`, `expiresAt`, `pendingId`, `choices`) and `isCloudSignInProgressMessage`; `CloudSignInResultMessage` becomes a union with `connectionId` or `draftId`, and gains `adminConsentUrl?` and `selectionLabel?`; `CloudIdentityStatus.noReader?`.

**`packages/backend/src/auth/cloud-identity/flow.ts`**
1. The `device` step and `poll?`; `CloudSignInContext.purpose` (`connect`, `setup-aws`, `setup-azure`, `verify-azure`) and `draft?`; the `connected` step's optional `selection`.
2. `PendingCloudSignIn` gains `target` (`{ kind: "connection", connectionId }` or `{ kind: "draft", draftId }`) and `clientIp`. The TTL, the limit, and the Session rule stay.

**`packages/backend/src/auth/cloud-identity/device-poller.ts`** (new)
1. `DevicePoller` with `start(sessionKey, pendingId)`, `stop(pendingId)`, `endSession(sessionKey)`, and `stopAll()`, on the injected `Timers` and `Clock`. The pure `nextPoll(state, answer)` gives the next wait or the end, so Property 3 tests it without timers.

**`packages/backend/src/auth/cloud-identity/routes.ts`**
1. `actOn` splits into `applyStep(session, target, pending, step, clientIp)`, which returns what the popup gets, and the HTTP reply. The DevicePoller calls `applyStep` too.
2. The `device` case (design choice 2), the draft start route, the draft completion, and the JSON answer of the choose route.

**`packages/backend/src/auth/cloud-identity/drafts.ts`** (new)
1. `ConnectionDraftStore` (design choice 5): `open`, `find`, `complete`, `take`, `endSession`, 10 minutes, 100 at most.

**`packages/backend/src/auth/cloud-identity/vault.ts`**
1. `readerCredentials(key, connectionId)`, documented for the readers shell only; `connectedOf(connectionId)`, which lists the Sessions with a connected record for the Cloud_Connection and their connect times, without credentials; `tokenFor(key, connectionId, scope)` through `VaultFlow.tokenFor?`; `status` passes `noReader` through `VaultConnectionInfo`.

**`packages/backend/src/adapters/aws/sign-in-flow.ts`**
1. The device grant of design choice 1; `poll`; the `setup-aws` purpose with `ListAccounts` (paged) and `ListAccountRoles`; the Quick_Connect role label. `renew` and `revoke` stay.

**`packages/backend/src/adapters/aws/client.ts`, `assume-role-input.ts` (new), `reader-template.ts` (new), `registration.ts`**
1. `#assumeRole` takes its input from `assumeRoleInput`; `ROLE_SESSION_NAME` stays for configured Cloud_Connections.
2. `AwsClientInput.assumeRole`, and the reader source's `subscribe` that drops `#resolved` and the SDK clients.
3. `registration.ts` picks the credential source by Connection_Kind: the Cloud_Connection's own (Always_On, Stored_Key, configured) or the reader's (Quick_Connect).

**`packages/backend/templates/aws/rackwalk-reader.template.json`** (new)
1. The Reader_Template of design choice 10.

**`packages/backend/src/adapters/azure/sign-in-flow.ts`, `client.ts`, `entra-app.ts` (new), `read-permissions.ts` (new), `ownership-check.ts` (new), `registration.ts`**
1. The Rackwalk_Entra_App option, the `organizations` authority for `setup-azure`, `GET /subscriptions`, the consent-required failure with `adminConsentUrl`, `tokenFor` for the metrics audience.
2. `AzureApiInput.credential`; `AzureClient` takes an `AzureReadAuth` (`service-principal`, `entra-app`, or `reader`), and the reader mode uses the metrics token of design choice 9 for `readActivity`. The service principal mode keeps today's scopes.
3. `permitsAllReads` and the subscription read of the ownership check.

**`packages/backend/src/inventory/reading-identities.ts` (new), `quick-connect-readers.ts` (new), `inventory-service.ts`**
1. The pure ReaderState and `selectReader`; the shell of design choice 7.
2. `InventoryService`: the reader source for Quick_Connect entries, the `no-reader` tick outcome, `availability.noReader`, `readerChanged(connectionId)`. Quick_Connect entries resolve no read credentials, because they hold none.

**`packages/backend/src/sync/scheduler.ts`**
1. The `no-reader` outcome in `#settle`; `noReader` in `#statusChange`, set only where true; `refreshNow(connectionId)` for `readerChanged`.

**`packages/backend/src/administration/administration-service.ts`, `saved-connection-store.ts`, `routes.ts`, `external-id.ts` (new)**
1. `draftOf` and `missingFields` by Connection_Kind; `kindIssues`, `storedKeyIssues`, and the ownership check; Quick_Connect save with the draft's Cloud_Identity; `connectionSetup()`; `createDraft()`.
2. The document's `connectionKind` and its default (design choice 3).
3. `GET /api/admin/connection-setup` and `POST /api/admin/connection-drafts`, both with `manage-cloud-connections`.
4. `ExternalIdStore`.

**`packages/backend/src/storage/storage.ts`, `sqlite-storage.ts`**
1. `CREATE TABLE IF NOT EXISTS deployment_value`, `loadDeploymentValue(name)`, `ensureDeploymentValue(name, value, now)`.

**`packages/backend/src/audit/audit-entry.ts`**
1. The four event types of design choice 15 in `AuditEvent`, `AUDIT_OUTCOME_BY_EVENT`, and `ACTION_BY_EVENT`.

**`packages/backend/src/config/validate-config.ts`, `load-config.ts`**
1. The checks of design choice 4 and the resolution of the Rackwalk_Entra_App secret at startup.

**`packages/backend/src/backend.ts`**
1. Wiring: the ExternalIdStore, the Rackwalk_Entra_App credential factory, the flows with their options, the DevicePoller, the ConnectionDraftStore, the readers shell with the fan-out of vault notices, and the end of Session for the poller and the drafts.

**`packages/client/src/access/cloud-sign-in.ts`**
1. The progress messages, the `approve` and `choose` stages that ignore `closed`, `submitCloudSignInChoice` (form post with `Accept: application/json`), `popup.close()` on the result, and the draft variant `startDraftSignIn(draftId)`.

**`packages/client/src/admin/connection-form.ts`, `ConnectionsPanel.tsx`, `admin-api.ts`**
1. Design choice 16.

**`packages/client/src/status/banners.ts`, `overlays/Banners.tsx`, and the AccountPanel**
1. The `no-reader` reason and the Connect button of design choice 8, in every place that renders the banner model, the Fallback_View included.

**`packages/backend/test/support/fake-authorization-server.ts`, `test/support/arb/keyless.ts` (new)**
1. The fake's additions listed under "Testing Strategy"; the fast-check arbitraries of this spec.

**`README.md`**
1. The changes listed under "README changes".

### Open checks

| Open check of decisions.md | Result | Source |
|---|---|---|
| 1. Device grant for new public clients, refresh token | Settled for the grant: `RegisterClient` registers public clients for the device code and refresh token grants, and `CreateToken` takes `urn:ietf:params:oauth:grant-type:device_code`. The refresh token is documented as returned "if present", so the flow handles both outcomes: with one the Cloud_Identity is renewable, without one it expires with its role credentials (criterion 3.2), and a Reading_Cloud_Identity then hands over. | [RegisterClient](https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/API_RegisterClient.html), [CreateToken](https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/API_CreateToken.html) |
| 2. `issuerUrl` is the `startUrl` | Settled: `StartDeviceAuthorization` takes `startUrl`, the URL of the AWS access portal. | [StartDeviceAuthorization](https://docs.aws.amazon.com/singlesignon/latest/OIDCAPIReference/API_StartDeviceAuthorization.html) |
| 3. AWS CLI grants and loopback rule | Settled for the CLI: authorization code with PKCE by default since 2.22.0, device grant with `--use-device-code`. The loopback-only rule for public authorization-code clients is not in the API reference, which lists `InvalidRedirectUriException`; it rests on the provider's refusal text in bugfix 1.1, which the fake authorization server now reproduces. | [AWS CLI PKCE](https://aws.amazon.com/blogs/developer/aws-cli-adds-pkce-based-authorization-for-sso/), [`aws sso login`](https://awscli.amazonaws.com/v2/documentation/api/latest/reference/sso/login.html) |
| 4. Session lengths | Settled: the user interactive session lasts 8 hours by default, from 15 minutes to 90 days; a permission set's session lasts 1 hour by default, from 1 to 12 hours. A Reading_Cloud_Identity therefore reads for at most the shorter of the Rackwalk Session and the IAM Identity Center session, with role credentials minted again at least every 12 hours. | [User interactive sessions](https://docs.aws.amazon.com/singlesignon/latest/userguide/user-interactive-sessions.html), [Set session duration](https://docs.aws.amazon.com/singlesignon/latest/userguide/howtosessionduration.html) |
| 5. Organization instance | Settled: AWS recommends an organization instance for access across accounts, and account instances do not support it. AWS also announced in 2026-08 that management of AWS account access is optional for new organization instances, so README section 2 tells the Administrator to have it turned on. | [Account instances](https://docs.aws.amazon.com/singlesignon/latest/userguide/account-instances-identity-center.html), [What's new, 2026-08](https://aws.amazon.com/about-aws/whats-new/2026/08/aws-identity-center-accounts-optional/) |
| 6. ExternalId | Settled: AWS recommends an external ID that is unique per customer and that the third party relates to the customer; STS takes 2 to 1,224 characters of `[\w+=,.@:\/-]`. | [SEC03-BP05](https://docs.aws.amazon.com/wellarchitected/latest/framework/sec03-bp05.html), [AssumeRole](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRole.html) |
| 7. Quick-create link | Corrected: the documented form is `…/cloudformation/home?region=<r>#/stacks/create/review?templateURL=…&stackName=…&param_<Name>=…` with an S3 URL; the console asks for the IAM acknowledgment. Criterion 2.16 is amended to this form. | [Quick-create links](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cfn-console-create-stacks-quick-create-links.html) |
| 8. ARM role assignment after consent | Settled: admin consent creates the app's service principal in the tenant, and only then can a role be assigned to it. | [Enterprise application from a multitenant application](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/create-service-principal-cross-tenant) |
| 9. Delegated metrics token | Not settled. The metrics clients default to the audience `https://metrics.monitor.azure.com`, and Azure Monitor rejects a token of another audience, but no page states whether Entra ID issues a delegated token for it to a multi-tenant app. Design choice 9 covers both outcomes. The same Azure Monitor statement conflicts with today's `createAzureSdkApis`, which builds `MetricsClient` with the ARM scope and a comment that the batch endpoint accepts it; this design keeps that behavior for Always_On and Stored_Key (criterion 3.13) and records the conflict for a separate check. | [MetricsClient](https://learn.microsoft.com/en-us/python/api/azure-monitor-querymetrics/azure.monitor.querymetrics.metricsclient?view=azure-python), [Azure Monitor REST API index](https://learn.microsoft.com/en-us/Azure/azure-monitor/fundamentals/azure-monitor-rest-api-index) |
| 10. Workspaces | Unchanged: "deployment" stands for the Workspace. The ExternalId row and the Stored_Keys_Setting move to the Workspace when Workspaces exist. | |

Content from the sources above was rephrased for compliance with licensing restrictions.

### Spec amendments

Design makes these amendments when the fix is implemented, each with the new wording's direction:

- **keyless-connections `bugfix.md`, criterion 2.5**: Azure Quick_Connect and Azure Always_On are offered only where the Backend_Configuration names the Rackwalk_Entra_App, because both run through it (design choice 4).
- **keyless-connections `bugfix.md`, criterion 2.16**: the quick-create link takes the documented form of design choice 10.
- **hall-model `requirements.md`, Requirement 1, criteria 15, 16, 17, 23, and 24**: each keeps its wording for every Cloud_Connection and gains "except a Quick_Connect Cloud_Connection, which reads only under a Reading_Cloud_Identity (keyless-connections criteria 2.11 to 2.13)". Criterion 15 adds that a Quick_Connect Cloud_Connection in the No_Reader state makes no authentication attempt.
- **hall-model `design.md`, Data Models, "Cloud_Connection and status"**: `connectionKind` and `noReader`, and the `no-reader` tick outcome.
- **hall-view `requirements.md`, Requirement 6, criteria 4 and 8, and the Stale_Indicator entry of the shared glossary** (`rackwalk-product.md`): the Stale_Indicator also shows, with the reason "Nobody who can read this account is connected" and a control that starts the Cloud_Sign_In, while the Cloud_Connection_Status reports No_Reader, and criterion 8 removes it only when the status is fresh and not No_Reader. `bugfix.md` does not list this amendment; design choice 8 needs it.
- **administration `requirements.md`, Requirement 1, criteria 1, 4, 5, and 9, and Requirement 2, criteria 2 and 7**: "the Cloud_Connection's credentials" becomes "the read credentials of the Cloud_Connection's Connection_Kind", with Quick_Connect reading under a Reading_Cloud_Identity, and criterion 1 saves the Connection_Kind.
- **administration `requirements.md`, Requirement 1, criterion 16**: the statement of what every signed-in User sees names the five texts of design choice 16.
- **administration `requirements.md`, Requirement 2, criterion 9, and the Cloud_Sign_In rows of the table**: AWS through the device authorization grant of IAM Identity Center with the user code shown in Rackwalk; Azure through the Rackwalk_Entra_App where the Backend_Configuration names one, and through the Cloud_Connection's own app registration otherwise.
- **administration `design.md`, design choice 10**: superseded by keyless-connections design choice 1. **Design choice 11**: gains design choice 13. **Design choice 18**: gains the read credentials and options of each Connection_Kind (design choice 3) and the `connectionKinds` section.
- **administration `decisions.md`, item 45**: what the credentials show becomes what each Connection_Kind shows, with the texts of design choice 16. Items 39 (Administrator Role for every action), 42(d) (IAM Identity Center as the AWS Cloud_Sign_In), and 50 (the role choice) stay and are cited.
- **access-and-audit `requirements.md`, Requirement 3, criterion 5**: adds "and, while the Cloud_Identity is the Reading_Cloud_Identity of a Quick_Connect Cloud_Connection, for that Cloud_Connection's reads, no longer than the owner's Session".
- **access-and-audit `requirements.md`, Requirement 4, criterion 2**: adds the start and stop of reading under a Reading_Cloud_Identity and the Azure ownership check.
- **access-and-audit `design.md`, design choice 10**: the flow interface gains the `device` step, `poll`, the purposes, the DevicePoller, and the progress message; design choice 11 gains `readerCredentials` and `tokenFor`.

### README changes

- **Section 1a**: replace "One deployment serves one organization." and the advice to run one deployment per organization with neutral wording: every User of a deployment sees every Cloud_Connection of that deployment; a deployment may serve several organizations, each connecting its own account or subscription, and the Stored_Keys_Setting can refuse stored keys there; organizations whose Users must not see each other's halls use separate deployments until Workspaces exist.
- **Section 2 (AWS)**: start with Quick_Connect (an organization instance of IAM Identity Center with AWS account access on, a permission set with the read actions for the Users who read, and the Cloud_Sign_In in the Cloud_Connections panel) and Always_On (the `connectionKinds.aws` settings, publishing `rackwalk-reader.template.json` to S3, `sts:AssumeRole` on `arn:aws:iam::*:role/RackwalkReader` for the Rackwalk_AWS_Role, and the quick-create link). Then the stored keys, for deployments that allow them, with the configured `externalId` Secret_Reference and the note on `sts:RoleSessionName`. The read action list matches `AWS_READ_ACTIONS`.
- **Section 3 (Azure)**: start with the Rackwalk_Entra_App (multi-tenant web app, redirect URI `<publicUrl>/auth/cloud/callback`, delegated `user_impersonation` of Azure Service Management, a certificate or client secret through a Secret_Reference), then Quick_Connect, then Always_On with admin consent, the Reader role assignment, and the ownership check. Then the service principal with a client secret, for deployments that allow stored keys, and the per-Cloud_Connection app registration for sovereign clouds. Section 3a states that an Azure Quick_Connect Cloud_Connection reads Activity_Values only where Entra ID issues the metrics token.
- **Section 4**: the new environment variables (`RACKWALK_ENTRA_CERT_PEM` or the client secret).
- **Section 6**: step 1 becomes: click **Connect with AWS IAM Identity Center**; the window opens AWS with a code filled in; check that the account panel shows the same code, then approve at AWS; pick the role in Rackwalk if you hold several.

## Testing Strategy

### Validation Approach

The testing strategy follows a two-phase approach: first, surface counterexamples that demonstrate the bug on unfixed code, then verify the fix works correctly and preserves existing behavior. Every property test runs at least 100 iterations (`{ numRuns: 100 }` or more) and carries the tag `// Feature: keyless-connections, Property N: <title>`. Unit and property tests of one source file sit next to it in `src/`; tests that span modules go in the package's `test/`; arbitraries and fakes go in `test/support/`. No test reaches AWS or Azure.

### Exploratory Bug Condition Checking

**Goal**: Surface counterexamples that demonstrate the bug BEFORE implementing the fix. Confirm or refute the root cause analysis. If we refute, we will need to re-hypothesize.

**Test Plan**: First extend the fake authorization server so that `RegisterClient` refuses a public client with the `authorization_code` grant and any redirect URI that is not on the loopback interface with `InvalidRedirectUriException` and the description "Requested client type must use loopback interface for redirect". Then run the tests below against F, in `packages/backend/test/keyless-connections.exploration.test.ts`.

**Test Cases**:
1. **Non-loopback AWS sign-in**: run `createAwsCloudSignInFlow({ endpoints })` with `callbackUrl` `https://rackwalk.example.com/auth/cloud/callback`; `begin` fails with the message of bugfix 1.1 (will fail on unfixed code).
2. **Keyless AWS create**: `AdministrationService.create` of an AWS request without credentials is rejected with "The AWS credentials need an access key (accessKeyId and secretAccessKey) or a roleArn" (will fail on unfixed code).
3. **Saved roleArn AssumeRole**: an `AwsClient` with a recording STS sender reads a saved `roleArn`; the command has `RoleSessionName: "rackwalk-read"` and no `ExternalId` (will fail on unfixed code).
4. **Azure without clientId**: an Azure request without `cloudSignIn.options.clientId` is rejected (will fail on unfixed code).
5. **Stored-keys setting**: a Backend_Configuration with `connectionKinds.storedKeys: "refused"` is rejected by `backendConfigSchema` as an unknown key (will fail on unfixed code).
6. **Loopback edge case**: the same as case 1 with `http://127.0.0.1:8081` registers and redirects (may pass on unfixed code, which confirms that the defect lies in the loopback rule).

**Expected Counterexamples**:
- The registration refusal for every non-loopback callback; the fixed session name and missing ExternalId; the key-only validation; the unknown-key rejection.
- Possible causes: the grant choice of administration design choice 10, the credential model of design choice 18, the constant input of `#assumeRole`.

### Fix Checking

**Goal**: Verify that for all inputs where the bug condition holds, the fixed function produces the expected behavior.

**Pseudocode:**
```
FOR ALL X WHERE isBugCondition(X) DO
  result := F'(X)
  ASSERT expectedBehavior(X, result)
END FOR
```

Property 1 is checked as one property over a generated mix of the three input kinds, with the fake authorization server for the sign-in, a recording STS sender for `AssumeRole`, and an in-memory `Storage` for the creates. Properties 3 to 7, 9, 11, 12, 14, and 15 check the parts.

### Preservation Checking

**Goal**: Verify that for all inputs where the bug condition does NOT hold, the fixed function produces the same result as the original function.

**Pseudocode:**
```
FOR ALL X WHERE NOT isBugCondition(X) DO
  ASSERT F(X) = F'(X)
END FOR
```

**Testing Approach**: Property-based testing is recommended for preservation checking because:
- It generates many test cases automatically across the input domain
- It catches edge cases that manual unit tests might miss
- It provides strong guarantees that behavior is unchanged for all non-buggy inputs

**Test Plan**: Before the fix, record the behavior of F for generated inputs outside C as golden data in `packages/backend/test/support/preservation/`: the admin decisions and saved documents for Stored_Key and simulated requests, the provider requests of the Azure sign-in without a Rackwalk_Entra_App, the `AssumeRole` inputs of configured Cloud_Connections, the Cloud_Connection_Status sequences of the scheduler tests, and the Audit_Entries of today's events. Property 2 then compares F' against them.

**Test Cases**:
1. **Configured AWS AssumeRole**: for any configured Cloud_Connection without an `externalId` Secret_Reference, the `AssumeRoleCommand` input equals F's (Property 4).
2. **Azure sign-in without the Rackwalk_Entra_App**: for any tenant, client, and endpoint, the authorize URL, token requests, and renewal equal F's (Property 14).
3. **Stored_Key administration with the setting unset**: for any request and stored row, the decision and saved document equal F's (Properties 9 and 10).
4. **Status and banners**: for any scheduler run of a Cloud_Connection that is not Quick_Connect, every Cloud_Connection_Status equals F's, and the banner model of every status without `noReader` equals F's (Property 8).
5. **Operations isolation**: for any vault state with Reading_Cloud_Identities, `credentialsFor` gives the same answer as F for every Session, User, and Cloud_Connection (Property 7).
6. **Audit_Entries**: for any event that existed before the fix, the Audit_Entry equals F's (Property 13).

### Unit Tests

- AWS flow against the fake: `begin` registers a device-grant client without `redirectUris` on both a loopback and a non-loopback `publicUrl`; `poll` maps `AuthorizationPendingException`, `SlowDownException`, `AccessDeniedException`, and `ExpiredTokenException`; `setup-aws` pages `ListAccounts` and `ListAccountRoles` (regression test 1 of decisions.md).
- Azure flow against the fake: the `organizations` authority, the consent-required answer with the admin consent link, client credentials for a named tenant with a client secret and with a certificate assertion, and the refusal for a tenant that did not consent (regression test 2).
- Routes: a `device` step answers 302 to the verification URL and sends the progress message with the user code; a JSON choice answers 204; an expired pending Cloud_Sign_In stops the poller.
- `assumeRoleInput` examples: a UUID identifier, `aws-demo`, an identifier with spaces, a 100-character identifier (regression test 4).
- ExternalIdStore: first read generates, later reads and a restart over the same file return the same value; two concurrent first reads give one value.
- `permitsAllReads` examples: Reader, Owner, Contributor, a custom role with `notActions` of a read (regression test 3, Azure part).
- Ownership check: a 200 passes; 403 and 404 fail and write `azure-ownership-check-failed` (regression test 5).
- Stored_Keys_Setting: create and change with an AWS access key or Azure client secret are rejected with `stored-keys-refused`; a saved `roleArn` passes; Stored_Key is absent from `offeredKinds` (regression test 6).
- Client: the progress stage ignores `closed`; the Stale_Indicator shows the No_Reader reason and the Connect button; the form offers Always_On on AWS only with both settings.

### Property-Based Tests

- `adapters/aws/assume-role-input.property.test.ts`: Property 4, over arbitrary identifiers (including UUIDs and strings outside the STS pattern), ARNs, and origins.
- `auth/cloud-identity/device-poller.property.test.ts`: Property 3, over generated answer sequences, intervals, and expiries, with a fake clock.
- `inventory/reading-identities.property.test.ts`: Property 7, over generated event sequences on several Sessions, with a model that counts the reads that `tick` sends and their credentials, so the reads stop in No_Reader and resume when a Qualifying_Cloud_Identity connects (regression test 3).
- `adapters/azure/read-permissions.property.test.ts` and `inventory/qualifying.property.test.ts`: Property 6.
- `administration/administration-service.kinds.property.test.ts`: Properties 9 and 11, and the create part of Property 1.
- `administration/saved-connection-store.kind.property.test.ts`: Property 10.
- `administration/external-id.property.test.ts`: Property 5.
- `adapters/aws/reader-template.property.test.ts`: Property 12, which also parses the template file and checks that its trust policy names `RackwalkPrincipal` as the only principal and requires `sts:ExternalId` (regression test 4).
- `audit/audit-entry.keyless.property.test.ts`: Property 13.
- `test/keyless-connections.secrets.property.test.ts`: Property 15, which scans every message, view, entry, and captured log line for the generated secret values.
- `packages/client/src/status/banners.no-reader.property.test.ts`: Property 8.
- `test/keyless-connections.preservation.property.test.ts`: Property 2 against the golden data.

### Integration Tests

- `test/keyless-connections.aws.integration.test.ts`: a backend on a non-loopback `publicUrl` with the fake authorization server; an Operator connects through the device grant, sees the user code over the socket, approves at the fake, picks a role in the opener, and runs a simulated permission check under the new Cloud_Identity.
- `test/keyless-connections.quick-connect.integration.test.ts`: an Administrator creates an AWS Quick_Connect Cloud_Connection through a draft, the Data_Halls appear, the Administrator's Session ends, the status reports `noReader` with the Stale_Indicator and no Unavailable_Banner, a second User with the saved role connects, and reading resumes with a `cloud-connection-reader-stopped` and a `cloud-connection-reader-started` Audit_Entry. The same flow runs on Azure with the metrics token both issued and refused.
- `test/keyless-connections.always-on.integration.test.ts`: AWS Always_On saves a `roleArn`, and the recording STS sender sees the ExternalId and `rackwalk-<id>`; Azure Always_On refuses a save without a verified draft and reads with client credentials for the tenant after one.
- `test/keyless-connections.restart.integration.test.ts`: a restart over the same SQLite file keeps the ExternalId, reads old rows as Stored_Key, and starts Quick_Connect Cloud_Connections in No_Reader.

The fake authorization server (`test/support/fake-authorization-server.ts`) gains, for these tests:
- IAM Identity Center: the loopback rule of `RegisterClient`; `POST /device_authorization` (`StartDeviceAuthorization`); `approveDevice(userCode)` and `denyDevice(userCode)`; the device-code grant of `CreateToken` with `AuthorizationPendingException`, `SlowDownException` (`config.aws.slowDowns`), `AccessDeniedException`, and `ExpiredTokenException`; `GET /assignment/accounts` (`ListAccounts`, paged).
- Entra ID: `config.azure.requireAdminConsent`; the `client_credentials` grant with a client secret or a client assertion, refused for a tenant outside `config.azure.consentedTenants`; refresh-token redemption for `https://metrics.monitor.azure.com/.default` while `config.azure.issueMetricsToken` is on, `invalid_resource` otherwise.
- An ARM stand-in on the same server: `GET /subscriptions`, `GET /subscriptions/<id>` (200, 403, or 404 by configuration), and `GET /subscriptions/<id>/providers/Microsoft.Authorization/permissions`.
