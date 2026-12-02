// The Resource_Categories of the Generic client part (hall-polish Requirement 3, criterion 6;
// design choice 5).
//
// Each Generic_Resource carries the provider's name for its type in the `providerType` field. The
// Generic client part maps that type to one of ten Resource_Categories, whose icon the badge of
// `generic-unit` shows (`category-icons.ts`). Types are compared without regard to letter case,
// and a type that the map does not name, or a resource without a type, is in `other`.
//
// The provider types are restated here, because the client does not import
// `@rackwalk/extension-generic` or the backend:
// - the Simulated_Adapter: `PROVIDER_TYPES` of `extension-generic/src/simulation.ts`;
// - the AWS Production_Adapter: the Resource Explorer `ResourceType` (`service:resource-type`);
// - the Azure Production_Adapter: the Resource Manager `type` (`Microsoft.Namespace/type`).
// The AWS and Azure lists are a starting set of common types and grow here (decisions item 35).
//
// The `storage` category is the exception: it takes the Storage_Types from `STORAGE_TYPES` of
// `@rackwalk/contract`, so that the client and the backend share one list, and restates only its
// other types, such as snapshots and backup vaults, which are no Storage_Types (generic-resources
// design choice 26).

import { STORAGE_TYPES } from "@rackwalk/contract";

/** The ten Resource_Categories, in the order the Legend lists them. */
export const RESOURCE_CATEGORIES = [
  "compute",
  "storage",
  "database",
  "network",
  "security-identity",
  "containers",
  "messaging-integration",
  "analytics",
  "management",
  "other",
] as const;

export type ResourceCategory = (typeof RESOURCE_CATEGORIES)[number];

/** The name of each Resource_Category as the Legend and the tooltip show it. */
export const RESOURCE_CATEGORY_LABELS: Readonly<Record<ResourceCategory, string>> = {
  compute: "Compute",
  storage: "Storage",
  database: "Database",
  network: "Network",
  "security-identity": "Security and identity",
  containers: "Containers",
  "messaging-integration": "Messaging and integration",
  analytics: "Analytics",
  management: "Management",
  other: "Other",
};

/** The Resource_Category of the provider types that `resourceCategoryOf` names. */
const NAMED_TYPES: Readonly<Record<Exclude<ResourceCategory, "other">, readonly string[]>> = {
  compute: [
    "ec2:instance",
    "ec2:image",
    "ec2:launch-template",
    "ec2:dedicated-host",
    "autoscaling:autoScalingGroup",
    "lambda:function",
    "elasticbeanstalk:environment",
    "lightsail:Instance",
    "Microsoft.Compute/virtualMachines",
    "Microsoft.Compute/virtualMachineScaleSets",
    "Microsoft.Compute/availabilitySets",
    "Microsoft.Compute/images",
    "Microsoft.Compute/galleries",
    "Microsoft.Compute/virtualMachines/extensions",
    "Microsoft.Web/sites",
    "Microsoft.Web/serverFarms",
    "Microsoft.Batch/batchAccounts",
  ],
  storage: [
    ...STORAGE_TYPES,
    "ec2:snapshot",
    "backup:backup-vault",
    "glacier:vaults",
    "Microsoft.Compute/snapshots",
    "Microsoft.RecoveryServices/vaults",
    "Microsoft.DataProtection/backupVaults",
  ],
  database: [
    "database",
    "rds:db",
    "rds:cluster",
    "rds:snapshot",
    "rds:cluster-snapshot",
    "dynamodb:table",
    "elasticache:cluster",
    "elasticache:replicationgroup",
    "docdb-elastic:cluster",
    "neptune:cluster",
    "Microsoft.Sql/servers",
    "Microsoft.Sql/servers/databases",
    "Microsoft.Sql/managedInstances",
    "Microsoft.DBforPostgreSQL/flexibleServers",
    "Microsoft.DBforMySQL/flexibleServers",
    "Microsoft.DocumentDB/databaseAccounts",
    "Microsoft.Cache/Redis",
  ],
  network: [
    "load balancer",
    "ec2:vpc",
    "ec2:subnet",
    "ec2:network-interface",
    "ec2:internet-gateway",
    "ec2:natgateway",
    "ec2:route-table",
    "ec2:elastic-ip",
    "ec2:transit-gateway",
    "ec2:vpc-endpoint",
    "ec2:vpc-peering-connection",
    "ec2:dhcp-options",
    "elasticloadbalancing:loadbalancer",
    "elasticloadbalancing:loadbalancer/app",
    "elasticloadbalancing:loadbalancer/net",
    "elasticloadbalancing:targetgroup",
    "cloudfront:distribution",
    "route53:hostedzone",
    "globalaccelerator:accelerator",
    "Microsoft.Network/virtualNetworks",
    "Microsoft.Network/networkInterfaces",
    "Microsoft.Network/publicIPAddresses",
    "Microsoft.Network/loadBalancers",
    "Microsoft.Network/applicationGateways",
    "Microsoft.Network/natGateways",
    "Microsoft.Network/routeTables",
    "Microsoft.Network/dnszones",
    "Microsoft.Network/privateDnsZones",
    "Microsoft.Network/privateEndpoints",
    "Microsoft.Network/virtualNetworkGateways",
    "Microsoft.Network/frontDoors",
    "Microsoft.Cdn/profiles",
  ],
  "security-identity": [
    "ec2:security-group",
    "ec2:network-acl",
    "ec2:key-pair",
    "iam:role",
    "iam:user",
    "iam:group",
    "iam:policy",
    "kms:key",
    "secretsmanager:secret",
    "acm:certificate",
    "wafv2:webacl",
    "cognito-idp:userpool",
    "guardduty:detector",
    "Microsoft.Network/networkSecurityGroups",
    "Microsoft.Network/azureFirewalls",
    "Microsoft.Network/firewallPolicies",
    "Microsoft.KeyVault/vaults",
    "Microsoft.ManagedIdentity/userAssignedIdentities",
    "Microsoft.Compute/sshPublicKeys",
  ],
  containers: [
    "ecs:cluster",
    "ecs:service",
    "ecs:task-definition",
    "eks:cluster",
    "eks:nodegroup",
    "ecr:repository",
    "Microsoft.ContainerService/managedClusters",
    "Microsoft.ContainerRegistry/registries",
    "Microsoft.ContainerInstance/containerGroups",
    "Microsoft.App/containerApps",
    "Microsoft.App/managedEnvironments",
  ],
  "messaging-integration": [
    "queue",
    "sqs:queue",
    "sns:topic",
    "events:rule",
    "events:event-bus",
    "states:stateMachine",
    "apigateway:restapis",
    "mq:broker",
    "Microsoft.ServiceBus/namespaces",
    "Microsoft.EventHub/namespaces",
    "Microsoft.EventGrid/topics",
    "Microsoft.EventGrid/systemTopics",
    "Microsoft.Logic/workflows",
    "Microsoft.ApiManagement/service",
  ],
  analytics: [
    "kinesis:stream",
    "firehose:deliverystream",
    "kafka:cluster",
    "glue:job",
    "glue:database",
    "glue:crawler",
    "athena:workgroup",
    "redshift:cluster",
    "es:domain",
    "elasticmapreduce:cluster",
    "Microsoft.Synapse/workspaces",
    "Microsoft.DataFactory/factories",
    "Microsoft.Databricks/workspaces",
    "Microsoft.Kusto/clusters",
    "Microsoft.StreamAnalytics/streamingjobs",
  ],
  management: [
    "logs:log-group",
    "cloudwatch:alarm",
    "cloudwatch:dashboard",
    "cloudformation:stack",
    "cloudtrail:trail",
    "ssm:parameter",
    "ssm:document",
    "config:config-rule",
    "Microsoft.Insights/components",
    "Microsoft.Insights/actionGroups",
    "Microsoft.Insights/metricAlerts",
    "Microsoft.Insights/scheduledQueryRules",
    "Microsoft.OperationalInsights/workspaces",
    "Microsoft.Automation/automationAccounts",
    "Microsoft.Portal/dashboards",
  ],
};

/** The key under which a provider type is looked up: the type without regard to letter case. */
function typeKey(providerType: string): string {
  return providerType.toLowerCase();
}

/** The named provider types by `typeKey`. A `Map`, so that no string reaches an inherited key. */
const CATEGORY_BY_TYPE: ReadonlyMap<string, ResourceCategory> = (() => {
  const byType = new Map<string, ResourceCategory>();
  for (const category of RESOURCE_CATEGORIES) {
    if (category === "other") continue;
    for (const providerType of NAMED_TYPES[category]) {
      const key = typeKey(providerType);
      const earlier = byType.get(key);
      if (earlier !== undefined && earlier !== category) {
        throw new Error(`provider type "${providerType}" is named in ${earlier} and ${category}`);
      }
      byType.set(key, category);
    }
  }
  return byType;
})();

/** The provider types that the map names, as written above, with their Resource_Category. */
export const NAMED_PROVIDER_TYPES: readonly (readonly [string, ResourceCategory])[] =
  RESOURCE_CATEGORIES.flatMap((category) =>
    category === "other"
      ? []
      : NAMED_TYPES[category].map((providerType) => [providerType, category] as const),
  );

/**
 * The Resource_Category of a provider type, compared without regard to letter case. A type that
 * the map does not name, and a resource without a type, is in `other` (Requirement 3, criterion 6).
 */
export function resourceCategoryOf(providerType: string | undefined): ResourceCategory {
  if (providerType === undefined) return "other";
  return CATEGORY_BY_TYPE.get(typeKey(providerType)) ?? "other";
}
