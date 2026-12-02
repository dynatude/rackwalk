// `providerTypeOfId`: the provider type that an identifier names, for the check that no Compute or
// Network reader reads a Storage_Type (generic-resources design.md, design choice 29; Property 18;
// Req 10.14).
//
// - An AWS ARN `arn:<partition>:<service>:<region>:<account>:<type>/<id>` gives `<service>:<type>`,
//   such as `ec2:volume` for `arn:aws:ec2:us-east-1:111122223333:volume/vol-1`. An ARN without a
//   `<type>/<id>` resource part, such as `arn:aws:s3:::bucket`, gives none.
// - An Azure resource id gives `<namespace>/<type>` of its last `/providers/` part, with nested
//   types joined by `/`: `/subscriptions/s/resourceGroups/rg/providers/Microsoft.Network/
//   virtualNetworks/vn/subnets/a` gives `Microsoft.Network/virtualNetworks/subnets`. The
//   `/providers/` segment is found without regard to letter case, as ARM ids vary in case.
// - Any other text gives none.

const ARN = /^arn:[^:]*:([^:/]+):[^:]*:[^:]*:([^:/]+)\/.+$/;

const PROVIDERS = "/providers/";

/** The provider type that the identifier names, or undefined where it names none. Pure. */
export function providerTypeOfId(id: string): string | undefined {
  const arn = ARN.exec(id);
  if (arn !== null) {
    const [, service, type] = arn;
    return service !== undefined && type !== undefined ? `${service}:${type}` : undefined;
  }
  if (!id.startsWith("/")) {
    return undefined;
  }
  const at = id.toLowerCase().lastIndexOf(PROVIDERS);
  if (at < 0) {
    return undefined;
  }
  const segments = id.slice(at + PROVIDERS.length).split("/");
  const [namespace] = segments;
  // The types stand at the odd positions, each followed by its name.
  const types = segments.filter((_, index) => index % 2 === 1);
  if (
    namespace === undefined ||
    namespace === "" ||
    types.length === 0 ||
    segments.some((segment) => segment === "")
  ) {
    return undefined;
  }
  return [namespace, ...types].join("/");
}
