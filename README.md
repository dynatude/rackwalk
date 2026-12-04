# Rackwalk setup: Cognito sign-in, AWS and Azure

## Prerequisites

- Node.js 26, then from the repository root: `npm ci`, then `npm run build`.
- A localhost TLS certificate in `packages/backend/var/tls/localhost.crt` and `localhost.key`.
  See the header of `packages/backend/config/example.simulated.json` for mkcert and OpenSSL commands.
- A configuration file of your own: copy `packages/backend/config/example.simulated.json`, for example to
  `packages/backend/config/local.json`, and edit the copy as below. This README calls it the configuration file.

## 1. Amazon Cognito as the Identity Provider

1. Create a Cognito user pool, and give it a domain so the managed sign-in pages work.
2. Create two groups, `rackwalk-admins` and `rackwalk-users`. Add your users to them.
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
- One deployment may serve several organizations, each connecting its own AWS account or Azure subscription. Set `connectionKinds.storedKeys` to `"refused"` (section 2) so that such a deployment keeps no organization's keys.
- Organizations whose Users must not see each other's halls need separate deployments, until Rackwalk has Workspaces. The deployments can share one user pool: give each organization its own groups, and name only those groups in that deployment's `roleGroups`.
- A user whose groups are in no Role's list is refused at sign-in. Do not add every new user of the pool to a group in `roleGroups` automatically, for example at self sign-up, unless each of them may see everything.

What a User may do to a resource is a separate matter: the provider decides each Operation under the User's own cloud sign-in (sections 2 and 3).

## 2. AWS connection (read access)

An Administrator adds an AWS Cloud_Connection in the Cloud_Connections panel and first picks how it reads:
**Quick_Connect** or **Always_On**, which keep no key, or a **stored key**, where the deployment allows it.
Every kind reads with these actions, which the Reader_Template (`packages/backend/templates/aws/rackwalk-reader.template.json`) also grants:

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

### 2.1 IAM Identity Center (Quick_Connect, and Operations for every kind)

User sign-in to AWS goes through IAM Identity Center. Operations (power, reboot, suspend) need it for every kind, and Quick_Connect also reads through it.
IAM Identity Center must be an organization instance with AWS account access turned on; an account instance has no permission sets.
In the organization's management account, in the Identity Center home Region:

- _Multi-account permissions → Permission sets → Create permission set → Custom permission set_,
  name it `RackwalkOperator`, with an inline policy that allows `ec2:StartInstances`, `ec2:StopInstances`, and `ec2:RebootInstances`.
  For a Quick_Connect Cloud_Connection, add the read actions above to the permission set of the Users who read.
  For the network extension's Disconnect and Connect, add `ec2:ModifyNetworkInterfaceAttribute`,
  `ec2:DetachNetworkInterface`, `ec2:AttachNetworkInterface`, `ec2:CreateSecurityGroup`,
  `ec2:RevokeSecurityGroupEgress`, `ec2:CreateTags`, and `ec2:DescribeSecurityGroups`.
- _Multi-account permissions → AWS accounts_: tick the account, _Assign users or groups_,
  pick the users, then `RackwalkOperator`.
- Note the Region and the AWS access portal URL (the start URL, `https://d-xxxxxxxxxx.awsapps.com/start`, under _Settings_).

### 2.2 Quick_Connect

1. In the Cloud_Connections panel, choose AWS, then **Quick_Connect**, and enter the AWS access portal URL and the IAM Identity Center Region.
2. Sign in at AWS in the window that opens (section 6 shows the code check), then pick the account and the role that reads.
3. Save. Rackwalk keeps no credentials for the Cloud_Connection. It reads under the Cloud_Sign_In of a connected User who holds the saved role in the saved account, and starts at once with yours.

While no such User is connected, the Cloud_Connection reads nothing. Its halls keep their last state with the Stale_Indicator,
the reason "Nobody who can read this account is connected", and a **Connect** button. After a restart its halls appear once such a User connects.

### 2.3 Always_On

Always_On reads at all times through a role `RackwalkReader` in the connected account, which trusts only Rackwalk's own AWS role (the Rackwalk_AWS_Role) and only with the deployment's ExternalId.

1. Run the backend under an AWS identity of its own, for example the task role of its container: the SDK's default credential chain gives it.
   That role is the Rackwalk_AWS_Role. Give it `sts:AssumeRole` on `arn:aws:iam::*:role/RackwalkReader`.
2. Publish `packages/backend/templates/aws/rackwalk-reader.template.json` to an S3 bucket, at a URL that names the bucket's Region,
   such as `https://<bucket>.s3.<region>.amazonaws.com/rackwalk-reader.template.json`. Account owners must be able to read it.
3. Name both in the configuration file:

   ```jsonc
   "connectionKinds": {
     "aws": {
       "rackwalkRoleArn": "arn:aws:iam::<rackwalk account id>:role/<rackwalk role name>",
       "readerTemplateUrl": "https://<bucket>.s3.<region>.amazonaws.com/rackwalk-reader.template.json"
     }
   }
   ```

   Always_On on AWS is offered only where both are set. The backend refuses to start where the ARN is no IAM role ARN or the URL is no S3 URL that names its Region.
4. In the Cloud_Connections panel, choose AWS, then **Always_On**. The form shows the ExternalId, the trust and read policies as text, and a CloudFormation quick-create link.
   The owner of the account opens the link while signed in to that account, acknowledges that the stack creates IAM resources, and creates the stack `Rackwalk`.
5. Paste the stack's `RoleArn` output into the form, press **Test**, and save.

The deployment's ExternalId is generated once and never changes. It is not a secret.

### 2.4 Stored keys

A deployment that serves several organizations can refuse stored keys with `"connectionKinds": { "storedKeys": "refused" }`.
The panel then offers no stored-key kind, and rejects saved Cloud_Connections that hold an AWS access key or an Azure client secret.
Where stored keys are allowed, which is the default:

1. Create an IAM user, or a role for Rackwalk to assume, with the read policy above. If you use a role, the backend's own AWS identity also needs `sts:AssumeRole` on it.
2. Add the connection to `cloudConnections`. The `cloudSignIn` options come from section 2.1; without them, Users see the hall but cannot run Operations,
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

## 3. Azure connection (read access)

### 3.1 The Rackwalk Entra app

Azure Quick_Connect and Always_On run through one Entra app of the deployment, the Rackwalk_Entra_App, and are offered only where the configuration file names it.

1. Register a web app in Microsoft Entra ID for accounts in any organizational directory (multi-tenant).
   - Web redirect URI: `<publicUrl>/auth/cloud/callback`, here `https://localhost:8081/auth/cloud/callback`.
   - Delegated permission: Azure Service Management, `user_impersonation`.
   - Upload a certificate, or add a client secret.
2. Name it in the configuration file, with exactly one of `certificate` (a PEM holding the certificate and its private key) and `clientSecret`:

   ```jsonc
   "connectionKinds": {
     "azure": {
       "entraApp": {
         "clientId": "<application (client) id>",
         "certificate": { "secretRef": { "env": "RACKWALK_ENTRA_CERT_PEM" } }
         // or: "clientSecret": { "secretRef": { "env": "RACKWALK_ENTRA_CLIENT_SECRET" } }
       }
     }
   }
   ```

   Every Azure Cloud_Sign_In of the deployment then runs through this app, so Azure Cloud_Connections need no `cloudSignIn.options.clientId`.
   A tenant that requires admin consent refuses the sign-in until an administrator of that tenant consents; the panel shows the consent link
   `https://login.microsoftonline.com/<tenant>/adminconsent?client_id=<app>`.

### 3.2 Quick_Connect

1. In the Cloud_Connections panel, choose Azure, then **Quick_Connect**, and sign in at Microsoft in the window that opens.
2. Pick the subscription. Your sign-in must be able to read the whole subscription, for example with the Reader role on it.
3. Save. Rackwalk keeps no credentials for the Cloud_Connection. It reads under the Cloud_Sign_In of a connected User of that tenant who can read the whole subscription,
   and shows the same No_Reader state as AWS Quick_Connect (section 2.2) while nobody such is connected.

### 3.3 Always_On

Always_On reads at all times with the Rackwalk_Entra_App's own credential in the subscription's tenant.

1. An administrator of the tenant consents to the app through the link that the panel shows.
2. Give the app the Reader role on the subscription:
   `az role assignment create --assignee <client ID of the Rackwalk_Entra_App> --role Reader --scope /subscriptions/<subscription ID>`,
   or the same assignment in the Azure portal.
3. In the Cloud_Connections panel, choose Azure, then **Always_On**, enter the tenant and the subscription, and sign in at Microsoft.
   Rackwalk saves the Cloud_Connection only where your sign-in in that tenant can read that subscription. This ownership check runs again when you change the tenant or the subscription.

### 3.4 Stored keys and sovereign clouds

Where the deployment allows stored keys (section 2.4):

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
     "cloudSignIn": { "options": { "tenantId": "<tenant>" } }
   }
   ```

A deployment in a sovereign Azure cloud names no Rackwalk_Entra_App. Each of its Azure Cloud_Connections sets its `endpoint` and its own app registration for the User sign-in,
with the redirect URI and permission of section 3.1: `"cloudSignIn": { "options": { "tenantId": "<tenant>", "clientId": "<sign-in app id>" } }`.

Saved Cloud_Connections that hold a credential, such as a `roleArn` or a stored key, need `RACKWALK_CREDENTIAL_KEY`, a base64 key of 32 random bytes:
`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`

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

A Quick_Connect Cloud_Connection reads its Activity_Values under the connected User who reads it, and none while nobody is. On Azure this works only where Microsoft Entra ID issues the Rackwalk_Entra_App a delegated token for Azure Monitor metrics (`https://metrics.monitor.azure.com`). Where Entra ID refuses it, the Cloud_Connection reads no Activity_Values, and Administrators see the reason in the activity-read error record.

These are US list prices found on 2026-11-30. Sources and details: `.kiro/specs/hall-polish/decisions.md`, item 37.

**Azure role.** The Reader role in section 3 is enough for `metrics:getBatch`. Microsoft's docs ask for Monitoring Reader on the subscription ([Migrate to the getBatch API](https://learn.microsoft.com/en-us/azure/azure-monitor/essentials/migrate-to-batch-api)). The built-in role definitions show why Reader is enough:

- Reader grants `*/read` and no data actions ([Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/general#reader)).
- Monitoring Reader grants `*/read` plus two actions that have nothing to do with metrics, `Microsoft.OperationalInsights/workspaces/search/action` and `Microsoft.Support/*`, and also no data actions ([Monitoring Reader](https://learn.microsoft.com/en-us/azure/role-based-access-control/built-in-roles/monitor#monitoring-reader)).
- `Microsoft.Insights/Metrics/Read` is a control-plane action, which `*/read` covers. The only metrics data action is `Microsoft.Insights/Metrics/Write` ([Microsoft.Insights permissions](https://learn.microsoft.com/en-us/azure/role-based-access-control/permissions/monitor#microsoftinsights)).

Assign the role on the subscription itself, not only on resource groups, because the batch API is a subscription-level API.

## 4. Set environment variables (Windows example)

```powershell
$env:RACKWALK_OIDC_CLIENT_SECRET = "<cognito app client secret>"
$env:RACKWALK_CREDENTIAL_KEY     = "<base64 32-byte key>"   # optional

# The Rackwalk_Entra_App (section 3.1): one of the two
$env:RACKWALK_ENTRA_CERT_PEM      = Get-Content -Raw "<path to PEM with certificate and private key>"
$env:RACKWALK_ENTRA_CLIENT_SECRET = "<client secret of the Rackwalk_Entra_App>"

# Stored keys (sections 2.4 and 3.4), where the deployment uses them.
# Not AWS_ACCESS_KEY_ID: the AWS SDK would take that as the backend's own identity (section 2.3).
$env:RACKWALK_AWS_KEY_ID = "<access key id>"
$env:RACKWALK_AWS_SECRET = "<secret access key>"

$env:AZ_TENANT_ID       = "<tenant id>"
$env:AZ_CLIENT_ID       = "<service principal app id>"
$env:AZ_CLIENT_SECRET   = "<service principal password>"
$env:AZ_SUBSCRIPTION_ID = "<subscription id>"
```

## 5. Run

Set the environment variables named above (`RACKWALK_OIDC_CLIENT_SECRET`, the Rackwalk_Entra_App's credential where you name the app, the AWS and Azure ones, and optionally `RACKWALK_CREDENTIAL_KEY`). Then:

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
allows the action (section 2.1): AWS refuses the dry-run of an action that the role lacks.
