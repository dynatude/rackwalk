# Rackwalk Quick_Connect on AWS: setup step by step

With a Quick_Connect Cloud_Connection, Rackwalk reads an AWS account with the AWS sign-in of a person who is connected, and keeps no credentials at all. Every signed-in User sees the halls, but they are live only while at least one such person is connected, unlike Always_On.

[always-on.md](always-on.md) gives the Always_On steps, [azure-keyless.md](azure-keyless.md) covers Azure, and [README.md](../README.md) covers Cognito, stored keys, and running the backend.

## Which kind to choose

A Cloud_Connection reads an AWS account in one of three ways:

| Kind | Reads with | Halls are live | Needs |
|---|---|---|---|
| Quick_Connect | The AWS sign-in of a connected User | While such a User is connected | IAM Identity Center |
| Always_On | The role `RackwalkReader` in the account, assumed by the backend's own AWS role | Always | `connectionKinds.aws` in the configuration file, and a backend that runs as an IAM role with `sts:AssumeRole` on `RackwalkReader` |
| Stored key | An access key or role that Rackwalk keeps | Always | The key |

Quick_Connect and Always_On keep no key. The read actions are the same for all three (README.md section 2); what differs is which identity holds them.
The name `RackwalkReader` belongs to Always_On only. Quick_Connect has no such role: the read actions go into a permission set of the people who read.

Use Quick_Connect for the shortest setup without a key. Use Always_On where the halls must be live whoever is signed in; it takes more setup.

## How it works

Each person has two separate accounts, which Rackwalk does not link:

| | Sign-in to Rackwalk | Sign-in to AWS |
|---|---|---|
| Where | Cognito | IAM Identity Center |
| Account | A Cognito user | An IAM Identity Center user in your AWS organization |
| Decides | Whether the person gets in, and their Role: Administrator or Member | What the person can read and do in the AWS account |
| When | On opening Rackwalk | On pressing **Connect** in Rackwalk |

The Role comes from the Cognito group (`rackwalk-admins` or `rackwalk-users`). It gives no access to AWS.
An Administrator differs from a Member in one way that matters here: only an Administrator can create or change a Cloud_Connection.

Three things make a Quick_Connect Cloud_Connection read:

1. In IAM Identity Center, a **permission set** holds the read actions and is assigned to people for the AWS account. AWS offers it to each of them as a role.
2. An Administrator creates the Cloud_Connection, signs in at AWS, and picks an account and a role. Rackwalk saves their names: the **saved role**. It saves no key and no token.
3. Whenever a User is connected at AWS with exactly that role in that account, Rackwalk reads the account with that person's temporary credentials. That User is the **reader**.

Nothing is set up in the backend's configuration file, and the backend needs no AWS identity of its own.
No `sts:AssumeRole` is involved: the temporary credentials come from IAM Identity Center.

## Before you start

- Rackwalk runs with Cognito sign-in, and you are an Administrator (README.md sections 1 and 5).
- The configuration file has `storage.sqlitePath`, as the example configuration does. Saved Cloud_Connections live in that file.
- IAM Identity Center is an **organization instance** with AWS account access. An account instance has no permission sets and cannot be used.
- You can manage permission sets and assignments in IAM Identity Center, in the organization's management account or as a delegated administrator.
- You have a user of your own in IAM Identity Center.

All steps are in the AWS console and in Rackwalk. No command line is needed.

## Step 1. Note the IAM Identity Center settings

In the AWS console, open IAM Identity Center in its home Region and open **Settings**. Note two values:

| Value | Example |
|---|---|
| The Region of IAM Identity Center | `us-east-1` |
| The AWS access portal URL, also called the start URL | `https://d-xxxxxxxxxx.awsapps.com/start` |

## Step 2. Create the permission set

1. In IAM Identity Center, open **Multi-account permissions → Permission sets** and choose **Create permission set**.
2. Choose **Custom permission set**.
3. Add this as the **inline policy**:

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
           "cloudwatch:GetMetricData",
           "ec2:StartInstances",
           "ec2:StopInstances",
           "ec2:RebootInstances"
         ]
       }
     ]
   }
   ```

   The first eleven actions are the reads. The last three allow power on, power off, and reboot.
   For a role that only reads, leave the last three out (see [Reader or operator](#reader-or-operator)).

4. Name the permission set `RackwalkOperator` and create it. The session duration can stay at its default.

## Step 3. Assign the permission set

1. Open **Multi-account permissions → AWS accounts** and tick the account that Rackwalk is to show.
2. Choose **Assign users or groups** and pick the people who are to read or operate. Include yourself.
3. Pick the permission set `RackwalkOperator` and submit.
4. Wait until the assignment is shown as provisioned.

Each of these people now holds the role `RackwalkOperator` in that account.

## Step 4. Create the Cloud_Connection

1. Sign in to Rackwalk as an Administrator, press **Administration**, and open the Cloud_Connections panel.
2. Choose **New Cloud_Connection**, then AWS, then **Quick_Connect**.
3. Fill in the fields:

   | Field | Value |
   |---|---|
   | Name | A name for the Cloud_Connection |
   | IAM Identity Center Region | The Region of step 1 |
   | IAM Identity Center start URL | The URL of step 1 |

4. Press **Sign in**. A window opens AWS with a code filled in, and Rackwalk shows a code too.
5. Compare the two codes. Go on only where they are the same; this guards against approving a request that someone else started.
6. Sign in at AWS with your IAM Identity Center user and approve the request.
7. Back in Rackwalk, under "Choose the account and role to connect:", pick the account, then the role `RackwalkOperator`.
8. Read the statement that the form now shows. It names what every signed-in User will see:
   "Every signed-in User sees everything that the role RackwalkOperator can read in AWS account … , and only while a User who holds that role is connected."
9. Press **Save**.

Reading starts at once under your own AWS sign-in, and each AWS Region with VMs appears as a Data_Hall.
You need no second sign-in: the one of this step also connects you.

## Step 5. Let the other Users connect

A User who only wants to see the halls does nothing. A User who is to keep the halls live, or to run Operations, connects once per Rackwalk session:

1. Open the account panel and press **Connect with AWS IAM Identity Center**.
2. Compare the codes as in step 4, sign in at AWS, and approve.
3. Where Rackwalk lists several roles, pick the one labelled "(reads this account for everyone)".
   A User who holds only one role in the account gets no list.
4. The account panel then shows `Connected as RackwalkOperator in AWS account <id>.`

## Check that it works

- The halls appear right after the save of step 4.
- Your account panel shows `Connected as RackwalkOperator in AWS account <id>.`
- A Member who has not signed in at AWS sees the halls, live, while you are connected.
- The Audit_Log has an entry `cloud-connection-reader-started` with your name and the role.
- After you sign out, the halls stay in their last state, marked stale, with "Nobody who can read this account is connected." and a **Connect** button.

## Reader or operator

A User holds one role for a Cloud_Connection at a time, and their Operations run with that same role. So the saved role decides both:

| Saved role | Reading | Operations |
|---|---|---|
| Read actions plus operation actions (the permission set of step 2) | Any connected operator keeps the halls live. The reads run with credentials that could also start and stop instances. | Work for the same Users. |
| Read actions only | The reads carry no write rights. | Users connected with it cannot run Operations. A User who connects with an operator role instead is not a reader. |

Choose the first where the people who watch the halls also operate them. Choose the second where most Users only view,
and give operators a second permission set with the operation actions.

## Things to know

- **The saved role.** A connected User is a reader only where their AWS sign-in ended with exactly the saved role in the saved account.
  Another role does not count, even where it allows more. The Role in Rackwalk does not matter: a Member can be a reader.
  A User who holds only one role in the account is connected with that role, whether it is the saved one or not.
- **One reader at a time.** Rackwalk reads under one reader and moves to another when that one leaves. What Users see does not change with the reader,
  because every reader holds the same role.
- **When the halls stop being live.** A reader leaves when they sign out of Rackwalk or press **Disconnect**, when their Rackwalk session ends
  (`access.sessionIdleTimeoutMinutes` without activity, or `access.sessionMaxLifetimeHours` after sign-in), when their AWS sign-in expires
  (the session length set in IAM Identity Center, 8 hours by default), or when the backend stops. With no reader left, the halls are stale until a User with the saved role connects.
- **After a restart.** The backend keeps nothing of any sign-in. The halls of the Cloud_Connection do not appear until a User with the saved role connects.
- **Operations.** An Operation always runs under the AWS sign-in of the User who pressed the button, and AWS records it under that person. No User acts through another's sign-in.
- **Another role or account.** The saved role and account come from the sign-in of step 4. To use others, create a new Cloud_Connection and delete the old one.
- **More accounts.** Assign the permission set for each account (step 3) and repeat step 4 for each. A User connects to each Cloud_Connection separately.
- **Activity reads.** The Cloud_Connection reads its Activity_Values (README.md section 3a) under the reader, and none while there is no reader.
- **The network extension.** For its Disconnect and Connect Operations, add the actions that README.md section 2.2 lists to the permission set.
- **Halls that must always be live.** Use Always_On ([always-on.md](always-on.md)).

## If something fails

| What you see | Cause and remedy |
|---|---|
| The sign-in fails right after **Sign in** | The Region or the start URL of step 1 is wrong. The message is the one that AWS gives. |
| The two codes differ | The request at AWS is not the one you started. Do not approve it; close the window and press **Sign in** again. |
| "You hold no AWS account in IAM Identity Center." | No permission set is assigned to your IAM Identity Center user for any account (step 3), or the instance is an account instance. |
| "You hold no role for AWS account … in IAM Identity Center." | No permission set is assigned to you for the account of this Cloud_Connection (step 3). |
| Halls are stale with "Nobody who can read this account is connected." | No User with the saved role is connected. Press **Connect** and pick the saved role. |
| You are connected, but the halls stay stale | You are connected with another role. Press **Disconnect** in the account panel, connect again, and pick the role labelled "(reads this account for everyone)". |
| No halls after a backend restart | No reader has connected yet (step 5). |
| You are the reader, but the reads fail | The saved role lacks read actions. Add them to the permission set (step 2) and wait until IAM Identity Center has provisioned the change to the account. |
| An Operation does nothing | Your role lacks the action. AWS refuses the dry run of an action that the role does not allow. |
| The halls go stale after some hours although you are still in Rackwalk | Your AWS sign-in expired with the IAM Identity Center session. Connect again, or raise the session length in IAM Identity Center. |
