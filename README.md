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
                "ec2:DescribeNetworkInterfaces", "ec2:DescribeSubnets", "ec2:DescribeVpcs", "ec2:DescribeSecurityGroups"] }] }
   ```

   If you use a role, the backend's own AWS identity also needs `sts:AssumeRole` on it.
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
