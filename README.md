# Rackwalk demo: Cognito sign-in, AWS and Azure

## Prerequisites

- Node.js 26, then from the repository root: `npm ci`, then `npm run build`.
- A localhost TLS certificate in `packages/backend/var/tls/localhost.crt` and `localhost.key`.
  See the header of `packages/backend/config/example.simulated.json` for mkcert and OpenSSL commands.
- Copy `example.simulated.json` to `packages/backend/config/demo.json` and edit the copy as below.

## 1. Amazon Cognito as the Identity_Provider

1. Create a Cognito user pool, and give it a domain so the managed sign-in pages work.
2. Create two groups, `rackwalk-admins` and `rackwalk-users`. Add your users to them.
3. Create an app client with a client secret:
   - Grant type: authorization code. Scopes: `openid`, `profile`, `email`.
   - Callback URL: `https://localhost:8081/auth/callback`
   - Sign-out URL: `https://localhost:8081/auth/signed-out`
4. In `demo.json`, set the `access` section:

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

## 2. AWS connection (read access)

1. Create an IAM user, or a role for Rackwalk to assume, with this policy:

   ```json
   { "Version": "2012-10-17", "Statement": [{ "Effect": "Allow", "Resource": "*",
     "Action": ["ec2:DescribeRegions", "ec2:DescribeInstances",
                "ec2:DescribeInstanceStatus", "ec2:DescribeInstanceTypes",
                "resource-explorer-2:ListIndexes","resource-explorer-2:Search",
                "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets", "ec2:DescribeVpcs", "ec2:DescribeSecurityGroups",
                "cloudwatch:GetMetricData"] }] }
   ```

   `cloudwatch:GetMetricData` is needed only for the activity reads (section 3a). If you use a role, the backend's own AWS identity also needs `sts:AssumeRole` on it.
2. Optional, for User sign-in to AWS: in IAM Identity Center, assign users a permission set on the account.
   Note the instance's issuer URL and the account ID.
3. Add the connection to `cloudConnections`:

   ```jsonc
   {
     "id": "aws-demo", "name": "AWS demo", "adapterType": "aws",
     "credentials": {
       "accessKeyId":     { "secretRef": { "env": "AWS_DEMO_KEY_ID" } },
       "secretAccessKey": { "secretRef": { "env": "AWS_DEMO_SECRET" } }
       // or: "roleArn": { "secretRef": { "env": "AWS_DEMO_ROLE_ARN" } }
     },
     "cloudSignIn": { "options": {
       "region": "<identity center region>",
       "issuerUrl": "<identity center issuer URL>",
       "accountId": "<12-digit account id>"
     } }
   }
   ```

## 3. Azure connection (read access)

1. Create a service principal with Reader access:
   `az ad sp create-for-rbac --name rackwalk-reader --role Reader --scopes /subscriptions/<subscriptionId>`
2. Optional, for User sign-in to Azure: register an Entra app.
   - Web redirect URI: `https://localhost:8081/auth/cloud/callback`
   - Delegated permission: Azure Service Management, `user_impersonation`.
3. Add the connection:

   ```jsonc
   {
     "id": "azure-demo", "name": "Azure demo", "adapterType": "azure",
     "credentials": {
       "tenantId":       { "secretRef": { "env": "AZ_TENANT_ID" } },
       "clientId":       { "secretRef": { "env": "AZ_CLIENT_ID" } },
       "clientSecret":   { "secretRef": { "env": "AZ_CLIENT_SECRET" } },
       "subscriptionId": { "secretRef": { "env": "AZ_SUBSCRIPTION_ID" } }
     },
     "cloudSignIn": { "options": { "tenantId": "<tenant>", "clientId": "<sign-in app id>" } }
   }
   ```

You can also add AWS and Azure connections at runtime, in the Administrator's Cloud_Connections panel.
That needs `RACKWALK_CREDENTIAL_KEY`, a base64 key of 32 random bytes:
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

$env:AWS_DEMO_KEY_ID = "<access key id>"
$env:AWS_DEMO_SECRET = "<secret access key>"

$env:AZ_TENANT_ID       = "<tenant id>"
$env:AZ_CLIENT_ID       = "<service principal app id>"
$env:AZ_CLIENT_SECRET   = "<service principal password>"
$env:AZ_SUBSCRIPTION_ID = "<subscription id>"
```

## 5. Run

Set the environment variables named above (`RACKWALK_OIDC_CLIENT_SECRET`, the AWS and Azure ones, and optionally `RACKWALK_CREDENTIAL_KEY`). Then:

```
cd packages/backend
node dist/main.js --config config/demo.json
```
Open `https://localhost:8081/` and sign in with a Cognito user. Each AWS Region or Azure location
with VMs appears as a Data_Hall. There are only VM_Racks, because neither provider exposes Hosts.
Credentials go in environment variables, never in the file: the backend refuses plain-text credentials at startup.
