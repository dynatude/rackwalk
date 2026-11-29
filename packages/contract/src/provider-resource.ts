// SDK-free records of the resources that a Production_Adapter lists for a cloud account, and
// the read-client interfaces that list them (generic-resources design.md, design choice 3).
// Extension packages type their provider readers against these, so they need not import the
// backend or any provider SDK. No I/O.
import type { ProviderId } from "./keys.js";

/**
 * One resource of the provider's list of the resources of the account, as the table of
 * generic-resources Requirement 4 gives it (criterion 3).
 */
export interface ProviderResource {
  /** The Amazon Resource Name (AWS) or the resource ID (Azure). */
  id: ProviderId;
  /** The provider's resource type, such as `ec2:volume` (AWS) or `Microsoft.Compute/disks` (Azure). */
  providerType: string;
  /** The Region (AWS) or location (Azure). Absent or empty means the Region `global` (Requirement 4, criterion 4). */
  region?: string;
  /** The zones that Azure Resource Graph gives for the resource. AWS reads no zones and leaves this absent. */
  zones?: string[];
  /** The resource name (Azure). Absent for AWS, where the reader derives the name from the Name tag or the ARN. */
  name?: string;
  /** The tags of the resource. */
  tags: Record<string, string>;
}

/** The Regions whose resource list may be incomplete (generic-resources Requirement 4, criterion 6). */
export interface IncompleteResourceRegion {
  region: string;
  /** Why the list may be incomplete, such as the Region having no Resource Explorer index of its own. */
  problem: string;
}

/** The result of listing the resources of an AWS account through AWS Resource Explorer. */
export interface AwsResourceList {
  resources: ProviderResource[];
  /**
   * The Regions in which the account has no AWS Resource Explorer index of its own, so that the
   * list of that Region may be incomplete (Requirement 4 table; criterion 6).
   */
  incompleteRegions: IncompleteResourceRegion[];
}

/** The read client that lists the resources of the AWS account of a Cloud_Connection. */
export interface AwsResourceReadClient {
  listResources(): Promise<AwsResourceList>;
}

/** The result of listing the resources of an Azure subscription through Azure Resource Manager. */
export interface AzureResourceList {
  /** The resources of the subscription. The Requirement 4 table gives that this list is never incomplete. */
  resources: ProviderResource[];
  /**
   * True where Azure Resource Graph refused the query for the zones of the resources. No resource
   * then has `zones`, and each is reported in the Availability_Zone named after its Region
   * (Requirement 4 table; criterion 7).
   */
  zonesUnavailable: boolean;
}

/** The read client that lists the resources of the Azure subscription of a Cloud_Connection. */
export interface AzureResourceReadClient {
  listResources(): Promise<AzureResourceList>;
}
