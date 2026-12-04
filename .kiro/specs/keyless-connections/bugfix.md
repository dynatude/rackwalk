# Bugfix Requirements Document

## Introduction

**Keyless Connections.** Three defects affect how Rackwalk connects to AWS accounts and Azure subscriptions. The AWS Cloud_Sign_In fails on every Rackwalk_Backend whose `server.publicUrl` is not on the loopback interface. Every saved Cloud_Connection reads with a long-lived key. Nothing stops the Rackwalk_Backend from assuming a role in an account that the Administrator does not control. A Rackwalk deployment can serve several organizations, each connecting its own AWS account or Azure subscription, and the third defect lets the Administrator of one organization read the account of another.

**Defect 1: the AWS Cloud_Sign_In cannot work on a server.** With `cloudSignIn` set on an AWS Cloud_Connection, "Connect with AWS IAM Identity Center" reports "The cloud sign-in failed: Registering Rackwalk failed at AWS IAM Identity Center: Requested client type must use loopback interface for redirect". administration design choice 10 registers Rackwalk with the account's IAM Identity Center as a public client for the authorization-code grant with PKCE, with the redirect URI `<publicUrl>/auth/cloud/callback` (`packages/backend/src/adapters/aws/sign-in-flow.ts`, `begin`). IAM Identity Center accepts a public authorization-code client only with a redirect to the loopback interface, as the AWS CLI uses it on the User's own machine, and a server's callback is never on the loopback interface. No spec noticed this. Without a Cloud_Identity, no User can run an Operation on an AWS Cloud_Connection. The Azure Cloud_Sign_In is not affected, because Entra ID accepts the web redirect URI of a registered web app.

**Defect 2: read credentials are long-lived keys.** An AWS Cloud_Connection reads with an IAM access key or a `roleArn`, and an Azure Cloud_Connection with the client secret of a service principal (administration design choice 18). Many organizations cannot create such keys, and a Rackwalk_Backend that stores the keys of other organizations' accounts is a target. Each Azure Cloud_Connection also needs an Entra app registration of its own in the connected tenant for the Cloud_Sign_In.

**Defect 3: nothing stops an Administrator from reading the account of another organization.** The Rackwalk_Backend assumes any `roleArn` that an Administrator enters, with its own AWS identity, with no `ExternalId`, and with the fixed role session name `rackwalk-read` (`packages/backend/src/adapters/aws/client.ts`, `#assumeRole`). A multi-tenant Azure app that reads with its own credentials would have the same problem for every tenant that consented to it. This is the confused-deputy problem.

**Bug condition.** The defects occur for an AWS Cloud_Sign_In whose callback is not on the loopback interface, for every saved Cloud_Connection that can read only through a stored key, and for every `roleArn` that the Rackwalk_Backend assumes without an `ExternalId`.

**Chosen fix (user decisions).** The AWS Cloud_Sign_In moves to the OAuth 2.0 device authorization grant of IAM Identity Center, and creating a Cloud_Connection of either provider starts with a choice of Connection_Kind. Every Operation stays under the requesting User's own Cloud_Identity, whatever the Connection_Kind. The decisions behind the criteria are in `.kiro/specs/keyless-connections/decisions.md`: items 1 to 12 record the user's decisions on the fix, and item 13 settles how a saved `roleArn` relates to the stored keys. The same file lists the open checks against the providers that design must make, the regression tests that design and tasks must cover, and the points that are out of scope: Operations under a Reading_Cloud_Identity, connecting many accounts or subscriptions at once, the Rackwalk_Entra_App in sovereign Azure clouds, and Workspaces. Until Workspaces exist, "deployment" stands for the Workspace.

**Terms new in this spec.**

- **Connection_Kind**: How a saved AWS or Azure Cloud_Connection reads: Quick_Connect, Always_On, or Stored_Key.
- **Quick_Connect**: The Connection_Kind that stores no read credentials and reads only through a Reading_Cloud_Identity.
- **Always_On**: The Connection_Kind that reads at all times without a stored key: on AWS, through a role in the connected account that trusts the Rackwalk_AWS_Role with the ExternalId; on Azure, through the Rackwalk_Entra_App with the Reader role on the subscription.
- **Stored_Key**: The Connection_Kind that reads with stored credentials as Rackwalk does today: an IAM access key or a `roleArn` on AWS, and the client secret of a service principal on Azure.
- **ExternalId**: The value that AWS STS `AssumeRole` passes as `sts:ExternalId`, which the trust policy of a role in the connected account can require. The Rackwalk_Backend has one ExternalId per deployment.
- **Rackwalk_AWS_Role**: The AWS role under which the Rackwalk_Backend itself runs, for example the task role of its container, which the Backend_Configuration names.
- **Rackwalk_Entra_App**: Rackwalk's own multi-tenant Microsoft Entra app, which the Backend_Configuration names by its client ID and its certificate or client secret, given as a Secret_Reference. It is a web app with Rackwalk's callback `<publicUrl>/auth/cloud/callback` as its redirect URI and the delegated permission `user_impersonation` of Azure Service Management.
- **Reader_Template**: The CloudFormation template in the repository that creates the read-only role `RackwalkReader` in the AWS account of a Cloud_Connection.
- **Qualifying_Cloud_Identity**: A Cloud_Identity, connected for a Quick_Connect Cloud_Connection, that can read everything that the Cloud_Connection covers (criterion 2.10).
- **Reading_Cloud_Identity**: The one Qualifying_Cloud_Identity under which the Inventory_Service reads a Quick_Connect Cloud_Connection at a time.
- **No_Reader**: The state of a Quick_Connect Cloud_Connection while no Session holds a Qualifying_Cloud_Identity for it. It is a state beside Unavailable, which stays the state of a failed authentication.
- **Stored_Keys_Setting**: The Backend_Configuration setting that allows or refuses saved Stored_Key Cloud_Connections.

**Specs that the fix amends.** Design updates the following criteria and design choices, and names the new wording of each:

- hall-model Requirement 1, criteria 15 to 17, 23, and 24, administration Requirement 1, criteria 1, 4, 5, and 9, and administration Requirement 2, criteria 2 and 7. Each of these has every Cloud_Connection read with its own credentials at all times. Quick_Connect becomes the exception: a Quick_Connect Cloud_Connection reads only under a Reading_Cloud_Identity (criteria 2.11 to 2.13).
- administration Requirement 1, criterion 16, which states what every signed-in User sees. It gains the wording for each Connection_Kind (criterion 2.9).
- administration Requirement 2, criterion 9, and the Cloud_Sign_In rows of both providers in the table of administration Requirement 2. The AWS row moves to the device authorization grant (criteria 2.1 to 2.4), and the Azure row names the Rackwalk_Entra_App where the Backend_Configuration names one (criterion 2.20).
- administration design choice 10, the AWS Cloud_Sign_In through the authorization-code grant, which criterion 2.1 replaces; design choice 11, the Azure Cloud_Sign_In, which gains the Rackwalk_Entra_App; design choice 18, the read credentials and Cloud_Sign_In settings of each provider, which gains the Connection_Kinds; and administration decisions item 45, what the credentials of a Cloud_Connection show.
- access-and-audit Requirement 3, criterion 5, and the flow interface of access-and-audit design choice 10. The flow interface gains a step that sends the popup to the provider and continues by polling (criterion 2.4). A Cloud_Identity that is the Reading_Cloud_Identity also serves the reads of its Cloud_Connection for every User, still no longer than its owner's Session (criterion 2.11).
- access-and-audit Requirement 4, criterion 2, which gains the Audit_Entries for the start and end of reading under a Reading_Cloud_Identity and for the Azure ownership check (criterion 2.23).

## Bug Analysis

### Current Behavior (Defect)

1.1 WHEN a User starts the Cloud_Sign_In of an AWS Cloud_Connection on a Rackwalk_Backend whose `server.publicUrl` is not on the loopback interface THEN the system registers Rackwalk at IAM Identity Center as a public client for the authorization-code grant with the redirect URI `<publicUrl>/auth/cloud/callback`, IAM Identity Center refuses the registration, and the popup shows "The cloud sign-in failed: Registering Rackwalk failed at AWS IAM Identity Center: Requested client type must use loopback interface for redirect"

1.2 WHEN the AWS Cloud_Sign_In fails as in 1.1 THEN the system connects no Cloud_Identity for any AWS Cloud_Connection, so no User can run an Operation on an AWS Cloud_Connection, and the Cloud_Sign_In interface offers no step other than a redirect to the provider followed by a callback, through which another grant could continue

1.3 WHEN an Administrator creates an AWS Cloud_Connection THEN the system accepts it only with an IAM access key (`accessKeyId` and `secretAccessKey`, with an optional `sessionToken`) or a `roleArn` as read credentials, so an Administrator who cannot or will not create such credentials cannot connect the account, and an access key is kept as a long-lived key

1.4 WHEN an Administrator creates an Azure Cloud_Connection THEN the system accepts it only with the `tenantId`, `clientId`, `clientSecret`, and `subscriptionId` of a service principal as read credentials, so an Administrator who cannot or will not create a client secret cannot connect the subscription, and the client secret is kept as a long-lived key

1.5 WHEN an Administrator sets up the Cloud_Sign_In of an Azure Cloud_Connection THEN the system requires the `tenantId` and `clientId` of an Entra app registration in the connected tenant, because the Rackwalk_Backend has no Entra app of its own

1.6 WHEN the Rackwalk_Backend reads a Cloud_Connection whose read credentials are a `roleArn` THEN the system calls `AssumeRole` with its own AWS identity, without an ExternalId, and with the fixed role session name `rackwalk-read`, so an Administrator can read any account whose role trusts that identity, including the account of another organization, and the account's AWS CloudTrail does not show which Cloud_Connection read

1.7 WHEN a deployment serves several organizations, each connecting its own account or subscription THEN the system offers no setting that refuses saved Cloud_Connections holding an AWS access key or an Azure client secret

### Expected Behavior (Correct)

2.1 WHEN a User starts the Cloud_Sign_In of an AWS Cloud_Connection, whether or not `server.publicUrl` is on the loopback interface THEN the system SHALL register Rackwalk at IAM Identity Center as a public client for the device authorization grant and the refresh-token grant (`RegisterClient` with `clientType` `public`, the grant types `urn:ietf:params:oauth:grant-type:device_code` and `refresh_token`, the scope `sso:account:access`, and no `redirectUris`), start the device authorization with the Cloud_Connection's `issuerUrl` as the start URL (`StartDeviceAuthorization`, which returns `deviceCode`, `userCode`, `verificationUriComplete`, `expiresIn`, and `interval`), and send the popup to `verificationUriComplete`, the verification URL with the user code filled in, where the User signs in and approves (decisions items 1 and 2)

2.2 WHILE the system waits for the approval of an AWS Cloud_Sign_In THEN the Rackwalk_Client SHALL show the user code that IAM Identity Center returned beside the text "Waiting for approval at AWS IAM Identity Center…" and ask the User to approve only where AWS shows the same code (decisions item 3)

2.3 WHILE an AWS Cloud_Sign_In waits for the approval THEN the system SHALL call `CreateToken` with the device-code grant every `interval` seconds, keep waiting on `AuthorizationPendingException`, add 5 seconds to the interval on each `SlowDownException`, fail the Cloud_Sign_In as cancelled on `AccessDeniedException`, and fail it with a message to start the Cloud_Sign_In again on `ExpiredTokenException` or when `expiresIn` seconds have passed since the device authorization started

2.4 WHEN an AWS Cloud_Sign_In connects, fails, or reaches the choice of role THEN the system SHALL offer, in the Cloud_Sign_In interface, a step that sends the popup to the provider and continues by polling, let the Rackwalk_Client learn that outcome while the popup shows a page of AWS, offer the choice of role in Rackwalk, either by bringing the popup back to Rackwalk's choice page or by showing the choice in the opener, and close the popup when the Cloud_Sign_In ends

2.5 WHEN an Administrator creates an AWS or Azure Cloud_Connection THEN the Rackwalk_Client SHALL first offer the choice of Connection_Kind, Quick_Connect, Always_On, or Stored_Key, and then the fields and links of the chosen Connection_Kind, offering Always_On on AWS only where the Backend_Configuration names the Rackwalk_AWS_Role and the location of the Reader_Template, Quick_Connect and Always_On on Azure only where the Backend_Configuration names the Rackwalk_Entra_App, and Stored_Key only where the Stored_Keys_Setting allows it

2.6 WHEN an Administrator creates an AWS Quick_Connect Cloud_Connection THEN the system SHALL ask for the AWS access portal URL and the IAM Identity Center Region, run the Cloud_Sign_In of 2.1, and let the Administrator pick an account from the accounts that IAM Identity Center lists for the Administrator (`ListAccounts`) and a role from the Administrator's roles in that account (`ListAccountRoles`)

2.7 WHEN an Administrator creates an Azure Quick_Connect Cloud_Connection THEN the system SHALL sign the Administrator in at Entra ID through the Rackwalk_Entra_App at the `organizations` authority, let the Administrator pick a subscription from those that Azure Resource Manager lists for the Administrator (`GET /subscriptions`), and take the tenant from the `tid` claim of the token (decisions item 11)

2.8 WHEN an Administrator completes the creation of a Quick_Connect Cloud_Connection THEN the system SHALL save the Cloud_Connection with the values of 2.6 or 2.7 and no read credentials, connect the Administrator's Cloud_Identity for it from the same sign-in, and start reading at once

2.9 WHILE an Administrator creates or changes a Cloud_Connection THEN the Rackwalk_Client SHALL state, as administration Requirement 1, criterion 16 asks, what every signed-in User sees for the chosen Connection_Kind: for Quick_Connect, everything that the saved role (AWS) or a reader of the whole subscription (Azure) can read, and only while such a User is connected

2.10 WHEN a Cloud_Identity is connected for a Quick_Connect Cloud_Connection THEN the system SHALL count it as a Qualifying_Cloud_Identity exactly where, on AWS, it holds the saved role in the saved account, or, on Azure, it belongs to the saved tenant and its permissions at the scope of the saved subscription, as `Microsoft.Authorization/permissions` reports them for the permission check, include `*/read` (decisions item 4)

2.11 WHILE at least one Session holds a Qualifying_Cloud_Identity for a Quick_Connect Cloud_Connection THEN the Inventory_Service SHALL read the Cloud_Connection under one Qualifying_Cloud_Identity of any User's Session as the Reading_Cloud_Identity, keep it until it ends, then move to another Qualifying_Cloud_Identity, and use every other Cloud_Identity of the Cloud_Connection for its owner's Operations and permission checks only, holding no credential of a Reading_Cloud_Identity longer than its owner's Session (decisions items 4 and 5)

2.12 WHILE no Session holds a Qualifying_Cloud_Identity for a Quick_Connect Cloud_Connection THEN the system SHALL put the Cloud_Connection in the No_Reader state, read nothing from the provider for it, and show its Data_Halls with their last state, with the Stale_Indicator, the reason "Nobody who can read this account is connected", and the control that starts the Cloud_Sign_In, without marking the Cloud_Connection Unavailable (decisions item 5)

2.13 WHEN the Inventory_Service reads the Activity_Values of a Quick_Connect Cloud_Connection THEN the system SHALL read them under the Reading_Cloud_Identity by the rule of 2.11, and read none in the No_Reader state. On Azure, these reads call `metrics:getBatch` at `https://<region>.metrics.monitor.azure.com` with a token for the audience `https://metrics.monitor.azure.com`, not for Azure Resource Manager (open check 9 in decisions.md)

2.14 WHEN an Administrator creates an AWS Always_On Cloud_Connection THEN the system SHALL offer the Reader_Template, which takes the parameters `ExternalId` and `RackwalkPrincipal`, whose role `RackwalkReader` holds the read policy of README section 2 and a trust policy that allows `sts:AssumeRole` only to the Rackwalk_AWS_Role, given as `RackwalkPrincipal`, and only with `sts:ExternalId` equal to the `ExternalId` parameter, and whose output is the role's ARN (decisions item 10)

2.15 WHEN the Rackwalk_Backend assumes the `roleArn` of a saved AWS Cloud_Connection, of any Connection_Kind THEN the system SHALL send the deployment's ExternalId and a role session name that holds the Cloud_Connection's identifier with every `AssumeRole`, so that the AWS CloudTrail of the connected account shows which Cloud_Connection read, and for an AWS Cloud_Connection of the Backend_Configuration it SHALL send an ExternalId only where the Cloud_Connection names an `externalId` Secret_Reference (decisions items 8 and 13)

2.16 WHILE an Administrator creates an AWS Always_On Cloud_Connection THEN the Rackwalk_Client SHALL show the ExternalId, the policies of the Reader_Template as text, and the CloudFormation quick-create link `https://<region>.console.aws.amazon.com/cloudformation/home?region=<region>#/stacks/create/review?templateURL=<Reader_Template location on S3>&stackName=Rackwalk&param_ExternalId=<ExternalId>&param_RackwalkPrincipal=<ARN of the Rackwalk_AWS_Role>`, where `<region>` is the Region that the Reader_Template's S3 URL names, through which the Administrator confirms the stack in the AWS console, and SHALL take the role ARN that the stack outputs, which the Administrator enters in the form, as the Cloud_Connection's `roleArn`

2.17 WHEN the Rackwalk_Backend first needs the deployment's ExternalId THEN the system SHALL generate it once from 32 random bytes, encoded as base64url, keep it across restarts, show it in Cloud_Connection management, and never change it (decisions item 7)

2.18 WHEN an Administrator creates an Azure Always_On Cloud_Connection THEN the system SHALL offer the admin consent link of 2.21 for the Cloud_Connection's tenant and the command `az role assignment create --assignee <client ID of the Rackwalk_Entra_App> --role Reader --scope /subscriptions/<subscription ID>`, or the same steps in the Azure portal, that give the Rackwalk_Entra_App the Reader role on the subscription, which also covers `metrics:getBatch` (README section 3a), and SHALL read the Cloud_Connection with client credentials of the Rackwalk_Entra_App for the Cloud_Connection's tenant (decisions item 11)

2.19 WHEN an Administrator creates an Azure Always_On Cloud_Connection or changes its tenant or subscription THEN the system SHALL save the creation or change only after the Administrator completes a Cloud_Sign_In in that tenant whose token can read that subscription, and reject it with an error otherwise (decisions item 12)

2.20 WHERE the Backend_Configuration names the Rackwalk_Entra_App THEN the system SHALL run every Azure Cloud_Sign_In through the Rackwalk_Entra_App at the Cloud_Connection's tenant and accept Azure Cloud_Connections without `cloudSignIn.options.clientId` (decisions item 11)

2.21 WHEN Entra ID answers a Cloud_Sign_In through the Rackwalk_Entra_App that the tenant requires admin consent THEN the Rackwalk_Client SHALL offer the admin consent link `https://login.microsoftonline.com/<tenant>/adminconsent?client_id=<app>` with the failure reason

2.22 WHERE the Stored_Keys_Setting refuses stored keys THEN the system SHALL reject the creation of a saved Cloud_Connection, and a change of a saved Cloud_Connection, that holds an AWS access key or an Azure client secret as read credentials, with an error stating that the deployment does not accept stored keys, and SHALL not offer the Stored_Key Connection_Kind (decisions items 9 and 13)

2.23 WHEN the Inventory_Service starts or stops reading a Quick_Connect Cloud_Connection under a Reading_Cloud_Identity, or an ownership check of 2.19 passes or fails THEN the Audit_Log SHALL record an Audit_Entry with the event type, the Cloud_Connection as the target, the name of the Cloud_Identity concerned, and the Audit_Outcome

2.24 WHEN an Administrator reads the README THEN sections 2 and 3 SHALL start with the two Connection_Kinds without keys and describe the stored keys after them, for deployments that allow them, and section 6 SHALL name the user code and the approval at AWS

### Unchanged Behavior (Regression Prevention)

3.1 WHEN a User runs the Cloud_Sign_In of an Azure Cloud_Connection THEN the system SHALL CONTINUE TO use the authorization-code flow with PKCE through a redirect and a callback, at the Cloud_Connection's tenant and the authority of its endpoint, with delegated access to Azure Resource Manager and renewal through the refresh token, and, where the Backend_Configuration names no Rackwalk_Entra_App, through the Cloud_Connection's own app registration as today

3.2 WHEN an AWS Cloud_Sign_In has an access token THEN the system SHALL CONTINUE TO list the User's roles for the Cloud_Connection's account, connect with the one role or the role that the User chooses (administration decisions item 50), fail with a message where the User holds no role, mint the role's temporary credentials, include the role in the name of the Cloud_Identity, and renew without the User where IAM Identity Center issued a refresh token

3.3 WHEN a User requests an Operation or a permission check on a Cloud_Connection of any Connection_Kind THEN the system SHALL CONTINUE TO run it only with the credentials of that User's own Cloud_Identity, and never with a Reading_Cloud_Identity of another User or with the read credentials of the Cloud_Connection

3.4 WHEN the Rackwalk_Backend loads an AWS or Azure Cloud_Connection from the Backend_Configuration with an access key, a `roleArn`, or a service principal THEN the system SHALL CONTINUE TO read each credential through its Secret_Reference, abort startup for a plain-text credential, keep the Cloud_Connection read-only in Cloud_Connection management, and read as before, a `roleArn` without an `externalId` Secret_Reference included

3.5 WHERE the Stored_Keys_Setting is not set THEN the system SHALL CONTINUE TO accept saved Cloud_Connections with an AWS access key, an AWS `roleArn`, or an Azure service principal, store their credentials encrypted at rest, and read with them as before

3.6 WHEN a Cloud_Sign_In of any provider is pending THEN the system SHALL CONTINUE TO keep it for at most 10 minutes from its start, at most 1,000 at a time with the oldest dropped first, and find it only from the Session that started it

3.7 WHEN a User connects a Cloud_Identity through any Cloud_Sign_In THEN the system SHALL CONTINUE TO let the User sign in at the provider and enter no provider password, key, or token into Rackwalk (access-and-audit Requirement 3, criterion 3)

3.8 WHEN a Session ends or a User disconnects a Cloud_Identity THEN the system SHALL CONTINUE TO delete the Cloud_Identity's credentials and revoke them where the provider can, and to mark a Cloud_Identity that expires without renewal as expired

3.9 WHEN an Always_On or Stored_Key Cloud_Connection fails to authenticate with the provider THEN the system SHALL CONTINUE TO mark it Unavailable, record the error for Administrators, and try to authenticate once per Refresh_Interval

3.10 WHEN a User completes or fails a Cloud_Sign_In, disconnects a Cloud_Identity, or a Cloud_Identity expires, or an Administrator creates, changes, or deletes a Cloud_Connection THEN the Audit_Log SHALL CONTINUE TO record the same Audit_Entries as before, with the Audit_Entry of an administration change written before the change takes effect

3.11 WHEN a User without the Administrator Role requests to create, change, or delete a Cloud_Connection of any Connection_Kind THEN the system SHALL CONTINUE TO reject the request with an authorization error (decisions item 6)

3.12 WHEN a Cloud_Connection uses the Simulated_Adapter THEN the system SHALL CONTINUE TO create, read, and sign in to it as before, with no Connection_Kind

3.13 WHEN a Production_Adapter reads an account or subscription with credentials that may read the same resources as before THEN the system SHALL CONTINUE TO report the same Inventory, Capability_Set, Regions, and records for Administrators, and send read requests only

3.14 WHEN the Rackwalk_Backend sends a response to a Rackwalk_Client or writes a log line THEN the system SHALL CONTINUE TO exclude every credential, every Cloud_Sign_In secret, and every credential of a Cloud_Identity, naming a Secret_Reference only

3.15 WHEN the Rackwalk_Backend has assumed the `roleArn` of a Cloud_Connection THEN the system SHALL CONTINUE TO share one `AssumeRole` among the requests that run at the same time and keep the temporary credentials until five minutes before they expire
