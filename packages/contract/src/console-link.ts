// The allowlist of Console_Links (hall-polish Requirement 19, criterion 6; design choice 20). The
// backend checks each address that a Provider_Support builds, and the client checks it again
// before it opens it (Req 19.11), so both use this one pure function. No I/O.
import type { CloudAdapterType } from "./connection.js";

// The WHATWG URL parser of Node.js and of the browsers. The contract compiles without the DOM and
// Node.js type libraries, so this module declares the part that it reads.
declare const URL: {
  new (
    input: string,
  ): {
    readonly protocol: string;
    readonly username: string;
    readonly password: string;
    readonly hostname: string;
    readonly port: string;
  };
};

/** The host of the AWS console without a Region. */
export const AWS_CONSOLE_HOST = "console.aws.amazon.com";

/** The host of the Azure portal. */
export const AZURE_PORTAL_HOST = "portal.azure.com";

/** A Region name that can stand as DNS labels before the AWS console host, such as `eu-west-1`. */
const REGION_LABEL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whitespace and control characters, which a built address never holds and a parser drops. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: the check looks for control characters.
const SPACE_OR_CONTROL = /[\u0000-\u0020\u007f-\u009f]/;

/** The hosts that the rules allow for one adapter type and Region. */
function allowedHosts(adapterType: CloudAdapterType, region: string): string[] {
  switch (adapterType) {
    case "aws":
      return REGION_LABEL.test(region)
        ? [AWS_CONSOLE_HOST, `${region}.${AWS_CONSOLE_HOST}`]
        : [AWS_CONSOLE_HOST];
    case "azure":
      return [AZURE_PORTAL_HOST];
    default:
      // The Simulated_Adapter builds no Console_Link (Req 19.10).
      return [];
  }
}

/**
 * Whether `address` meets the rules of Requirement 19, criterion 6 for an item of `region` on a
 * Cloud_Connection of `adapterType`: the scheme is `https`, the address holds no user name,
 * password, or port, and the host is exactly `console.aws.amazon.com` or
 * `<region>.console.aws.amazon.com` for AWS, or `portal.azure.com` for Azure. The authority of the
 * address must be the host itself, written in lower case and followed by the end of the address or
 * by `/`, `?`, or `#`, so a look-alike host, an explicit default port, or a user part is refused
 * even where a URL parser would accept or normalize it.
 */
export function allowedConsoleLink(
  address: string,
  adapterType: CloudAdapterType,
  region: string,
): boolean {
  if (SPACE_OR_CONTROL.test(address)) return false;
  const host = allowedHosts(adapterType, region).find((candidate) => {
    const prefix = `https://${candidate}`;
    if (!address.startsWith(prefix)) return false;
    const next = address.charAt(prefix.length);
    return next === "" || next === "/" || next === "?" || next === "#";
  });
  if (host === undefined) return false;
  let parsed: InstanceType<typeof URL>;
  try {
    parsed = new URL(address);
  } catch {
    return false;
  }
  return (
    parsed.protocol === "https:" &&
    parsed.username === "" &&
    parsed.password === "" &&
    parsed.port === "" &&
    parsed.hostname === host
  );
}
