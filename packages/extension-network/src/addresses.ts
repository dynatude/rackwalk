// The address forms of the readers and the simulation generator (network-topology Req 10.11,
// design choice 3). Pure, no I/O.
//
// Every MAC address, IP address, and management address that the Network_Extension reports goes
// through `canonicalMac` or `canonicalIp`, so that the value is written in the text form that
// `matchesTextForm` of `@rackwalk/contract` checks (`mac-address` and `ip-address`) and one search
// term finds the address whatever Cloud_Adapter or Topology_Definition gives it.

/** The number of 16-bit groups of an IPv6 address. */
const IPV6_GROUPS = 8;

const MAC_COLONS = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/i;
const MAC_DASHES = /^[0-9a-f]{2}(?:-[0-9a-f]{2}){5}$/i;

/** One decimal number from 0 to 255 without leading zeros, which would read as octal elsewhere. */
const IPV4_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;

const IPV6_HEX_GROUP = /^[0-9a-f]{1,4}$/i;

/**
 * The text form `mac-address` of a MAC address given in any case with colons or dashes between its
 * six two-digit hexadecimal numbers, such as `0A-1B-2C-3D-4E-5F`: lowercase with colons, such as
 * `0a:1b:2c:3d:4e:5f`. Surrounding whitespace is ignored. Gives `undefined` for text that is no
 * such MAC address, including text that mixes colons and dashes.
 */
export function canonicalMac(text: string): string | undefined {
  const trimmed = text.trim();
  if (MAC_COLONS.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (MAC_DASHES.test(trimmed)) {
    return trimmed.toLowerCase().replaceAll("-", ":");
  }
  return undefined;
}

/**
 * The text form `ip-address` of an IPv4 or IPv6 address:
 *
 * - An IPv4 address in dotted-decimal notation stays as it is. Its numbers must be 0 to 255
 *   without leading zeros.
 * - An IPv6 address, in any case, with or without `::`, and with or without its last 32 bits in
 *   dotted-decimal notation, is written in the form of RFC 5952: lowercase, leading zeros of each
 *   group dropped, and the longest run of two or more zero groups shortened to `::`, the first such
 *   run on a tie. An IPv4-mapped address is written `::ffff:a.b.c.d`, and an IPv4-compatible
 *   address, whose first 96 bits are zero and whose seventh group is not, is written `::a.b.c.d`,
 *   as `inet_ntop` writes them.
 *
 * Surrounding whitespace is ignored. Gives `undefined` for text that is no such address, such as an
 * address with a prefix length (`/24`), a zone index (`%eth0`), or brackets.
 */
export function canonicalIp(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed.includes(":")) {
    const octets = parseIpv4(trimmed);
    return octets === undefined ? undefined : octets.join(".");
  }
  const groups = parseIpv6(trimmed);
  return groups === undefined ? undefined : formatIpv6(groups);
}

// ---------------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------------

/** The four numbers of a dotted-decimal IPv4 address, or `undefined`. */
function parseIpv4(text: string): number[] | undefined {
  const parts = text.split(".");
  if (parts.length !== 4) {
    return undefined;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (!IPV4_OCTET.test(part)) {
      return undefined;
    }
    const octet = Number(part);
    if (octet > 255) {
      return undefined;
    }
    octets.push(octet);
  }
  return octets;
}

/** The groups of a run of colon-separated IPv6 pieces, the last of which may be dotted IPv4. */
function parseIpv6Pieces(text: string, mayEndInIpv4: boolean): number[] | undefined {
  if (text === "") {
    return [];
  }
  const pieces = text.split(":");
  const groups: number[] = [];
  for (const [index, piece] of pieces.entries()) {
    if (mayEndInIpv4 && index === pieces.length - 1 && piece.includes(".")) {
      const octets = parseIpv4(piece);
      if (octets === undefined) {
        return undefined;
      }
      const [a = 0, b = 0, c = 0, d = 0] = octets;
      groups.push(a * 256 + b, c * 256 + d);
    } else if (IPV6_HEX_GROUP.test(piece)) {
      groups.push(Number.parseInt(piece, 16));
    } else {
      return undefined;
    }
  }
  return groups;
}

/** The eight 16-bit groups of an IPv6 address, or `undefined`. */
function parseIpv6(text: string): number[] | undefined {
  const halves = text.split("::");
  if (halves.length > 2) {
    return undefined;
  }
  const [head = "", tail] = halves;
  if (tail === undefined) {
    const groups = parseIpv6Pieces(head, true);
    return groups?.length === IPV6_GROUPS ? groups : undefined;
  }
  const before = parseIpv6Pieces(head, false);
  const after = parseIpv6Pieces(tail, true);
  if (before === undefined || after === undefined) {
    return undefined;
  }
  // `::` stands for at least one zero group.
  const omitted = IPV6_GROUPS - before.length - after.length;
  if (omitted < 1) {
    return undefined;
  }
  return [...before, ...new Array<number>(omitted).fill(0), ...after];
}

// ---------------------------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------------------------

/** The last 32 bits of an IPv6 address in dotted-decimal notation. */
function dottedTail(seventh: number, eighth: number): string {
  return [seventh >> 8, seventh & 0xff, eighth >> 8, eighth & 0xff].join(".");
}

/** The RFC 5952 text of eight IPv6 groups, with the dotted IPv4-mapped and IPv4-compatible forms. */
function formatIpv6(groups: readonly number[]): string {
  const at = (index: number): number => groups[index] ?? 0;
  const firstFiveZero = groups.slice(0, 5).every((group) => group === 0);
  if (firstFiveZero && at(5) === 0xffff) {
    return `::ffff:${dottedTail(at(6), at(7))}`;
  }
  if (firstFiveZero && at(5) === 0 && at(6) !== 0) {
    return `::${dottedTail(at(6), at(7))}`;
  }

  // The longest run of two or more zero groups, the first on a tie.
  let bestStart = -1;
  let bestLength = 1;
  let runStart = -1;
  for (let index = 0; index <= IPV6_GROUPS; index++) {
    if (index < IPV6_GROUPS && at(index) === 0) {
      if (runStart === -1) {
        runStart = index;
      }
    } else if (runStart !== -1) {
      const runLength = index - runStart;
      if (runLength > bestLength) {
        bestStart = runStart;
        bestLength = runLength;
      }
      runStart = -1;
    }
  }

  const hex = (from: number, to: number): string =>
    groups
      .slice(from, to)
      .map((group) => group.toString(16))
      .join(":");
  if (bestStart === -1) {
    return hex(0, IPV6_GROUPS);
  }
  return `${hex(0, bestStart)}::${hex(bestStart + bestLength, IPV6_GROUPS)}`;
}
