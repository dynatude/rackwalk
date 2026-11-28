// The Layout_Parser and the Layout_Printer (administration design, "Layout_Parser and
// Layout_Printer", "Layout_Definition file"). Pure functions, no I/O.
//
// A Layout_Definition file is the JSON form of the contract `LayoutDefinition` (`layout.ts`), so
// `layoutDefinitionFileSchema` parses a file straight to that type and the Layout_Mapper reads the
// result with no conversion. `RACKWALK_LAYOUT_SCHEMA` is the published "Rackwalk layout schema",
// generated from the same Zod schema.
//
// The parser reports the errors of the file's own content that need no Extension_Declaration
// beyond the names of the enabled kinds: a file that is not well-formed JSON (Req 3.2), a schema
// violation (Req 3.3), a missing Cloud_Connection identifier or Region name (Req 3.18), and an
// undeclared Equipment_Kind or Rack_Kind (Req 3.22). The checks that need the heights, the Rack_Kinds
// that hold each Equipment_Kind, and the slot counts in effect are `checkLayoutFile` of the backend's
// `administration/records.ts` (Req 3.4 to 3.8, 3.23, 3.24).
//
// No error quotes the file. A JSON fault names its line and column and a fixed reason, a schema
// fault names the field path and the rule in fixed text, and only the criteria that ask for a name
// (an unknown field, an undeclared kind) name it.
import { z } from "zod";
import type { AdminUploadError } from "./admin.js";
import { jsonErrorOffset, lineAndColumn, stripJsonComments } from "./json-text.js";
import type { ConnectionId, KindName } from "./keys.js";
import type { LayoutDefinition, LayoutOptions } from "./layout.js";
import { CORE_SETTING_RANGES, RACK_SLOT_COUNT_RANGE } from "./schemas/backend-config.js";

// ---------------------------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------------------------

/**
 * One error of a Layout_Definition file, from the Layout_Parser or from the backend's file checks.
 * It is an upload error of the admin routes, so it never quotes the file.
 */
export type LayoutFileError = AdminUploadError;

/** The names of the Equipment_Kinds and Rack_Kinds that the enabled Extension_Declarations declare. */
export interface DeclaredLayoutKinds {
  readonly equipmentKinds: Iterable<KindName | string>;
  readonly rackKinds: Iterable<KindName | string>;
}

export type LayoutParseResult =
  | { readonly ok: true; readonly definition: LayoutDefinition }
  | { readonly ok: false; readonly errors: LayoutFileError[] };

// ---------------------------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------------------------

/**
 * An error map that states the rule, and that the field is missing where the file gives no value.
 * Zod's own messages are not used, so every message is fixed text.
 */
function rule(text: string): z.core.$ZodErrorMap {
  return (issue) => (issue.input === undefined ? `is missing: it ${text}` : text);
}

/** A string with at least one character other than white space, typed as `T`. */
function nonBlankText<T extends string>(text: string): z.ZodType<T, string> {
  const error = rule(text);
  // A type-level cast only: the runtime schema stays a plain string schema, which keeps it
  // representable in JSON Schema (a transform would not be).
  return z.string({ error }).regex(/\S/, { error }) as unknown as z.ZodType<T, string>;
}

function wholeNumber(min: number, max: number | undefined, text: string) {
  const error = rule(text);
  const atLeast = z.int({ error }).min(min, { error });
  return max === undefined ? atLeast : atLeast.max(max, { error });
}

const position = (what: string) =>
  wholeNumber(1, undefined, `must be a whole number of 1 or more, the position of the ${what}`);

const slotCount = (setting: string) =>
  wholeNumber(
    RACK_SLOT_COUNT_RANGE.min,
    RACK_SLOT_COUNT_RANGE.max,
    `must be a whole number from ${RACK_SLOT_COUNT_RANGE.min} to ${RACK_SLOT_COUNT_RANGE.max}, the allowed numbers of ${setting}`,
  );

const optionsSchema = z.strictObject(
  {
    hostSlotsPerRack: slotCount(CORE_SETTING_RANGES.hostSlotsPerRack.setting).exactOptional(),
    vmSlotsPerRack: slotCount(CORE_SETTING_RANGES.vmSlotsPerRack.setting).exactOptional(),
    racksPerRow: wholeNumber(
      CORE_SETTING_RANGES.racksPerRow.min,
      CORE_SETTING_RANGES.racksPerRow.max,
      `must be a whole number from ${CORE_SETTING_RANGES.racksPerRow.min} to ${CORE_SETTING_RANGES.racksPerRow.max}, the allowed numbers of ${CORE_SETTING_RANGES.racksPerRow.setting}`,
    ).exactOptional(),
    rackKindSlots: z
      .record(z.string(), slotCount("Rack_Slots of a Rack_Kind"), {
        error: rule("must be an object that gives a number of Rack_Slots for each Rack_Kind name"),
      })
      .exactOptional(),
  },
  { error: rule("must be an object of layout options") },
);

const rowSchema = z.strictObject(
  {
    position: position("Row in the Data_Hall"),
    availabilityZone: z
      .string({
        error: rule(
          "must be the name of an Availability_Zone, or null for a Row of no Availability_Zone",
        ),
      })
      .nullable(),
  },
  { error: rule("must be an object that lists one Row") },
);

const rackSchema = z.strictObject(
  {
    rowPosition: position("listed Row that holds the Rack"),
    position: position("Rack in its Row"),
    rackKind: nonBlankText<KindName>("must be the name of a Rack_Kind"),
  },
  { error: rule("must be an object that lists one Rack") },
);

const entrySchema = z.strictObject(
  {
    providerId: nonBlankText<string>("must be the identifier of an entity"),
    equipmentKind: nonBlankText<KindName>("must be the name of an Equipment_Kind"),
    rowPosition: position("Row of the entry's Rack"),
    rackPosition: position("entry's Rack in its Row"),
    firstSlot: position("first Rack_Slot of the entity's Equipment"),
  },
  { error: rule("must be an object that places the Equipment of one entity") },
);

/**
 * The strict schema of a Layout_Definition file; its output is the contract `LayoutDefinition`.
 * Every object rejects fields the schema does not name.
 */
export const layoutDefinitionFileSchema = z.strictObject(
  {
    connectionId: nonBlankText<ConnectionId>(
      "must be the identifier of the Cloud_Connection of the Data_Hall",
    ),
    regionName: nonBlankText<string>("must be the name of the Region of the Data_Hall"),
    options: optionsSchema.exactOptional(),
    rows: z.array(rowSchema, { error: rule("must be a list of Rows") }),
    racks: z.array(rackSchema, { error: rule("must be a list of Racks") }),
    entries: z.array(entrySchema, { error: rule("must be a list of entries") }),
  },
  { error: rule("must be a JSON object that holds one Layout_Definition") },
);

/** The published "Rackwalk layout schema" (Req 3.3, 3.9). */
export const RACKWALK_LAYOUT_SCHEMA = z.toJSONSchema(layoutDefinitionFileSchema);

// The schema's output is the contract type, so the Layout_Mapper reads the parsed object as it is.
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
const outputIsLayoutDefinition: z.ZodType<LayoutDefinition> = layoutDefinitionFileSchema;
// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
const optionsAreLayoutOptions: z.ZodType<Partial<LayoutOptions>> = optionsSchema;

// ---------------------------------------------------------------------------------------------
// Layout_Parser
// ---------------------------------------------------------------------------------------------

type Path = (string | number)[];

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** A field path as text: `entries[3].equipmentKind`, `options.rackKindSlots["My rack"]`. */
function pathText(path: Path): string {
  let text = "";
  for (const part of path) {
    if (typeof part === "number") {
      text += `[${part}]`;
    } else if (IDENTIFIER.test(part)) {
      text += text === "" ? part : `.${part}`;
    } else {
      text += `[${JSON.stringify(part)}]`;
    }
  }
  return text;
}

function subject(path: Path): string {
  return path.length === 0 ? "The file" : `The field ${pathText(path)}`;
}

function notWellFormed(text: string, offset: number, reason: string): LayoutFileError {
  const { line, column } = lineAndColumn(text, offset);
  return {
    reason: `The file is not well-formed JSON at line ${line}, column ${column}: ${reason}`,
    line,
    column,
  };
}

/** The JSON value of the file, comments tolerated, or the place and reason of the fault (Req 3.2). */
function readJson(
  text: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false; error: LayoutFileError } {
  const stripped = stripJsonComments(text);
  if (!stripped.ok) {
    return {
      ok: false,
      error: notWellFormed(text, stripped.offset, "the comment that starts there does not end"),
    };
  }
  try {
    return { ok: true, value: JSON.parse(stripped.text) as unknown };
  } catch {
    // The parser's message is not used: it can quote the file, and it often gives no position.
    const offset = jsonErrorOffset(stripped.text);
    const reason =
      offset >= stripped.text.length
        ? "the file ends before the JSON value does"
        : "the character there is not valid JSON at that place";
    return { ok: false, error: notWellFormed(stripped.text, offset, reason) };
  }
}

const HEADER_FIELDS = [
  ["connectionId", "the Cloud_Connection identifier"],
  ["regionName", "the Region name"],
] as const;

/** The header fields that the file lacks or leaves blank (Req 3.18). */
function missingHeaderFields(value: unknown): (typeof HEADER_FIELDS)[number][] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return [];
  }
  const record = value as Record<string, unknown>;
  return HEADER_FIELDS.filter(([field]) => {
    const given = Object.hasOwn(record, field) ? record[field] : undefined;
    return (
      given === undefined || given === null || (typeof given === "string" && !/\S/.test(given))
    );
  });
}

function issueError(issue: z.core.$ZodIssue): LayoutFileError {
  const path: Path = issue.path.map((part) => (typeof part === "symbol" ? String(part) : part));
  if (issue.code === "unrecognized_keys") {
    const keys = issue.keys.map((key) => JSON.stringify(key)).join(", ");
    const noun = issue.keys.length === 1 ? "field" : "fields";
    return {
      reason: `${subject(path)} has the unknown ${noun} ${keys}, which the Rackwalk layout schema does not allow`,
      path,
    };
  }
  return { reason: `${subject(path)} ${issue.message}`, path };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function ownField(record: Record<string, unknown> | undefined, field: string): unknown {
  return record !== undefined && Object.hasOwn(record, field) ? record[field] : undefined;
}

/**
 * The Equipment_Kinds and Rack_Kinds that the file names and no enabled declaration declares
 * (Req 3.22). It reads the JSON value rather than the parsed definition, so a file with schema
 * errors elsewhere still gets these errors; a value that is no string is left to the schema.
 */
function undeclaredKinds(value: unknown, declared: DeclaredLayoutKinds): LayoutFileError[] {
  const equipmentKinds = new Set<string>(declared.equipmentKinds);
  const rackKinds = new Set<string>(declared.rackKinds);
  const errors: LayoutFileError[] = [];
  const check = (path: Path, given: unknown, known: Set<string>, what: string) => {
    if (typeof given === "string" && /\S/.test(given) && !known.has(given)) {
      errors.push({
        reason: `${subject(path)} names the ${what} ${JSON.stringify(given)}, which no enabled Extension_Declaration declares`,
        path,
      });
    }
  };
  const file = asRecord(value);
  const slots = asRecord(ownField(asRecord(ownField(file, "options")), "rackKindSlots"));
  for (const name of Object.keys(slots ?? {})) {
    check(["options", "rackKindSlots", name], name, rackKinds, "Rack_Kind");
  }
  const list = (field: string): unknown[] => {
    const given = ownField(file, field);
    return Array.isArray(given) ? given : [];
  };
  list("racks").forEach((rack, index) => {
    check(
      ["racks", index, "rackKind"],
      ownField(asRecord(rack), "rackKind"),
      rackKinds,
      "Rack_Kind",
    );
  });
  list("entries").forEach((entry, index) => {
    check(
      ["entries", index, "equipmentKind"],
      ownField(asRecord(entry), "equipmentKind"),
      equipmentKinds,
      "Equipment_Kind",
    );
  });
  return errors;
}

/**
 * The Layout_Parser: the `LayoutDefinition` of a Layout_Definition file, comments tolerated, or
 * every error of criteria 2, 3, 18, and 22 of Requirement 3 that the file has.
 *
 * @param declaredKinds The Equipment_Kinds and Rack_Kinds of the enabled Extension_Declarations.
 */
export function parseLayoutDefinitionFile(
  text: string,
  declaredKinds: DeclaredLayoutKinds,
): LayoutParseResult {
  const json = readJson(text);
  if (!json.ok) {
    return { ok: false, errors: [json.error] };
  }
  const missing = missingHeaderFields(json.value);
  const missingErrors: LayoutFileError[] = missing.map(([field, what]) => ({
    reason: `The file lacks ${what} of the Data_Hall to which the Layout_Definition applies, the field ${field}`,
    path: [field],
  }));
  const parsed = layoutDefinitionFileSchema.safeParse(json.value);
  const missingFields = new Set<PropertyKey>(missing.map(([field]) => field));
  const schemaErrors = parsed.success
    ? []
    : parsed.error.issues
        .filter(
          (issue) => !(issue.path.length === 1 && missingFields.has(issue.path[0] as PropertyKey)),
        )
        .map(issueError);
  const errors = [...missingErrors, ...schemaErrors, ...undeclaredKinds(json.value, declaredKinds)];
  return parsed.success && errors.length === 0
    ? { ok: true, definition: parsed.data }
    : { ok: false, errors };
}

// ---------------------------------------------------------------------------------------------
// Layout_Printer
// ---------------------------------------------------------------------------------------------

function printOptions(options: Partial<LayoutOptions>): Partial<LayoutOptions> {
  return {
    ...(options.hostSlotsPerRack === undefined
      ? {}
      : { hostSlotsPerRack: options.hostSlotsPerRack }),
    ...(options.vmSlotsPerRack === undefined ? {} : { vmSlotsPerRack: options.vmSlotsPerRack }),
    ...(options.racksPerRow === undefined ? {} : { racksPerRow: options.racksPerRow }),
    ...(options.rackKindSlots === undefined
      ? {}
      : { rackKindSlots: Object.fromEntries(Object.entries(options.rackKindSlots)) }),
  };
}

/**
 * The Layout_Printer: the Layout_Definition file of a `LayoutDefinition`, conforming to the
 * Rackwalk layout schema (Req 3.9). It writes exactly the fields that the schema accepts, and the
 * Rows, Racks, and entries in their given order.
 */
export function printLayoutDefinitionFile(definition: LayoutDefinition): string {
  const file: LayoutDefinition = {
    connectionId: definition.connectionId,
    regionName: definition.regionName,
    ...(definition.options === undefined ? {} : { options: printOptions(definition.options) }),
    rows: definition.rows.map(({ position, availabilityZone }) => ({ position, availabilityZone })),
    racks: definition.racks.map(({ rowPosition, position, rackKind }) => ({
      rowPosition,
      position,
      rackKind,
    })),
    entries: definition.entries.map(
      ({ providerId, equipmentKind, rowPosition, rackPosition, firstSlot }) => ({
        providerId,
        equipmentKind,
        rowPosition,
        rackPosition,
        firstSlot,
      }),
    ),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}
