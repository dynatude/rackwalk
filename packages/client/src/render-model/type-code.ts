// The Type_Code, the Name_Stem, and the Type_Accent (hall-polish Requirement 35, design choice 44;
// decisions items 78, 79, 101, and 102). Pure: no `three`, no DOM beyond `TextEncoder`.
//
// The table restates the provider types of the Resource_Category mapping (Requirement 3,
// criterion 6), because the client does not import `@rackwalk/extension-generic`. Lookups compare
// without regard to letter case; lower casing is `String.prototype.toLowerCase`, the Unicode
// default case conversion, which does not depend on the locale (Requirement 35, criterion 8).
//
// The derivation (criterion 3) keeps only the ASCII letters and digits, so that every Type_Code is
// one to four of A-Z and 0-9 (criterion 5). The initial of a word is its first ASCII letter or
// digit; a word without one gives no initial. Where the derivation gives no character at all, the
// Type_Code is the fallback RES of Generic_Equipment or STO of Storage_Equipment (criterion 1).
import { AVAILABILITY_ZONE_TINTS } from "./color-by.js";

/** The Type_Code of each provider type that Requirement 35 names, as written there. */
const TYPE_CODE_ENTRIES: readonly (readonly [string, string])[] = [
  // compute
  ["ec2:instance", "EC2"],
  ["ec2:image", "AMI"],
  ["ec2:launch-template", "LT"],
  ["ec2:dedicated-host", "DH"],
  ["autoscaling:autoScalingGroup", "ASG"],
  ["lambda:function", "FN"],
  ["elasticbeanstalk:environment", "EB"],
  ["lightsail:Instance", "LS"],
  ["Microsoft.Compute/virtualMachines", "AVM"],
  ["Microsoft.Compute/virtualMachineScaleSets", "VMSS"],
  ["Microsoft.Compute/availabilitySets", "AVS"],
  ["Microsoft.Compute/images", "IMG"],
  ["Microsoft.Compute/galleries", "GAL"],
  ["Microsoft.Compute/virtualMachines/extensions", "EXT"],
  ["Microsoft.Web/sites", "APP"],
  ["Microsoft.Web/serverFarms", "ASP"],
  ["Microsoft.Batch/batchAccounts", "BAT"],
  // storage
  ["s3:bucket", "S3"],
  ["ec2:volume", "EBS"],
  ["elasticfilesystem:file-system", "EFS"],
  ["fsx:file-system", "FSX"],
  ["Microsoft.Storage/storageAccounts", "STA"],
  ["Microsoft.Compute/disks", "DSK"],
  ["Microsoft.NetApp/netAppAccounts", "ANF"],
  ["disk", "DSK"],
  ["storage bucket", "BKT"],
  ["ec2:snapshot", "SNAP"],
  ["backup:backup-vault", "BKV"],
  ["glacier:vaults", "GLA"],
  ["Microsoft.Compute/snapshots", "SNAP"],
  ["Microsoft.RecoveryServices/vaults", "RSV"],
  ["Microsoft.DataProtection/backupVaults", "BKV"],
  // database
  ["database", "DB"],
  ["rds:db", "RDS"],
  ["rds:cluster", "RDSC"],
  ["rds:snapshot", "RDSS"],
  ["rds:cluster-snapshot", "RCS"],
  ["dynamodb:table", "DDB"],
  ["elasticache:cluster", "ECC"],
  ["elasticache:replicationgroup", "ECRG"],
  ["docdb-elastic:cluster", "DOCD"],
  ["neptune:cluster", "NEP"],
  ["Microsoft.Sql/servers", "SQL"],
  ["Microsoft.Sql/servers/databases", "SQDB"],
  ["Microsoft.Sql/managedInstances", "SQMI"],
  ["Microsoft.DBforPostgreSQL/flexibleServers", "PG"],
  ["Microsoft.DBforMySQL/flexibleServers", "MY"],
  ["Microsoft.DocumentDB/databaseAccounts", "COS"],
  ["Microsoft.Cache/Redis", "RED"],
  // network
  ["load balancer", "LB"],
  ["ec2:vpc", "VPC"],
  ["ec2:subnet", "SUB"],
  ["ec2:network-interface", "ENI"],
  ["ec2:internet-gateway", "IGW"],
  ["ec2:natgateway", "NAT"],
  ["ec2:route-table", "RT"],
  ["ec2:elastic-ip", "EIP"],
  ["ec2:transit-gateway", "TGW"],
  ["ec2:vpc-endpoint", "VPCE"],
  ["ec2:vpc-peering-connection", "PCX"],
  ["ec2:dhcp-options", "DHCP"],
  ["elasticloadbalancing:loadbalancer", "ELB"],
  ["elasticloadbalancing:loadbalancer/app", "ALB"],
  ["elasticloadbalancing:loadbalancer/net", "NLB"],
  ["elasticloadbalancing:targetgroup", "TG"],
  ["cloudfront:distribution", "CF"],
  ["route53:hostedzone", "R53"],
  ["globalaccelerator:accelerator", "GA"],
  ["Microsoft.Network/virtualNetworks", "VNET"],
  ["Microsoft.Network/networkInterfaces", "NIC"],
  ["Microsoft.Network/publicIPAddresses", "PIP"],
  ["Microsoft.Network/loadBalancers", "LB"],
  ["Microsoft.Network/applicationGateways", "AGW"],
  ["Microsoft.Network/natGateways", "NAT"],
  ["Microsoft.Network/routeTables", "RT"],
  ["Microsoft.Network/dnszones", "DNS"],
  ["Microsoft.Network/privateDnsZones", "PDNS"],
  ["Microsoft.Network/privateEndpoints", "PE"],
  ["Microsoft.Network/virtualNetworkGateways", "VNG"],
  ["Microsoft.Network/frontDoors", "AFD"],
  ["Microsoft.Cdn/profiles", "CDN"],
  // security and identity
  ["ec2:security-group", "SG"],
  ["ec2:network-acl", "NACL"],
  ["ec2:key-pair", "KEY"],
  ["iam:role", "ROLE"],
  ["iam:user", "USER"],
  ["iam:group", "GRP"],
  ["iam:policy", "POL"],
  ["kms:key", "KMS"],
  ["secretsmanager:secret", "SEC"],
  ["acm:certificate", "CERT"],
  ["wafv2:webacl", "WAF"],
  ["cognito-idp:userpool", "COG"],
  ["guardduty:detector", "GD"],
  ["Microsoft.Network/networkSecurityGroups", "NSG"],
  ["Microsoft.Network/azureFirewalls", "FW"],
  ["Microsoft.Network/firewallPolicies", "FWP"],
  ["Microsoft.KeyVault/vaults", "KV"],
  ["Microsoft.ManagedIdentity/userAssignedIdentities", "UAI"],
  ["Microsoft.Compute/sshPublicKeys", "SSH"],
  // containers
  ["ecs:cluster", "ECS"],
  ["ecs:service", "ECSS"],
  ["ecs:task-definition", "TASK"],
  ["eks:cluster", "EKS"],
  ["eks:nodegroup", "NG"],
  ["ecr:repository", "ECR"],
  ["Microsoft.ContainerService/managedClusters", "AKS"],
  ["Microsoft.ContainerRegistry/registries", "ACR"],
  ["Microsoft.ContainerInstance/containerGroups", "ACI"],
  ["Microsoft.App/containerApps", "ACA"],
  ["Microsoft.App/managedEnvironments", "ACAE"],
  // messaging and integration
  ["queue", "QUE"],
  ["sqs:queue", "SQS"],
  ["sns:topic", "SNS"],
  ["events:rule", "EVR"],
  ["events:event-bus", "EVB"],
  ["states:stateMachine", "SFN"],
  ["apigateway:restapis", "API"],
  ["mq:broker", "MQ"],
  ["Microsoft.ServiceBus/namespaces", "SB"],
  ["Microsoft.EventHub/namespaces", "EH"],
  ["Microsoft.EventGrid/topics", "EGT"],
  ["Microsoft.EventGrid/systemTopics", "EGST"],
  ["Microsoft.Logic/workflows", "LA"],
  ["Microsoft.ApiManagement/service", "APIM"],
  // analytics
  ["kinesis:stream", "KDS"],
  ["firehose:deliverystream", "KDF"],
  ["kafka:cluster", "MSK"],
  ["glue:job", "GLJ"],
  ["glue:database", "GLDB"],
  ["glue:crawler", "GLC"],
  ["athena:workgroup", "ATH"],
  ["redshift:cluster", "RS"],
  ["es:domain", "OS"],
  ["elasticmapreduce:cluster", "EMR"],
  ["Microsoft.Synapse/workspaces", "SYN"],
  ["Microsoft.DataFactory/factories", "ADF"],
  ["Microsoft.Databricks/workspaces", "DBX"],
  ["Microsoft.Kusto/clusters", "ADX"],
  ["Microsoft.StreamAnalytics/streamingjobs", "ASA"],
  // management
  ["logs:log-group", "LOG"],
  ["cloudwatch:alarm", "ALM"],
  ["cloudwatch:dashboard", "DSH"],
  ["cloudformation:stack", "CFN"],
  ["cloudtrail:trail", "CT"],
  ["ssm:parameter", "PRM"],
  ["ssm:document", "SSMD"],
  ["config:config-rule", "CFG"],
  ["Microsoft.Insights/components", "AI"],
  ["Microsoft.Insights/actionGroups", "AG"],
  ["Microsoft.Insights/metricAlerts", "MA"],
  ["Microsoft.Insights/scheduledQueryRules", "SQR"],
  ["Microsoft.OperationalInsights/workspaces", "LAW"],
  ["Microsoft.Automation/automationAccounts", "AA"],
  ["Microsoft.Portal/dashboards", "DSH"],
];

/** The table of Requirement 35, as written there, for tests and the Legend. */
export const TYPE_CODE_TABLE: ReadonlyMap<string, string> = new Map(TYPE_CODE_ENTRIES);

/** The table keyed by the provider type in lower case. */
const TYPE_CODE_BY_LOWER: ReadonlyMap<string, string> = new Map(
  TYPE_CODE_ENTRIES.map(([type, code]) => [type.toLowerCase(), code] as const),
);

/** The Type_Code of a Sealed_Unit whose type gives no character (Requirement 35, criterion 1). */
export type TypeCodeFallback = "RES" | "STO";

/** The fallback of Generic_Equipment. */
export const GENERIC_TYPE_CODE_FALLBACK: TypeCodeFallback = "RES";
/** The fallback of Storage_Equipment. */
export const STORAGE_TYPE_CODE_FALLBACK: TypeCodeFallback = "STO";

/** The derived codes that take an X, so that no Type_Code reads as a Kind_Tag (criterion 4). */
const RESERVED_CODES: ReadonlySet<string> = new Set(["VM", "SW", "VSW"]);

const MICROSOFT_PREFIX = "microsoft.";

function isAsciiAlnum(ch: string): boolean {
  return /^[A-Za-z0-9]$/.test(ch);
}

function isAsciiLower(ch: string): boolean {
  return ch >= "a" && ch <= "z";
}

function isAsciiDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

function isAsciiUpper(ch: string): boolean {
  return ch >= "A" && ch <= "Z";
}

/** The ASCII letters and digits of `part`, in order. */
function alnumOf(part: string): string {
  let out = "";
  for (const ch of part) if (isAsciiAlnum(ch)) out += ch;
  return out;
}

/** The first ASCII letter or digit of each word, up to four, in upper case. */
function initialsOf(words: readonly string[]): string {
  let out = "";
  for (const word of words) {
    if (out.length >= 4) break;
    for (const ch of word) {
      if (isAsciiAlnum(ch)) {
        out += ch;
        break;
      }
    }
  }
  return out.toUpperCase();
}

/** The words of a camel-case part: a word begins at the start and at each upper-case letter that follows a lower-case letter or a digit. */
function camelWords(part: string): string[] {
  const chars = [...part];
  const words: string[] = [];
  let current = "";
  chars.forEach((ch, i) => {
    const prev = i > 0 ? chars[i - 1] : undefined;
    const starts =
      i > 0 && prev !== undefined && isAsciiUpper(ch) && (isAsciiLower(prev) || isAsciiDigit(prev));
    if (starts) {
      words.push(current);
      current = "";
    }
    current += ch;
  });
  if (current.length > 0 || words.length === 0) words.push(current);
  return words;
}

/** Initials of `words`, or the first three letters and digits of `part` where they give fewer than two. */
function initialsOrPrefix(words: readonly string[], part: string): string {
  const initials = initialsOf(words);
  return initials.length >= 2 ? initials : alnumOf(part).slice(0, 3).toUpperCase();
}

/** The Type_Code that criterion 3 derives, before criterion 4; may be empty. */
function deriveCode(providerType: string): string {
  const colon = providerType.indexOf(":");
  if (colon >= 0) {
    const service = providerType.slice(0, colon);
    if (!service.includes("/")) {
      const code = alnumOf(service).slice(0, 4).toUpperCase();
      return code.length >= 2 ? code : alnumOf(service).slice(0, 3).toUpperCase();
    }
  }
  const slash = providerType.lastIndexOf("/");
  if (providerType.toLowerCase().startsWith(MICROSOFT_PREFIX) && slash >= 0) {
    const part = providerType.slice(slash + 1);
    return initialsOrPrefix(camelWords(part), part);
  }
  return initialsOrPrefix(providerType.split(/[ \-_.:/]/), providerType);
}

/**
 * The Type_Code of a provider type (Requirement 35, criteria 1 to 5): the table's code, compared
 * without regard to letter case, else the derived code with an X after VM, SW, or VSW, else the
 * fallback where the type is missing or gives no character. Always one to four of A-Z and 0-9.
 */
export function typeCode(
  providerType: string | null | undefined,
  fallback: TypeCodeFallback = GENERIC_TYPE_CODE_FALLBACK,
): string {
  if (providerType === null || providerType === undefined) return fallback;
  const listed = TYPE_CODE_BY_LOWER.get(providerType.toLowerCase());
  if (listed !== undefined) return listed;
  const derived = deriveCode(providerType);
  if (derived.length === 0) return fallback;
  return RESERVED_CODES.has(derived) ? `${derived}X` : derived;
}

/**
 * The Name_Stem of a name (Requirement 35, criterion 9): the name in lower case without its
 * trailing run of ASCII digits and then without its trailing run of hyphens, underscores, dots,
 * and spaces, or the whole name in lower case where nothing is left.
 */
export function nameStem(name: string): string {
  const lower = name.toLowerCase();
  const stem = lower.replace(/[0-9]+$/, "").replace(/[-_. ]+$/, "");
  return stem.length > 0 ? stem : lower;
}

/** The Type_Accent palette: the 12 tints of the Availability_Zone mode (decisions item 102). */
export const TYPE_ACCENT_PALETTE: readonly string[] = AVAILABILITY_ZONE_TINTS;

const FNV_OFFSET_BASIS = 2166136261;
const FNV_PRIME = 16777619;
const utf8 = new TextEncoder();

/** The 32-bit FNV-1a hash of the UTF-8 bytes of `key`, as an unsigned integer. */
export function fnv1a32(key: string): number {
  let hash = FNV_OFFSET_BASIS;
  for (const byte of utf8.encode(key)) {
    hash ^= byte;
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash >>> 0;
}

/** The index in `TYPE_ACCENT_PALETTE` of the Type_Accent of a key (Requirement 35, criterion 7). */
export function typeAccentIndex(key: string): number {
  return fnv1a32(key) % TYPE_ACCENT_PALETTE.length;
}

/** The Type_Accent key of a VM_Server: the Name_Stem of the VM's name. */
export function vmAccentKey(name: string): string {
  return nameStem(name);
}

/** The Type_Accent key of a Sealed_Unit: its provider type in lower case. */
export function sealedUnitAccentKey(providerType: string): string {
  return providerType.toLowerCase();
}

/** The palette colour at `typeAccentIndex(key)`. */
export function typeAccentColour(key: string): string {
  return TYPE_ACCENT_PALETTE[typeAccentIndex(key)] as string;
}
