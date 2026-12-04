# Decisions Log: keyless-connections

This file holds the Additions to Confirm of the keyless-connections bugfix spec. A reference such as "keyless-connections decisions item 4" in any spec means item 4 below. Each item names the criteria of `bugfix.md` that state it and gives the reason. The items titled "(user decision)" record decisions of the user: items 1 to 12 are the user's decisions on the fix, and item 13 was decided while `bugfix.md` was written. The criteria in `bugfix.md` are complete without this file.

## Additions to Confirm

1. **Device grant for every AWS Cloud_Sign_In (user decision)** (criteria 2.1 to 2.4). The AWS Cloud_Sign_In uses the OAuth 2.0 device authorization grant of IAM Identity Center, also where `server.publicUrl` is on the loopback interface, so that there is one AWS flow to build and test. IAM Identity Center accepts a public client for the authorization-code grant only with a redirect to the loopback interface, which a server's callback never is. This supersedes administration design choice 10.
2. **IAM Identity Center stays the only AWS Cloud_Sign_In (user decision)** (criteria 2.1 and 3.2). This keeps administration decisions items 42(d) and 50. Federating the Rackwalk Identity_Provider with IAM roles through `AssumeRoleWithWebIdentity` would lose the permission sets of each User and the sign-in at the provider.
3. **The AWS user code is shown in Rackwalk (user decision)** (criterion 2.2). The Rackwalk_Client shows the `userCode` while it waits for the approval and asks the User to approve only where AWS shows the same code. This guards against approving a request that someone else started.
4. **A Quick_Connect Cloud_Connection reads through any User who can read all of it (user decision)** (criteria 2.10 and 2.11). On AWS, a Qualifying_Cloud_Identity holds exactly the saved role in the saved account. On Azure, it belongs to the saved tenant and its permissions at the subscription scope include `*/read`, as `Microsoft.Authorization/permissions` reports them, which the permission check already reads. What every User sees then does not depend on who is connected, and the Data_Halls do not change when the Reading_Cloud_Identity changes. Only the provider's own record shows whose Cloud_Identity read.
5. **Nothing outlives the Sessions (user decision)** (criteria 2.11, 2.12, and 3.8). Rackwalk stores no provider token and no role credential for reading. A Quick_Connect Cloud_Connection stops reading when the last Qualifying_Cloud_Identity ends and shows its last state as stale, in the No_Reader state. An IAM Identity Center access token with `sso:account:access` reaches every account and role assigned to the person, and an Entra ID token for Azure Resource Manager reaches every subscription that the person can see, so neither is kept beyond its owner's Session.
6. **Only Administrators create a Cloud_Connection of any kind (user decision)** (criterion 3.11). This keeps administration decisions item 39.
7. **One ExternalId per deployment (user decision)** (criterion 2.17). The Rackwalk_Backend generates the ExternalId once, from 32 random bytes encoded as base64url, shows it in Cloud_Connection management, and never changes it, because a change would lock out every role in a connected account whose trust policy names it. Once Workspaces exist, there is one ExternalId per Workspace.
8. **Saved AWS Cloud_Connections always send the ExternalId (user decision)** (criterion 2.15). Cloud_Connections in the Backend_Configuration send one only where they name an `externalId` Secret_Reference, so that existing configurations keep working (criterion 3.4).
9. **Stored keys are a deployment setting (user decision)** (criteria 2.22 and 3.5). The Stored_Keys_Setting allows Stored_Key Cloud_Connections by default, so that existing deployments keep working as they do, and a deployment that serves several organizations can refuse them.
10. **The AWS trust policy names Rackwalk's role, not its account (user decision)** (criterion 2.14). The trust policy of the role that the Reader_Template creates allows `sts:AssumeRole` only to the Rackwalk_AWS_Role, so that no other principal in Rackwalk's AWS account can assume the role of a connected account.
11. **One Rackwalk_Entra_App for the Azure Cloud_Sign_In and the Always_On reads (user decision)** (criteria 2.7, 2.18, and 2.20). The Rackwalk_Entra_App authenticates with a certificate, or a client secret, through a Secret_Reference. Where a deployment names no Rackwalk_Entra_App, each Azure Cloud_Connection keeps its own app registration (criterion 3.1), which deployments in sovereign Azure clouds need.
12. **Azure Always_On needs the ownership check (user decision)** (criterion 2.19). Azure has no ExternalId. Without the check, an Administrator could name a tenant and subscription that consented to the Rackwalk_Entra_App for another organization and read them.
13. **A saved roleArn always carries the ExternalId (user decision)** (criteria 2.15 and 2.22). The Stored_Keys_Setting could also have governed a saved AWS `roleArn` that is assumed without the ExternalId. Item 8 has every saved AWS Cloud_Connection send the ExternalId, so no saved `roleArn` is assumed without it. The user decided that item 8 holds: every saved `roleArn` is assumed with the ExternalId, so the Stored_Keys_Setting governs the AWS access key and the Azure client secret of saved Cloud_Connections only. A `roleArn` assumed without an ExternalId exists only in the Backend_Configuration.

## Open checks for design

The criteria rest on the following points about the providers. They are not settled requirements, and design.md confirms or corrects each one, with a source.

1. IAM Identity Center still offers the device authorization grant to newly registered public clients and issues a refresh token for it.
2. `issuerUrl`, the AWS access portal URL (`https://d-xxxxxxxxxx.awsapps.com/start`, administration design choice 18; the tests use `https://example.awsapps.com/start`), is the `startUrl` that `StartDeviceAuthorization` takes.
3. The AWS CLI uses the authorization-code grant with a loopback redirect (`http://127.0.0.1:<port>/oauth/callback`) by default and the device grant with `--use-device-code`, and the OpenID Connect registration rules allow native clients only custom URI schemes or `http` loopback redirects.
4. The session length that the IAM Identity Center administrator of the connected organization sets (8 hours by default), and the 1 to 12 hours (1 hour by default) for which a permission set gives role credentials, which `GetRoleCredentials` can mint again while the access token lasts.
5. AWS Quick_Connect needs an organization instance of IAM Identity Center, because an account instance has no permission sets and no account access.
6. AWS recommends that a third party require an ExternalId that it generates, unique for each organization whose account it reads. The ExternalId is not a secret and holds 2 to 1,224 characters of letters, digits, and `+=,.@:/-_`.
7. A CloudFormation quick-create link takes `templateURL` (an S3 URL), `stackName`, and `param_<Name>`, and the console still asks the Administrator to confirm that the stack creates IAM resources.
8. Azure Resource Manager has no application permissions: an app reads a subscription through an Azure role assignment on its service principal, which exists in the connected tenant only after consent.
9. Whether Entra ID issues a delegated token for `https://metrics.monitor.azure.com` to the Rackwalk_Entra_App. The Azure reader calls Azure Resource Manager and, for Activity_Values, `https://<region>.metrics.monitor.azure.com` (`packages/backend/src/adapters/azure/client.ts`). Where Entra ID issues no such token, Azure Quick_Connect has no Activity reads, or reads metrics per resource through Azure Resource Manager.
10. Workspaces, one shared deployment for many organizations, are not in the specs yet. Until they are, "deployment" in this spec stands for the Workspace.

## Regression tests for design and tasks

design.md and tasks.md cover at least the following tests.

1. **The fake authorization server plays the AWS device grant.** It answers `StartDeviceAuthorization` and the `CreateToken` errors `AuthorizationPendingException`, `SlowDownException`, `AccessDeniedException`, and `ExpiredTokenException`, and it answers `ListAccounts`. It refuses to register a public authorization-code client with a redirect URI that is not on the loopback interface, so that the old flow cannot pass again (criteria 1.1, 2.1, 2.3, and 2.6).
2. **The fake authorization server plays Entra ID.** It answers at the `organizations` authority, gives the answer that the tenant requires admin consent, and issues client credentials for a named tenant (criteria 2.7, 2.18, and 2.21).
3. **Reader selection on both providers.** A Qualifying_Cloud_Identity reads, a Cloud_Identity that does not qualify never reads, and the Quick_Connect Cloud_Connection enters the No_Reader state when the last Qualifying_Cloud_Identity ends and reads again when one connects (criteria 2.10 to 2.12).
4. **AssumeRole carries the ExternalId and the role session name.** Every `AssumeRole` of a saved AWS Cloud_Connection carries the deployment's ExternalId and a role session name that holds the Cloud_Connection's identifier, and the trust policy of the Reader_Template names the Rackwalk_AWS_Role as the principal and requires `sts:ExternalId` (criteria 2.14 and 2.15).
5. **The Azure ownership check.** The check refuses a tenant or a subscription that the Administrator's Cloud_Sign_In cannot read (criterion 2.19).
6. **The Stored_Keys_Setting.** Where the setting refuses stored keys, the creation and the change of a saved Cloud_Connection with an AWS access key or an Azure client secret are rejected (criterion 2.22).

## Out of scope

- Operations under a Reading_Cloud_Identity: every Operation stays under the requesting User's own Cloud_Identity.
- Connecting many accounts or subscriptions at once, such as through CloudFormation StackSets, Azure management groups, or Azure Lighthouse.
- The Rackwalk_Entra_App in sovereign Azure clouds: such Cloud_Connections keep their own app registration.
- Workspaces themselves.
