# Rackwalk on Azure without stored keys

This page sets up the two ways in which Rackwalk reads an Azure subscription without keeping a client secret for it: **Quick_Connect** and **Always_On**.
Both run through one Entra app of the deployment, the Rackwalk_Entra_App, and the Cloud_Connections panel offers them only where the configuration file names that app.

[README.md](../README.md) covers the stored-key setup, Cognito, and running the backend. For AWS, see [quick-connect.md](quick-connect.md) and [always-on.md](always-on.md).

| Kind | Reads with | Halls are live |
|---|---|---|
| Quick_Connect | The Microsoft sign-in of a connected User who can read the whole subscription | While such a User is connected |
| Always_On | The Rackwalk_Entra_App's own credential, with the Reader role on the subscription | Always |

## 1. The Rackwalk Entra app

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

3. Set the environment variable that the Secret_Reference names, one of the two (Windows example), and restart the backend:

   ```powershell
   $env:RACKWALK_ENTRA_CERT_PEM      = Get-Content -Raw "<path to PEM with certificate and private key>"
   $env:RACKWALK_ENTRA_CLIENT_SECRET = "<client secret of the Rackwalk_Entra_App>"
   ```

Every Azure Cloud_Sign_In of the deployment then runs through this app, so Azure Cloud_Connections need no `cloudSignIn.options.clientId`.
A tenant that requires admin consent refuses the sign-in until an administrator of that tenant consents; the panel shows the consent link
`https://login.microsoftonline.com/<tenant>/adminconsent?client_id=<app>`.

A deployment in a sovereign Azure cloud names no Rackwalk_Entra_App, so it has neither kind. It uses stored keys (README.md section 3).

## 2. Quick_Connect

1. In the Cloud_Connections panel, choose Azure, then **Quick_Connect**, and sign in at Microsoft in the window that opens.
2. Pick the subscription. Your sign-in must be able to read the whole subscription, for example with the Reader role on it.
3. Save. Rackwalk keeps no credentials for the Cloud_Connection. It reads under the Cloud_Sign_In of a connected User of that tenant who can read the whole subscription.

While no such User is connected, the Cloud_Connection reads nothing. Its halls keep their last state, marked stale, with the reason
"Nobody who can read this account is connected." and a **Connect** button, as for AWS ([quick-connect.md](quick-connect.md)).

## 3. Always_On

Always_On reads at all times with the Rackwalk_Entra_App's own credential in the subscription's tenant.

1. An administrator of the tenant consents to the app through the link that the panel shows.
2. Give the app the Reader role on the subscription:
   `az role assignment create --assignee <client ID of the Rackwalk_Entra_App> --role Reader --scope /subscriptions/<subscription ID>`,
   or the same assignment in the Azure portal.
3. In the Cloud_Connections panel, choose Azure, then **Always_On**, enter the tenant and the subscription, and sign in at Microsoft.
   Rackwalk saves the Cloud_Connection only where your sign-in in that tenant can read that subscription. This ownership check runs again when you change the tenant or the subscription.

## Activity reads

A Quick_Connect Cloud_Connection reads its Activity_Values (README.md section 3a) under the connected User who reads it, and none while nobody is.
On Azure this works only where Microsoft Entra ID issues the Rackwalk_Entra_App a delegated token for Azure Monitor metrics (`https://metrics.monitor.azure.com`).
Where Entra ID refuses it, the Cloud_Connection reads no Activity_Values, and Administrators see the reason in the activity-read error record.
