# Rackwalk setup: Cognito sign-in, AWS and Azure

## Quick start: a simulated cloud, no setup

This is the easiest way to try Rackwalk. It needs Node.js 26 (22.18 or later also works) and nothing else a real deployment needs: no certificate, Identity_Provider, cloud account, or environment variable.

1. From the repository root, install and start:

   ```
   npm ci
   npm run start:simulated
   ```

   The first run builds the workspace and the client, which takes a few minutes. Wait for `Simulated Rackwalk: open http://localhost:8081/`.
2. Open `http://localhost:8081/`, with `localhost`, not `127.0.0.1`. You are signed in as Local Administrator at once.
3. Pick a hall in the Hall_Selector. Walk with W, A, S, D or the arrow keys, and turn with Q and E or by holding the right mouse button
   and moving the mouse. `?` lists every key.
4. To run Operations, connect the simulated identity. In the account panel, each Cloud_Connection has its own row: click
   **Connect with Simulated sign-in** on the row of each one you want to operate in. A window opens and closes at once,
   and the row shows `Connected as Simulated identity of Local Administrator.`
5. Walk up to a VM_Server, within 3 m, and press its power button: a Stopped VM powers on, and a Running VM asks you to confirm Power_Off.
   The simulated cloud permits every Operation and carries it out after a short delay, while the button's ring pulses.

The halls are the same on every run; the Layouts are kept in `packages/backend/var/simulated.sqlite`, which you can delete to start afresh. To use another port after a first full run: `npm run start:simulated --workspace=@rackwalk/backend -- --port 8091`.

Anyone who reaches the port is an Administrator. It listens on 127.0.0.1 only; do not expose it to a network. The launcher is `packages/backend/dev/start-simulated.ts`. The rest of this README sets up a real deployment.

## Prerequisites

- Node.js 26, then from the repository root: `npm ci`, then `npm run build`.
- A localhost TLS certificate in `packages/backend/var/tls/localhost.crt` and `localhost.key`.
  See the header of `packages/backend/config/example.simulated.json` for mkcert and OpenSSL commands.
- A configuration file of your own: copy `packages/backend/config/example.simulated.json`, for example to
  `packages/backend/config/local.json`, and edit the copy as below. This README calls it the configuration file.

## 1. Amazon Cognito as the Identity Provider

1. Create a Cognito user pool, and give it a domain so the managed sign-in pages work.
2. Create two groups, `rackwalk-admins` and `rackwalk-users`. Add your users to them.

   > To add a user, have them sign up with the link on the sign-in page and confirm with the emailed code, then add them to a group from AWS console. Until then Rackwalk refuses the sign-in. This needs self-registration on in the user pool. It avoids the temporary password of a user that you create in the console (currently running into issues on the sign in page with such users).
3. Create an app client with a client secret:
   - Grant type: authorization code. Scopes: `openid`, `profile`, `email`.
   - Callback URL: `https://localhost:8081/auth/callback`
   - Sign-out URL: `https://localhost:8081/auth/signed-out`
4. In the configuration file, set the `access` section:

   ```jsonc
   "access": {
     "identityProvider": {
       "issuer": "https://cognito-idp.<region>.amazonaws.com/<userPoolId>",
       "clientId": "<app client id>",
       "clientSecret": { "secretRef": { "env": "RACKWALK_OIDC_CLIENT_SECRET" } },
       "groupsClaim": "cognito:groups"
     },
     "roleGroups": { "Member": ["rackwalk-users"], "Administrator": ["rackwalk-admins"] }
   }
   ```

   Cognito puts groups in the `cognito:groups` claim, not in `groups`.

## 1a. Who sees what

Every User who can sign in sees every Data_Hall of every Cloud_Connection in this deployment, whatever the Role. This is by design. Cognito, like any Identity_Provider, decides only who may sign in and which groups they are in. Rackwalk does not limit a User to some Cloud_Connections or Data_Halls.

- The Roles differ only in what a User may change in Rackwalk. An Administrator also manages Cloud_Connections, Layout_Definitions, and Topology_Definitions.
- To limit what Users see, limit what each Cloud_Connection may read at the provider.
- One deployment may serve several organizations, each connecting its own AWS account or Azure subscription. Set `connectionKinds.storedKeys` to `"refused"` (section 2.1) so that such a deployment keeps no organization's keys.
- Organizations whose Users must not see each other's halls need separate deployments, until Rackwalk has Workspaces. The deployments can share one user pool: give each organization its own groups, and name only those groups in that deployment's `roleGroups`.
- A user whose groups are in no Role's list is refused at sign-in. Do not add every new user of the pool to a group in `roleGroups` automatically, for example at self sign-up, unless each of them may see everything.

What a User may do to a resource is a separate matter: the provider decides each Operation under the User's own cloud sign-in (sections 2 and 3).

## 2. AWS connection (read access)

This README connects an AWS account with a **stored key**: an access key, or a role that the backend assumes, which Rackwalk keeps and reads with at all times.
To read without a stored key, see [docs/quick-connect.md](docs/quick-connect.md), which also compares the kinds, and [docs/always-on.md](docs/always-on.md).

The stored key needs these read actions:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Resource": "*",
      "Action": [
        "ec2:DescribeRegions",
        "ec2:DescribeInstances",
        "ec2:DescribeInstanceStatus",
        "ec2:DescribeInstanceTypes",
        "resource-explorer-2:ListIndexes",
        "resource-explorer-2:Search",
        "ec2:DescribeNetworkInterfaces",
        "ec2:DescribeSubnets",
        "ec2:DescribeVpcs",
        "ec2:DescribeSecurityGroups",
        "cloudwatch:GetMetricData"
      ]
    }
  ]
}
```

`cloudwatch:GetMetricData` is needed only for the activity reads (section 3a).

### 2.1 Stored key

1. Create an IAM user, or a role for Rackwalk to assume, with the read policy above. If you use a role, the backend's own AWS identity also needs `sts:AssumeRole` on it.
2. Add the connection to `cloudConnections`. The `cloudSignIn` options come from section 2.2; without them, Users see the hall but cannot run Operations,
   and "Connect with AWS IAM Identity Center" fails at once.

   ```jsonc
   {
     "id": "my-aws", "name": "My AWS account", "adapterType": "aws",
     "credentials": {
       "accessKeyId":     { "secretRef": { "env": "RACKWALK_AWS_KEY_ID" } },
       "secretAccessKey": { "secretRef": { "env": "RACKWALK_AWS_SECRET" } }
       // or: "roleArn":    { "secretRef": { "env": "RACKWALK_AWS_ROLE_ARN" } },
       //     "externalId": { "secretRef": { "env": "RACKWALK_AWS_EXTERNAL_ID" } }   // optional
     },
     "cloudSignIn": { "options": {
       "region": "<identity center home region>",
       "issuerUrl": "<AWS access portal URL, e.g. https://d-xxxxxxxxxx.awsapps.com/start>",
       "accountId": "<12-digit account id>"
     } }
   }
   ```

A `roleArn` in `cloudConnections` is assumed with the session name `rackwalk-read`, and with an ExternalId only where `externalId` names one.
A `roleArn` saved in the Cloud_Connections panel is assumed with the deployment's ExternalId and the session name `rackwalk-<identifier>`,
so the account's CloudTrail shows which Cloud_Connection read. A trust policy that requires `sts:RoleSessionName` to equal `rackwalk-read` therefore refuses saved Cloud_Connections.

A deployment that serves several organizations can refuse stored keys with `"connectionKinds": { "storedKeys": "refused" }`.
The Cloud_Connections panel then offers no stored-key kind, and rejects saved Cloud_Connections that hold an AWS access key or an Azure client secret.

### 2.2 IAM Identity Center (for Operations)

User sign-in to AWS goes through IAM Identity Center. Operations (power, reboot, suspend) need it; reading with a stored key does not.
IAM Identity Center must be an organization instance with AWS account access turned on; an account instance has no permission sets. In the organization's management account, in the Identity Center home Region:

- _Multi-account permissions → Permission sets → Create permission set → Custom permission set_,
  name it `RackwalkOperator`, with an inline policy that allows `ec2:StartInstances`, `ec2:StopInstances`, and `ec2:RebootInstances`.
  For the network extension's Disconnect and Connect, add `ec2:ModifyNetworkInterfaceAttribute`,
  `ec2:DetachNetworkInterface`, `ec2:AttachNetworkInterface`, `ec2:CreateSecurityGroup`,
  `ec2:RevokeSecurityGroupEgress`, `ec2:CreateTags`, and `ec2:DescribeSecurityGroups`.
- _Multi-account permissions → AWS accounts_: tick the account, _Assign users or groups_,
  pick the users, then `RackwalkOperator`.
- Note the Region and the AWS access portal URL (the start URL, `https://d-xxxxxxxxxx.awsapps.com/start`, under _Settings_).

## 3. Azure connection (read access)

This README connects an Azure subscription with a **stored key**: the client secret of a service principal.
To read without a stored key, see [docs/azure-keyless.md](docs/azure-keyless.md).

### 3.1 Stored key

1. Create a service principal with Reader access:
   `az ad sp create-for-rbac --name rackwalk-reader --role Reader --scopes /subscriptions/<subscriptionId>`
2. Add the connection:

   ```jsonc
   {
     "id": "my-azure", "name": "My Azure subscription", "adapterType": "azure",
     "credentials": {
       "tenantId":       { "secretRef": { "env": "AZ_TENANT_ID" } },
       "clientId":       { "secretRef": { "env": "AZ_CLIENT_ID" } },
       "clientSecret":   { "secretRef": { "env": "AZ_CLIENT_SECRET" } },
       "subscriptionId": { "secretRef": { "env": "AZ_SUBSCRIPTION_ID" } }
     },
     "cloudSignIn": { "options": { "tenantId": "<tenant>", "clientId": "<sign-in app id>" } }
   }
   ```

   The `cloudSignIn` options come from section 3.2; without them, Users see the hall but cannot run Operations.

A deployment in a sovereign Azure cloud also sets the `endpoint` of each Azure Cloud_Connection.

### 3.2 Microsoft Entra ID, for Operations

User sign-in to Azure goes through an app registration in Microsoft Entra ID. Operations need it; reading with a stored key does not.

1. Register a web app in Microsoft Entra ID.
   - Web redirect URI: `<publicUrl>/auth/cloud/callback`, here `https://localhost:8081/auth/cloud/callback`.
   - Delegated permission: Azure Service Management, `user_impersonation`.
2. Name its application (client) ID as `clientId` and the tenant as `tenantId` in the `cloudSignIn` options of the Cloud_Connection (section 3.1).

## 3a. Activity reads (CPU, memory, traffic)

Each Cloud_Connection reads its Activity_Values once per Activity_Interval, in seconds. 0 turns the reads off.

| Adapter type | Setting                                          | Default | Allowed values     |
| ------------ | ------------------------------------------------ | ------- | ------------------ |
| Simulated    | `"simulated": { "activityIntervalSeconds": … }`  | 60      | 0, or 10 to 3,600  |
| AWS, Azure   | `"activityIntervalSeconds": …` on the connection | 0 (off) | 0, or 300 to 3,600 |

The Administrator's Cloud_Connections panel has the same field. The provider reads cost money, which is why they are off by default:

- **AWS** reads `CPUUtilization`, `NetworkIn`, and `NetworkOut` of each VM through CloudWatch `GetMetricData`, which costs $0.01 per 1,000 metrics requested, with no free tier. No memory, and no traffic per network interface.
  - Price per 30-day month = VMs × 3 × (2,592,000 ÷ Activity_Interval) × $0.01 ÷ 1,000 = **VMs × $77.76 ÷ Activity_Interval**.
  - Example: 20,000 VMs at 300 s cost about $5,184 a month, and at 3,600 s about $432.
- **Azure** reads the CPU, memory, and traffic of each VM and the traffic of each network interface through `metrics:getBatch`. Each call covers up to 50 resources of one subscription, Region, and resource type. Microsoft's answers give 1,000,000 calls a month free and $0.01 per 1,000 calls after that.
  - Calls per read = the sum over each subscription, Region, and type of ⌈resources ÷ 50⌉.
  - Calls per month = calls per read × 2,592,000 ÷ Activity_Interval.
  - Price per month = max(0, calls per month − 1,000,000) × $0.01 ÷ 1,000.
  - Example: 20,000 VMs and 20,000 network interfaces at 300 s make 800 calls per read and about $59 a month.

These are US list prices found on 2026-11-30. Sources and details: `.kiro/specs/hall-polish/decisions.md`, item 37.

**Azure role.** The Reader role in section 3 is enough for `metrics:getBatch`. Microsoft's docs ask for Monitoring Reader on the subscription ([Migrate to the getBatch API](https://learn.microsoft.com/en-us/azure/azure-monitor/essentials/migrate-to-batch-api)). The built-in role definitions show why Reader is enough:

- Reader grants `*/read` and no data actions ([Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/general#reader)).
- Monitoring Reader grants `*/read` plus two actions that have nothing to do with metrics, `Microsoft.OperationalInsights/workspaces/search/action` and `Microsoft.Support/*`, and also no data actions ([Monitoring Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/monitor#monitoring-reader)).
- `Microsoft.Insights/Metrics/Read` is a control-plane action, which `*/read` covers. The only metrics data action is `Microsoft.Insights/Metrics/Write` ([Microsoft.Insights permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/monitor#microsoftinsights)).

Assign the role on the subscription itself, not only on resource groups, because the batch API is a subscription-level API.

## 3b. Cloud_Connections saved in the panel

An Administrator can also add a stored-key Cloud_Connection in the Cloud_Connections panel, behind the `Administration` button, in place of `cloudConnections`.
Saved Cloud_Connections that hold a credential, such as a `roleArn` or a stored key, need `RACKWALK_CREDENTIAL_KEY`, a base64 key of 32 random bytes.

## 4. Set environment variables (Windows example)

```powershell
$env:RACKWALK_OIDC_CLIENT_SECRET = "<cognito app client secret>"
$env:RACKWALK_CREDENTIAL_KEY     = "<base64 32-byte key>"   # only for Cloud_Connections saved in the panel (section 3b)

# Stored keys (sections 2.1 and 3.1).
# Not AWS_ACCESS_KEY_ID: the AWS SDK would take that as the backend's own identity.
$env:RACKWALK_AWS_KEY_ID = "<access key id>"
$env:RACKWALK_AWS_SECRET = "<secret access key>"

$env:AZ_TENANT_ID       = "<tenant id>"
$env:AZ_CLIENT_ID       = "<service principal app id>"
$env:AZ_CLIENT_SECRET   = "<service principal password>"
$env:AZ_SUBSCRIPTION_ID = "<subscription id>"
```

## 5. Run

Set the environment variables named above (`RACKWALK_OIDC_CLIENT_SECRET`, the AWS and Azure ones, and optionally `RACKWALK_CREDENTIAL_KEY`). Then:

```
cd packages/backend
node dist/main.js --config config/local.json   # your configuration file
```
Open `https://localhost:8081/` and sign in with a Cognito user. Each AWS Region or Azure location
with VMs appears as a Data_Hall. There are only VM_Racks, because neither provider exposes Hosts.
Credentials go in environment variables, never in the file: the backend refuses plain-text credentials at startup.

## 6. Operate a VM (AWS example)

1. Open the account panel and click **Connect with AWS IAM Identity Center**. The window opens AWS with a code filled in.
   Check that the account panel shows the same code, then sign in and approve at AWS. Pick the role in Rackwalk if you hold several.
   The panel then shows `Connected as RackwalkOperator in AWS account <id>.`
2. Walk up to a VM_Server and press its power button: a Stopped VM powers on, a Running VM asks you to confirm Power_Off.
   From farther away, the press only selects the server.

If the press does not power the VM, check that the account panel shows the connection, and that the permission set
allows the action (section 2.2): AWS refuses the dry-run of an action that the role lacks.
