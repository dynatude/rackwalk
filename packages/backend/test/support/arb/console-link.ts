// fast-check arbitraries for the addresses that a Provider_Support returns as a Console_Link
// (hall-polish tasks.md, task 27.4; design.md, Property 29; Req 19.6, 19.12).
//
// `arbProviderAddress(adapterType, region)` gives strings of these families:
// - valid addresses: `https://` and a host that the rules allow for the adapter type and Region,
//   followed by nothing or by a path, query, or fragment, among them the real EC2 console and
//   Azure portal forms and tails that hold `@`, `:`, `\`, and `%`;
// - other hosts: the other provider's host, the host of another Region, other AWS and Azure
//   hosts, IP addresses, `localhost`, and generated domains;
// - ports: an allowed host with an empty, default, or other port;
// - user information: a user name, a password, or both before an allowed host, an allowed host
//   used as the user part before another host;
// - other schemes: `http`, a scheme in another letter case, `https` with too few or too many
//   slashes or with backslashes, a scheme-relative address, `javascript:`, `data:`, and others;
// - look-alike hosts: an allowed host in upper case, with a leading or trailing dot, with
//   full-width or ideographic dots, with a percent-encoded dot, with Cyrillic letters, with a
//   suffix or prefix, or followed by a backslash or an encoded `@` or `/`;
// - whitespace and control characters at the start, in the middle, or at the end;
// - any string, any web URL, and the empty and authority-less edge cases.
//
// `arbConsoleLinkCase` gives one Cloud_Connection of a Production_Adapter and a sequence of
// Console_Link requests for VMs, Virtual_Interfaces, and Generic_Resources in several Regions, each
// with the address that the builder returns. The host names are written out here and not taken
// from the contract, so that the generator does not share the allowlist under test.
import type {
  ComponentKey,
  ConnectionId,
  ConsoleLinkTarget,
  EntityKey,
  KindName,
  ProductionAdapterType,
  ProviderId,
} from "@rackwalk/contract";
import fc from "fast-check";
import { componentKey, entityKey } from "../../../src/core/keys.js";

const AWS_HOST = "console.aws.amazon.com";
const AZURE_HOST = "portal.azure.com";

/** AWS Region names, as the AWS Production_Adapter reports them. */
export const AWS_REGIONS = [
  "eu-west-1",
  "us-east-1",
  "ap-southeast-2",
  "us-gov-west-1",
  "cn-north-1",
] as const;

/** Azure Region names, as the Azure Production_Adapter reports them. */
export const AZURE_REGIONS = ["westeurope", "eastus2", "uksouth", "japaneast"] as const;

/** A Region name for the adapter type: a listed one or a generated one of the same form. */
export function arbRegion(adapterType: ProductionAdapterType): fc.Arbitrary<string> {
  return adapterType === "aws"
    ? fc.oneof(
        { arbitrary: fc.constantFrom(...AWS_REGIONS), weight: 3 },
        { arbitrary: fc.stringMatching(/^[a-z]{2}-[a-z]{4,9}-[1-9]$/), weight: 1 },
      )
    : fc.oneof(
        { arbitrary: fc.constantFrom(...AZURE_REGIONS), weight: 3 },
        { arbitrary: fc.stringMatching(/^[a-z]{4,12}[0-9]?$/), weight: 1 },
      );
}

/** The hosts that the rules allow for the adapter type and Region (Req 19.6). */
function allowedHosts(adapterType: ProductionAdapterType, region: string): string[] {
  return adapterType === "aws" ? [AWS_HOST, `${region}.${AWS_HOST}`] : [AZURE_HOST];
}

// ---------------------------------------------------------------------------------------------
// Tails: what follows the host
// ---------------------------------------------------------------------------------------------

/** Characters of a path, query, or fragment, none of them whitespace or a control character. */
const TAIL_CHARACTERS = [
  ..."abcXYZ019-._~!$&'()*+,;=:@/?#%[]{}|^`\"<>\\",
  "é",
  "日",
  "\u00a0",
  "\u2028",
];

const arbTailText = fc
  .array(fc.constantFrom(...TAIL_CHARACTERS), { maxLength: 24 })
  .map((characters) => characters.join(""));

/** A tail without whitespace or control characters. */
const arbCleanTail: fc.Arbitrary<string> = fc.oneof(
  fc.constant(""),
  fc.constant("/"),
  fc.constantFrom(
    "/ec2/home?region=eu-west-1#InstanceDetails:instanceId=i-0abc123",
    "/ec2/home?region=eu-west-1#NetworkInterface:networkInterfaceId=eni-0abc123",
    "/#@/resource/subscriptions/0000/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/vm1/overview",
    "/#@/resource/subscriptions/0000/resourceGroups/rg/providers/Microsoft.Network/networkInterfaces/nic%201/overview",
    "/@evil.example/",
    "/user:pass@evil.example",
    "?next=https://evil.example@x",
    "#@evil.example:8443",
    "/\\evil.example",
    "/%2F%2Fevil.example",
  ),
  fc
    .tuple(fc.constantFrom("/", "?", "#"), arbTailText)
    .map(([separator, text]) => `${separator}${text}`),
);

/** Whitespace and control characters, which a parser drops or encodes. */
const DIRTY_CHARACTERS = [" ", "\t", "\n", "\r", "\u0000", "\u001f", "\u007f", "\u0085", "\u009f"];

// ---------------------------------------------------------------------------------------------
// Families
// ---------------------------------------------------------------------------------------------

/** Hosts other than the allowed ones, and the allowed hosts of the other provider. */
const arbAnyProviderHost: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom(
    AWS_HOST,
    AZURE_HOST,
    ...AWS_REGIONS.map((region) => `${region}.${AWS_HOST}`),
    ...AZURE_REGIONS.map((region) => `${region}.${AWS_HOST}`),
    "aws.amazon.com",
    "amazon.com",
    "signin.aws.amazon.com",
    "console.amazonaws.cn",
    "console.amazonaws-us-gov.com",
    "management.azure.com",
    "portal.azure.us",
    "portal.azure.cn",
    "evil.example",
    "127.0.0.1",
    "[::1]",
    "localhost",
  ),
  fc.domain(),
);

/** Ways to make an allowed host look alike while it is another host or another spelling. */
const LOOK_ALIKES: readonly ((host: string) => string)[] = [
  (host) => host.toUpperCase(),
  (host) => `${host.charAt(0).toUpperCase()}${host.slice(1)}`,
  (host) => `${host}.`,
  (host) => `.${host}`,
  (host) => host.replaceAll(".", "\uff0e"),
  (host) => host.replace(".", "\u3002"),
  (host) => host.replace(".", "%2E"),
  (host) => host.replace(".", ".."),
  (host) => host.replace(".", "-"),
  (host) => host.replace("o", "\u043e"),
  (host) => host.replace("a", "\u0430"),
  (host) => `${host}.evil.example`,
  (host) => `${host}evil.example`,
  (host) => `x${host}`,
  (host) => `evil-${host}`,
  (host) => `evil.${host}`,
  (host) => `${host}\\evil.example`,
  (host) => `${host}%40evil.example`,
  (host) => `${host}%2F`,
  (host) => `${host};`,
  (host) => `xn--${host}`,
];

/** User information before the host. */
const USER_INFOS = ["", "user", "user:pass", ":pass", "user:", ":", "evil.example"];

/** Ports after the host. */
const PORTS = ["", "443", "8443", "0", "80", "65535", "99999", "abc"];

/** Schemes and scheme-like prefixes other than `https://`. */
const OTHER_SCHEMES = [
  "http://",
  "HTTPS://",
  "Https://",
  "https:",
  "https:/",
  "https:///",
  "https:\\\\",
  "https:/\\",
  "//",
  "ftp://",
  "ws://",
  "wss://",
  "file://",
  "javascript://",
  "hxxps://",
  "https ://",
  "https//",
];

/** The addresses of one family, built on the allowed hosts of the adapter type and Region. */
function families(adapterType: ProductionAdapterType, region: string): fc.Arbitrary<string>[] {
  const arbAllowedHost = fc.constantFrom(...allowedHosts(adapterType, region));
  const valid = fc
    .tuple(arbAllowedHost, arbCleanTail)
    .map(([host, tail]) => `https://${host}${tail}`);
  const otherHost = fc
    .tuple(arbAnyProviderHost, arbCleanTail)
    .map(([host, tail]) => `https://${host}${tail}`);
  const port = fc
    .tuple(arbAllowedHost, fc.constantFrom(...PORTS), arbCleanTail)
    .map(([host, value, tail]) => `https://${host}:${value}${tail}`);
  const userInfo = fc.oneof(
    fc
      .tuple(fc.constantFrom(...USER_INFOS), arbAllowedHost, arbCleanTail)
      .map(([user, host, tail]) => `https://${user}@${host}${tail}`),
    fc
      .tuple(arbAllowedHost, fc.constantFrom("", ":pass"), arbCleanTail)
      .map(([host, password, tail]) => `https://${host}${password}@evil.example${tail}`),
  );
  const otherScheme = fc.oneof(
    fc
      .tuple(fc.constantFrom(...OTHER_SCHEMES), arbAllowedHost, arbCleanTail)
      .map(([scheme, host, tail]) => `${scheme}${host}${tail}`),
    arbAllowedHost.map((host) => `javascript:alert(1)//${host}`),
    arbAllowedHost.map((host) => `data:text/html,https://${host}/`),
  );
  const lookAlike = fc
    .tuple(arbAllowedHost, fc.constantFrom(...LOOK_ALIKES), arbCleanTail)
    .map(([host, change, tail]) => `https://${change(host)}${tail}`);
  const dirty = fc.oneof(
    fc
      .tuple(arbAllowedHost, arbCleanTail, fc.constantFrom(...DIRTY_CHARACTERS), arbCleanTail)
      .map(([host, before, character, after]) => `https://${host}/${before}${character}${after}`),
    fc
      .tuple(fc.constantFrom(...DIRTY_CHARACTERS), arbAllowedHost, arbCleanTail)
      .map(([character, host, tail]) => `${character}https://${host}${tail}`),
    fc
      .tuple(arbAllowedHost, arbCleanTail, fc.constantFrom(...DIRTY_CHARACTERS))
      .map(([host, tail, character]) => `https://${host}${tail}${character}`),
    fc
      .tuple(arbAllowedHost, fc.constantFrom(...DIRTY_CHARACTERS), arbCleanTail)
      .map(([host, character, tail]) => `https://${character}${host}${tail}`),
  );
  const any = fc.oneof(
    fc.string({ unit: "binary", maxLength: 40 }),
    fc.webUrl({ withQueryParameters: true, withFragments: true }),
    fc.constantFrom("", "https://", "https:///", "https://?", "https://#", "https:///?#"),
  );
  return [
    valid,
    valid,
    valid,
    otherHost,
    otherHost,
    port,
    userInfo,
    otherScheme,
    lookAlike,
    lookAlike,
    dirty,
    any,
  ];
}

/**
 * Strings that a Provider_Support of `adapterType` may return as the Console_Link of an item of
 * `region`: addresses that meet the rules of Requirement 19, criterion 6, and addresses outside
 * them by host, port, user information, scheme, look-alike host, or whitespace (file header).
 */
export function arbProviderAddress(
  adapterType: ProductionAdapterType,
  region: string,
): fc.Arbitrary<string> {
  return fc.oneof(...families(adapterType, region));
}

// ---------------------------------------------------------------------------------------------
// Console_Link requests
// ---------------------------------------------------------------------------------------------

/** One Console_Link request: the item and the address that its builder returns. */
export interface ConsoleLinkCall {
  readonly itemKey: EntityKey | ComponentKey;
  readonly target: ConsoleLinkTarget;
  readonly address: string;
  /** Epoch milliseconds of the request. */
  readonly now: number;
}

/** One Cloud_Connection of a Production_Adapter and the Console_Link requests made for it. */
export interface ConsoleLinkCase {
  readonly connectionId: ConnectionId;
  readonly adapterType: ProductionAdapterType;
  readonly calls: readonly ConsoleLinkCall[];
}

const arbProviderId: fc.Arbitrary<ProviderId> = fc
  .stringMatching(/^[a-z0-9][a-z0-9-]{0,11}$/)
  .map((id) => id as ProviderId);

/** One request for a VM, a Virtual_Interface, or a Generic_Resource of the adapter type. */
function arbCall(adapterType: ProductionAdapterType, connectionId: ConnectionId) {
  return fc
    .record({
      item: fc.constantFrom("VM", "Virtual_Interface", "Generic_Resource"),
      providerId: arbProviderId,
      entityProviderId: arbProviderId,
      region: arbRegion(adapterType),
      now: fc.integer({ min: 0, max: 2 ** 42 }),
    })
    .chain(({ item, providerId, entityProviderId, region, now }) =>
      arbProviderAddress(adapterType, region).map((address): ConsoleLinkCall => {
        const kind = item as KindName;
        if (item === "Virtual_Interface") {
          return {
            itemKey: componentKey(connectionId, providerId),
            target: { kind, providerId, entityProviderId, region },
            address,
            now,
          };
        }
        return {
          itemKey: entityKey(connectionId, providerId),
          target: { kind, providerId, region },
          address,
          now,
        };
      }),
    );
}

/** A Cloud_Connection of AWS or Azure with one to eight Console_Link requests (file header). */
export const arbConsoleLinkCase: fc.Arbitrary<ConsoleLinkCase> = fc
  .record({
    adapterType: fc.constantFrom<ProductionAdapterType>("aws", "azure"),
    connectionId: fc
      .constantFrom("aws-prod", "azure-dev", "conn:with%chars")
      .map((id) => id as ConnectionId),
  })
  .chain(({ adapterType, connectionId }) =>
    fc
      .array(arbCall(adapterType, connectionId), { minLength: 1, maxLength: 8 })
      .map((calls): ConsoleLinkCase => ({ connectionId, adapterType, calls })),
  );
