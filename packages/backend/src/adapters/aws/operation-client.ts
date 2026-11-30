// The AWS operation client (vm-operations design.md, "adapters/production-adapter.ts"; vm-operations
// Req 6.1; administration Req 2.8; network-topology design.md, design choice 10). `awsOperationClient`
// builds the client of one Operation or permission check from the temporary role credentials of the
// requesting User's AWS Cloud_Identity, never from the Cloud_Connection's credentials. The client is
// both the `AwsOperationClient` of the VM Operations and the `AwsInterfaceOperationClient` of the
// interface Operations, whose steps send their requests through the same `send`. Each request gets
// its own EC2 client of the request's Region, destroyed when the request ends, so that no client
// outlives the Operation. Credentials of any other kind throw an `OperationCredentialsError` before
// any request is sent.
import { EC2Client } from "@aws-sdk/client-ec2";
import type { AwsInterfaceOperationClient, OpaqueCredentials } from "@rackwalk/contract";
import { CloudCredentials } from "../../auth/cloud-identity/credentials.js";
import { OperationCredentialsError } from "../vm-operation-support.js";
import type { AwsCredentials } from "./client.js";
import type { AwsEc2OperationCommand, AwsOperationClient } from "./compute-provider.js";
import { awsInterfaceOperationClient } from "./interface-operations.js";
import { awsRoleCredentialsOf } from "./sign-in-flow.js";

/** The part of an EC2 client that an Operation uses; a test passes a fake. */
export interface AwsEc2OperationSender {
  send(command: AwsEc2OperationCommand): ReturnType<AwsOperationClient["send"]>;
  destroy?(): void;
}

/** Builds the EC2 client of one Region, signing with the given credentials. */
export type AwsEc2OperationSdk = (
  region: string,
  credentials: AwsCredentials,
) => AwsEc2OperationSender;

/** The EC2 clients of the AWS SDK v3. */
export const AWS_EC2_OPERATION_SDK: AwsEc2OperationSdk = (region, credentials) =>
  new EC2Client({ region, credentials });

/** The operation client of the User's AWS Cloud_Identity: VM and interface Operations. */
export type AwsUserOperationClient = AwsOperationClient & AwsInterfaceOperationClient;

/** The operation client of the AWS Cloud_Identity that `credentials` hold. */
export function awsOperationClient(
  credentials: OpaqueCredentials,
  ec2: AwsEc2OperationSdk = AWS_EC2_OPERATION_SDK,
): AwsUserOperationClient {
  const role =
    credentials instanceof CloudCredentials ? awsRoleCredentialsOf(credentials) : undefined;
  if (role === undefined) {
    throw new OperationCredentialsError("AWS");
  }
  const signing: AwsCredentials = {
    accessKeyId: role.accessKeyId,
    secretAccessKey: role.secretAccessKey,
    sessionToken: role.sessionToken,
    expiration: new Date(role.expiration),
  };
  const sender: AwsOperationClient = {
    async send(region: string, command: AwsEc2OperationCommand) {
      const client = ec2(region, signing);
      try {
        return await client.send(command);
      } finally {
        client.destroy?.();
      }
    },
  };
  return Object.freeze({ send: sender.send, ...awsInterfaceOperationClient(sender) });
}
