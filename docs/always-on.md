# Rackwalk Always_On on AWS: setup step by step

With an Always_On Cloud_Connection, Rackwalk reads an AWS account at all times and keeps no access key. Every signed-in User sees the halls, irrespective of others being signed in unlike Quick_Connect, and also after a backend restart.

[quick-connect.md](quick-connect.md#which-kind-to-choose) compares Always_On with Quick_Connect and a stored key, [azure-keyless.md](azure-keyless.md) covers Azure, and [README.md](../README.md) covers Cognito, stored keys, and running the backend.

## How it works

Two AWS accounts take part. They can be the same account.

| | The Rackwalk account | The connected account |
|---|---|---|
| What it is | The account in which the backend has its own AWS identity | The account whose VMs Rackwalk shows |
| What you create there | The **backend's role**, for example `rackwalk-backend`, and an S3 bucket with a template | The role **`RackwalkReader`**, through a CloudFormation stack |
| Who does it | Whoever runs the Rackwalk deployment | The owner of that account |

At each read, the backend, running as the backend's role, calls `sts:AssumeRole` on `RackwalkReader` and sends the deployment's ExternalId.
AWS allows the call only where both sides agree:

- the backend's role has a policy that allows `sts:AssumeRole` on the reader role (step 1);
- `RackwalkReader` has a trust policy that names the backend's role and the ExternalId (step 6).

`RackwalkReader` holds only read actions. The template and the specification call the backend's role the Rackwalk_AWS_Role.

## Before you start

- Rackwalk runs with Cognito sign-in, and you are an Administrator (README.md sections 1 and 5).
- The configuration file has `storage.sqlitePath`, as the example configuration does. Saved Cloud_Connections and the ExternalId live in that file.
- You can create an IAM role and an S3 bucket in the Rackwalk account.
- The owner of the connected account can create a CloudFormation stack that creates an IAM role.
- You know the IAM Identity Center Region and start URL (README.md section 2.2). The form asks for them, for the Users' own AWS sign-in.
- The AWS CLI is installed, for the commands below. Every step can also be done in the AWS console.

The placeholders used below:

| Placeholder | Meaning |
|---|---|
| `<rackwalk account id>` | The 12-digit ID of the Rackwalk account |
| `<connected account id>` | The 12-digit ID of the connected account |
| `<bucket>`, `<region>` | The S3 bucket of the template and its Region |

## Step 1. Create the backend's role

Do this in the Rackwalk account.

1. Write the trust policy of the role to `backend-trust.json`. It says who may run as the role, so it depends on where the backend runs:

   | The backend runs | `Principal` of the trust policy |
   |---|---|
   | On your own machine | `{ "AWS": "arn:aws:iam::<rackwalk account id>:user/<your IAM user>" }` |
   | As an ECS task | `{ "Service": "ecs-tasks.amazonaws.com" }` |
   | On an EC2 instance | `{ "Service": "ec2.amazonaws.com" }` |

   For your own machine:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": { "AWS": "arn:aws:iam::<rackwalk account id>:user/<your IAM user>" },
         "Action": "sts:AssumeRole"
       }
     ]
   }
   ```

2. Write the permission of the role to `backend-assume.json`:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": "sts:AssumeRole",
         "Resource": "arn:aws:iam::*:role/*RackwalkReader*"
       }
     ]
   }
   ```

   The pattern has wildcards because the stack of step 6 names the role `<stack name>-RackwalkReader-<random letters>`,
   for example `Rackwalk-RackwalkReader-1A2B3C4D5E6F`. To limit the backend to certain accounts, put their IDs in place of the first `*`.

3. Create the role and attach the permission:

   ```
   aws iam create-role --role-name rackwalk-backend --assume-role-policy-document file://backend-trust.json
   aws iam put-role-policy --role-name rackwalk-backend --policy-name AssumeRackwalkReader --policy-document file://backend-assume.json
   ```

4. Note the ARN of the role: `arn:aws:iam::<rackwalk account id>:role/rackwalk-backend`.

## Step 2. Run the backend as that role

The backend takes its own AWS identity from the default credential chain of the AWS SDK. It must resolve to the role of step 1.

**As an ECS task or on an EC2 instance:** set the role as the task role, or put it in the instance profile. Nothing else is needed.

**On your own machine:**

1. Add a profile that assumes the role to `~/.aws/config`. `source_profile` names the profile that holds the access key of your IAM user:

   ```ini
   [profile rackwalk-backend]
   role_arn = arn:aws:iam::<rackwalk account id>:role/rackwalk-backend
   source_profile = default
   region = us-east-1
   ```

2. Check the profile. The answer must show `assumed-role/rackwalk-backend`, not your IAM user:

   ```
   aws sts get-caller-identity --profile rackwalk-backend
   ```

3. In the shell that starts the backend, select the profile:

   ```powershell
   $env:AWS_PROFILE = "rackwalk-backend"
   ```

   Do not set `AWS_ACCESS_KEY_ID` or `AWS_SECRET_ACCESS_KEY` in that shell. The SDK would take them as the backend's identity in place of the profile.

## Step 3. Publish the template

The role `RackwalkReader` is created from the template `packages/backend/templates/aws/rackwalk-reader.template.json`.
CloudFormation reads it from S3. The template holds no secret.

1. Create a bucket, or use one you have, and upload the file:

   ```
   aws s3 mb s3://<bucket> --region <region>
   aws s3 cp packages/backend/templates/aws/rackwalk-reader.template.json s3://<bucket>/rackwalk-reader.template.json
   ```

2. Where the connected account is another account, let it read the file. CloudFormation fetches the template as the person who creates the stack.
   Save this as `template-read.json` and run `aws s3api put-bucket-policy --bucket <bucket> --policy file://template-read.json`:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": { "AWS": "arn:aws:iam::<connected account id>:root" },
         "Action": "s3:GetObject",
         "Resource": "arn:aws:s3:::<bucket>/rackwalk-reader.template.json"
       }
     ]
   }
   ```

   Add one principal for each account that will connect.

3. Note the URL of the file. It must name the Region:

   ```
   https://<bucket>.s3.<region>.amazonaws.com/rackwalk-reader.template.json
   ```

The stack of step 6 is created in this Region. That does not limit what Rackwalk reads, because an IAM role is valid in every Region.

## Step 4. Configure and restart the backend

1. Add this section to the configuration file, with the ARN of step 1 and the URL of step 3:

   ```jsonc
   "connectionKinds": {
     "aws": {
       "rackwalkRoleArn": "arn:aws:iam::<rackwalk account id>:role/rackwalk-backend",
       "readerTemplateUrl": "https://<bucket>.s3.<region>.amazonaws.com/rackwalk-reader.template.json"
     }
   }
   ```

2. Set the credential key. Rackwalk saves the ARN of `RackwalkReader` encrypted under it, and rejects the save of step 7 without it.
   Generate the key once and keep it:

   ```
   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
   ```

   ```powershell
   $env:RACKWALK_CREDENTIAL_KEY = "<the key>"
   ```

   This is the variable that `storage.credentialKey` names in the example configuration.

3. Restart the backend (README.md section 5). It refuses to start where `rackwalkRoleArn` is no IAM role ARN,
   or `readerTemplateUrl` is no S3 URL that names its Region, and names the setting at fault.

## Step 5. Open the Always_On form

1. Sign in to Rackwalk as an Administrator, press **Administration**, and open the Cloud_Connections panel.
2. Choose AWS, then **Always_On**.
3. The form now shows four things. Leave it open:

   - the **ExternalId** of the deployment;
   - the link **Create the RackwalkReader role with CloudFormation**;
   - the trust policy of the `RackwalkReader` role;
   - the read policy of the `RackwalkReader` role.

## Step 6. Create the role in the connected account

The owner of the connected account does this. Where that is someone else, send them the link of step 5 and the ExternalId.

1. Sign in to the AWS console of the connected account, with rights to create a CloudFormation stack and an IAM role.
2. Open the link in the same browser. CloudFormation opens with the stack name `Rackwalk` and two parameters filled in.
3. Check the parameters against the form:

   | Parameter | Must equal |
   |---|---|
   | `ExternalId` | The ExternalId that the form shows |
   | `RackwalkPrincipal` | The ARN of the backend's role (step 1) |

4. Tick the acknowledgement that the stack creates IAM resources, and create the stack.
5. Wait for the status `CREATE_COMPLETE`. Open the **Outputs** tab and copy the value of `RoleArn`. It looks like:

   ```
   arn:aws:iam::<connected account id>:role/Rackwalk-RackwalkReader-1A2B3C4D5E6F
   ```

To create the role by hand in place of the stack, create an IAM role with the trust policy and the read policy that the form shows, and use its ARN.

## Step 7. Finish the form and save

1. Back in the form of step 5, fill in the fields:

   | Field | Value |
   |---|---|
   | Name | A name for the Cloud_Connection |
   | Role ARN of the RackwalkReader role | The `RoleArn` of step 6 |
   | IAM Identity Center Region | The home Region of IAM Identity Center |
   | IAM Identity Center start URL | The AWS access portal URL, `https://d-xxxxxxxxxx.awsapps.com/start` |
   | AWS account ID | `<connected account id>`, 12 digits |

   The three IAM Identity Center fields are for the Users' own AWS sign-in, which Operations need. Reading does not use them.

2. Press **Test**. It assumes `RackwalkReader` as step 2 set it up and reports the result.
3. Save. Reading starts, and each AWS Region with VMs appears as a Data_Hall.

## Check that it works

- A Member who has not signed in at AWS sees the halls, live.
- After a backend restart the halls come back by themselves.
- In the connected account, CloudTrail shows `AssumeRole` events of the backend's role with the session name `rackwalk-<identifier of the Cloud_Connection>`.

## Things to know

- **What Users see.** Every signed-in User sees everything that `RackwalkReader` can read, at all times. To show less, narrow the role.
- **Operations.** Power on, power off, and reboot still run under each User's own AWS sign-in through IAM Identity Center (README.md sections 2.2 and 6). `RackwalkReader` cannot change anything.
- **The ExternalId.** There is one for the whole deployment. It is generated once, kept in the SQLite file, and is not a secret.
  Deleting the SQLite file makes a new ExternalId, and every `RackwalkReader` then refuses the backend until its stack is updated with the new value.
- **The backend's role.** The trust policy of `RackwalkReader` is tied to the role as it existed when the stack was created.
  After deleting and creating the backend's role again, even with the same ARN, delete each stack and repeat steps 6 and 7.
  An update of the stack with unchanged parameters does nothing.
- **More accounts.** Repeat steps 5 to 7 for each account, and add each to the bucket policy of step 3. One stack per account is enough.
- **Removing a connection.** Delete the Cloud_Connection in Rackwalk, then delete the stack `Rackwalk` in the connected account.

## If something fails

| What you see | Cause and remedy |
|---|---|
| The panel does not offer Always_On | The configuration file has no `connectionKinds.aws`, or the backend was not restarted (step 4). |
| The backend does not start | `rackwalkRoleArn` or `readerTemplateUrl` has the wrong form. The message names the setting. |
| CloudFormation cannot read the template | The connected account may not read the S3 object (step 3, item 2). |
| The save is rejected: "No credential key (storage.credentialKey) can be read…" | `RACKWALK_CREDENTIAL_KEY` is not set, or is not 32 bytes in base64 (step 4, item 2). |
| The Test fails with an access-denied answer from AWS | See the list below. |

An access-denied answer to the Test has one of these causes:

1. **The backend does not run as the backend's role.** Run `aws sts get-caller-identity` in the shell that starts the backend.
   It must show `assumed-role/rackwalk-backend`. Check `AWS_PROFILE`, and that no `AWS_ACCESS_KEY_ID` is set (step 2).
2. **The backend's role may not assume the reader role.** Its policy must cover the name of the role that the stack created (step 1, item 2).
3. **The stack holds other values.** Its `ExternalId` or `RackwalkPrincipal` differs from what the form shows (step 6, item 3). Update the stack.
4. **The backend's role was created again after the stack.** Delete the stack and repeat steps 6 and 7.
5. **The wrong ARN was pasted.** The field takes the `RoleArn` output of the stack, not the ARN of the backend's role.
