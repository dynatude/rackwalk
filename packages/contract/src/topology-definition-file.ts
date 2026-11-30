// The Topology_Parser and the Topology_Printer (administration design, "Topology_Parser and
// Topology_Printer", "Topology_Definition file"). Pure functions, no I/O.
//
// A Topology_Definition file names the Data_Hall it applies to (a Cloud_Connection identifier and a
// Region name) and lists four kinds of entries: entities, Components, Links, and memberships
// (Req 5.2). The schema is built from the enabled Extension_Declarations' `topologyEntries`: each
// listed kind accepts the fixed fields of Req 5.2 and the declared fields that the entry lists, with
// the `valueType` that the kind's field declaration gives and, where the declaration names one, in
// its `textForm` (network-topology Req 10.11). `rackwalkTopologySchema` turns the same
// Zod schema into the published "Rackwalk topology schema" (Req 5.16).
//
// The parser reports the errors of the file's own content (Req 5.3 to 5.6, 5.8). The duplicate-key
// check (Req 5.7) needs the backend's key derivation and the reference check (Req 5.9) needs the
// reported Inventory, so both are `checkTopologyKeys` and `checkTopologyReferences` of the backend's
// `administration/records.ts`.
//
// No error quotes the file, apart from the names that the criteria ask for: an unknown field, the
// name of an undeclared kind, and the entity and Region of Req 5.8.
import { z } from "zod";
import type { TopologyItem } from "./adapter.js";
import type { AdminUploadError } from "./admin.js";
import type { ExtensionDeclaration, FieldDecl, FieldValueType } from "./extension.js";
import type { FieldValues } from "./inventory.js";
import type { ExpectTrue, IsJson } from "./json.js";
import { jsonErrorOffset, lineAndColumn, stripJsonComments } from "./json-text.js";
import type { ConnectionId, KindName, ProviderId } from "./keys.js";
import { TEXT_FORM_DESCRIPTIONS, TEXT_FORM_PATTERNS, type TextForm } from "./text-forms.js";

// ---------------------------------------------------------------------------------------------
// The Topology_Definition file
// ---------------------------------------------------------------------------------------------

/** An entity that a Topology_Definition adds, such as a Switch (Req 5.2). */
export interface TopologyEntityEntry {
  /** An entity kind that an enabled declaration lists as a Topology_Definition entry. */
  kind: KindName;
  /** The provider identifier of the entity. */
  id: ProviderId;
  name: string;
  /** The Region of the entity; the Region that the file names (Req 5.8). */
  region: string;
  /**
   * For a kind that an Equipment_Kind represents, and only for one: the Availability_Zone, or
   * "none" for an entity that belongs to no single Availability_Zone.
   */
  availabilityZone?: string;
  /** The declared fields that the entry gives, by field name. */
  fields?: FieldValues;
}

/** A Component that a Topology_Definition adds, such as a Network_Port (Req 5.2). */
export interface TopologyComponentEntry {
  kind: KindName;
  id: ProviderId;
  name: string;
  /** The provider identifier of the entity that the Component belongs to. */
  entityId: ProviderId;
  fields?: FieldValues;
}

/** A Link that a Topology_Definition adds, such as a Network_Cable (Req 5.2). */
export interface TopologyLinkEntry {
  kind: KindName;
  id: ProviderId;
  /** The provider identifiers of the two Components that the Link connects. */
  componentIds: [ProviderId, ProviderId];
  fields?: FieldValues;
}

/** A membership that a Topology_Definition adds (Req 5.2). */
export interface TopologyMembershipEntry {
  /** A membership Association_Kind that an enabled declaration lists as a Topology_Definition entry. */
  associationKind: KindName;
  /** The provider identifier of the member; an Equipment item is given by its entity. */
  memberId: ProviderId;
  /** The provider identifier of the Group_Entity. */
  groupEntityId: ProviderId;
}

/** A parsed Topology_Definition file ("Topology_Definition file"). */
export interface TopologyDefinitionFile {
  /** The Cloud_Connection of the Data_Hall to which the Topology_Definition applies (Req 5.5). */
  connectionId: ConnectionId;
  /** The Region of that Data_Hall (Req 5.5, 5.8). */
  regionName: string;
  entities: TopologyEntityEntry[];
  components: TopologyComponentEntry[];
  links: TopologyLinkEntry[];
  memberships: TopologyMembershipEntry[];
}

/**
 * The parts of the enabled Extension_Declarations that the Topology_Parser reads: the kinds, to
 * tell an undeclared kind from one that no declaration lists, and the Topology_Definition entries.
 */
export type TopologyDeclarationView = Pick<
  ExtensionDeclaration,
  | "entityKinds"
  | "equipmentKinds"
  | "rackKinds"
  | "componentKinds"
  | "linkKinds"
  | "associationKinds"
  | "topologyEntries"
>;

/** One error of a Topology_Definition file, from the Topology_Parser or the backend's file checks. */
export type TopologyFileError = AdminUploadError;

export type TopologyParseResult =
  | { readonly ok: true; readonly definition: TopologyDefinitionFile }
  | { readonly ok: false; readonly errors: TopologyFileError[] };

// ---------------------------------------------------------------------------------------------
// The kinds that the enabled declarations list
// ---------------------------------------------------------------------------------------------

type EntryList = "entities" | "components" | "links" | "memberships";

const ENTRY_LISTS: readonly EntryList[] = ["entities", "components", "links", "memberships"];

/** The field of an entry that names its kind. */
const KIND_FIELD: Record<EntryList, "kind" | "associationKind"> = {
  entities: "kind",
  components: "kind",
  links: "kind",
  memberships: "associationKind",
};

/** What the kinds of the entries in each list are, for the error messages. */
const KIND_NOUN: Record<EntryList, string> = {
  entities: "entity kind",
  components: "Component_Kind",
  links: "Link_Kind",
  memberships: "membership Association_Kind",
};

interface ListedField {
  readonly name: string;
  readonly valueType: FieldValueType;
  readonly required: boolean;
  /** The text form of the field's declaration, which every value of the field is checked against. */
  readonly textForm?: TextForm;
}

/** The parts of a field declaration that the Topology_Parser checks a value against. */
type FieldCheck = Pick<FieldDecl, "valueType" | "textForm">;

interface ListedKind {
  readonly list: EntryList;
  readonly kind: KindName;
  readonly fields: readonly ListedField[];
  /** For an entity kind: whether an Equipment_Kind represents it. */
  readonly hasEquipment: boolean;
}

interface KindIndex {
  /** Every kind name that an enabled declaration declares, of any category. */
  readonly declared: ReadonlySet<string>;
  /** The kinds listed as Topology_Definition entries, by name, in declaration order. */
  readonly listed: ReadonlyMap<string, ListedKind>;
}

function indexKinds(declarations: readonly TopologyDeclarationView[]): KindIndex {
  const declared = new Set<string>();
  const categories = new Map<string, EntryList>();
  const fieldTypes = new Map<string, Map<string, FieldCheck>>();
  const withEquipment = new Set<string>();
  const addFields = (kind: string, fields: readonly FieldDecl[]) =>
    fieldTypes.set(kind, new Map(fields.map((field) => [field.name, field])));
  for (const declaration of declarations) {
    for (const kind of declaration.entityKinds) {
      declared.add(kind.name);
      categories.set(kind.name, "entities");
      addFields(kind.name, kind.fields);
    }
    for (const kind of declaration.equipmentKinds) {
      declared.add(kind.name);
      withEquipment.add(kind.entityKind);
    }
    for (const kind of declaration.rackKinds) {
      declared.add(kind.name);
    }
    for (const kind of declaration.componentKinds) {
      declared.add(kind.name);
      categories.set(kind.name, "components");
      addFields(kind.name, kind.fields);
    }
    for (const kind of declaration.linkKinds) {
      declared.add(kind.name);
      categories.set(kind.name, "links");
      addFields(kind.name, kind.fields);
    }
    for (const kind of declaration.associationKinds) {
      declared.add(kind.name);
      if (kind.membershipGroupEntityKind !== undefined) {
        categories.set(kind.name, "memberships");
      }
    }
  }
  const listed = new Map<string, ListedKind>();
  for (const declaration of declarations) {
    for (const entry of declaration.topologyEntries) {
      const list = categories.get(entry.kind);
      if (list === undefined || listed.has(entry.kind)) {
        // A pair Association_Kind, a kind of no declaration, or a second listing: no entry takes it.
        continue;
      }
      const types = fieldTypes.get(entry.kind);
      const fields: ListedField[] = [];
      if (list !== "memberships") {
        for (const field of entry.fields) {
          const check = types?.get(field.name);
          // A listed field that the kind does not declare cannot be given: no type to check.
          if (check !== undefined && !fields.some(({ name }) => name === field.name)) {
            fields.push({
              name: field.name,
              valueType: check.valueType,
              required: field.required === true,
              ...(check.textForm === undefined ? {} : { textForm: check.textForm }),
            });
          }
        }
      }
      listed.set(entry.kind, {
        list,
        kind: entry.kind,
        fields,
        hasEquipment: withEquipment.has(entry.kind),
      });
    }
  }
  return { declared, listed };
}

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

const identifier = (what: string) => nonBlankText<ProviderId>(`must be the identifier of ${what}`);

const SCALAR_TEXT: Record<"string" | "number" | "boolean", string> = {
  string: "a string",
  number: "a number",
  boolean: "true or false",
};

function scalarSchema(type: "string" | "number" | "boolean", error: z.core.$ZodErrorMap) {
  switch (type) {
    case "string":
      return z.string({ error });
    case "number":
      return z.number({ error });
    case "boolean":
      return z.boolean({ error });
  }
}

/**
 * The schema of one scalar value, held to the field's text form where the declaration gives one
 * and the value is a string (network-topology Req 10.11). The text form becomes the `pattern` of
 * the published topology schema.
 */
function valueSchema(
  type: "string" | "number" | "boolean",
  textForm: TextForm | undefined,
  error: z.core.$ZodErrorMap,
  formText: string,
): z.ZodType {
  if (type !== "string" || textForm === undefined) {
    return scalarSchema(type, error);
  }
  return z.string({ error }).regex(TEXT_FORM_PATTERNS[textForm], { error: rule(formText) });
}

/** The rule text of a value that is a string but not in the field's text form. */
function textFormRule(textForm: TextForm | undefined, values: string): string {
  return textForm === undefined
    ? ""
    : `must be ${TEXT_FORM_DESCRIPTIONS[textForm]}, the text form ${textForm} that the Extension_Declaration declares for ${values}`;
}

/** The schema of one declared field's value, by the `valueType` of its declaration (Req 5.4). */
function fieldValueSchema(field: ListedField): z.ZodType {
  const requirement = field.required ? "; every entry of the kind gives it" : "";
  switch (field.valueType) {
    case "string":
    case "number":
    case "boolean": {
      const text = `must be ${SCALAR_TEXT[field.valueType]}, the type that the Extension_Declaration declares for the field${requirement}`;
      const formText = textFormRule(field.textForm, "the field");
      const schema = valueSchema(field.valueType, field.textForm, rule(text), formText);
      return field.required ? schema : schema.exactOptional();
    }
    case "string-list":
    case "number-list":
    case "boolean-list": {
      const scalar = field.valueType.slice(0, -"-list".length) as "string" | "number" | "boolean";
      const text = `must be a list of values that are each ${SCALAR_TEXT[scalar]}, the type that the Extension_Declaration declares for the field${requirement}`;
      const itemText = `must be ${SCALAR_TEXT[scalar]}, the type that the Extension_Declaration declares for the values of the field's list`;
      const formText = textFormRule(field.textForm, "the values of the field's list");
      const item = valueSchema(scalar, field.textForm, rule(itemText), formText);
      const schema = z.array(item, { error: rule(text) });
      return field.required ? schema : schema.exactOptional();
    }
  }
}

/** The `fields` object of an entry of a listed kind: exactly the fields that the entry lists. */
function fieldsSchema(listed: ListedKind): z.ZodType {
  const shape: Record<string, z.ZodType> = {};
  for (const field of listed.fields) {
    shape[field.name] = fieldValueSchema(field);
  }
  const schema = z.strictObject(shape, {
    error: rule(
      "must be an object that gives the declared fields of the entry's kind that a Topology_Definition may give",
    ),
  });
  return listed.fields.some(({ required }) => required) ? schema : schema.exactOptional();
}

function kindLiteral(listed: ListedKind) {
  return z.literal(listed.kind, {
    error: rule(`must be the name of the ${KIND_NOUN[listed.list]} ${listed.kind}`),
  });
}

function entrySchema(listed: ListedKind): z.ZodObject {
  const error = rule(`must be an object that gives one entry of the kind ${listed.kind}`);
  switch (listed.list) {
    case "entities":
      return z.strictObject(
        {
          kind: kindLiteral(listed),
          id: identifier("the entity"),
          name: z.string({ error: rule("must be the name of the entity") }),
          region: z.string({ error: rule("must be the name of the Region of the entity") }),
          ...(listed.hasEquipment
            ? {
                availabilityZone: nonBlankText<string>(
                  'must be the name of the Availability_Zone of the entity, or "none" for an entity that belongs to no single Availability_Zone',
                ),
              }
            : {}),
          fields: fieldsSchema(listed),
        },
        { error },
      );
    case "components":
      return z.strictObject(
        {
          kind: kindLiteral(listed),
          id: identifier("the Component"),
          name: z.string({ error: rule("must be the name of the Component") }),
          entityId: identifier("the entity that the Component belongs to"),
          fields: fieldsSchema(listed),
        },
        { error },
      );
    case "links": {
      const end = identifier("a Component that the Link connects");
      return z.strictObject(
        {
          kind: kindLiteral(listed),
          id: identifier("the Link"),
          componentIds: z.tuple([end, end], {
            error: rule(
              "must be a list of the identifiers of the two Components that the Link connects",
            ),
          }),
          fields: fieldsSchema(listed),
        },
        { error },
      );
    }
    case "memberships":
      return z.strictObject(
        {
          associationKind: kindLiteral(listed),
          memberId: identifier("the member"),
          groupEntityId: identifier("the Group_Entity"),
        },
        { error },
      );
  }
}

/** The schema of one list of entries: a union of the listed kinds of the list, by kind field. */
function entryListSchema(list: EntryList, kinds: readonly ListedKind[]): z.ZodType {
  const listError = rule(
    `must be a list of ${list === "entities" ? "entity" : list.slice(0, -1)} entries`,
  );
  const field = KIND_FIELD[list];
  const options = kinds.filter((listed) => listed.list === list).map(entrySchema);
  const [first, ...rest] = options;
  if (first === undefined) {
    // No enabled declaration lists a kind of this list, so the list takes no entry.
    const none = z.never({
      error: rule(
        `must not be given: no enabled Extension_Declaration lists a ${KIND_NOUN[list]} as a Topology_Definition entry`,
      ),
    });
    return z.array(none, { error: listError });
  }
  const entry = z.discriminatedUnion(field, [first, ...rest], {
    error: (issue) => {
      const given =
        typeof issue.input === "object" && issue.input !== null && Object.hasOwn(issue.input, field)
          ? (issue.input as Record<string, unknown>)[field]
          : undefined;
      if (issue.code === "invalid_union" && given === undefined) {
        return `is missing: it must be the name of the entry's ${KIND_NOUN[list]}`;
      }
      return issue.code === "invalid_union"
        ? `must be the name of a ${KIND_NOUN[list]} that an enabled Extension_Declaration lists as a Topology_Definition entry`
        : `must be an object that gives one entry, with the name of its ${KIND_NOUN[list]} in ${field}`;
    },
  });
  return z.array(entry, { error: listError });
}

function buildSchema(index: KindIndex): z.ZodType<TopologyDefinitionFile> {
  const kinds = [...index.listed.values()];
  const schema = z.strictObject(
    {
      connectionId: nonBlankText<ConnectionId>(
        "must be the identifier of the Cloud_Connection of the Data_Hall",
      ),
      regionName: nonBlankText<string>("must be the name of the Region of the Data_Hall"),
      entities: entryListSchema("entities", kinds),
      components: entryListSchema("components", kinds),
      links: entryListSchema("links", kinds),
      memberships: entryListSchema("memberships", kinds),
    },
    { error: rule("must be a JSON object that holds one Topology_Definition") },
  );
  // The shape is built from the declarations, so its output type is stated, not inferred.
  return schema as unknown as z.ZodType<TopologyDefinitionFile>;
}

/**
 * The strict schema of a Topology_Definition file over the enabled Extension_Declarations
 * (Req 5.2): every object rejects fields the schema does not name, and each entry's `fields`
 * object takes exactly the declared fields that the declaration lists for the entry's kind.
 */
export function topologyDefinitionFileSchema(
  declarations: readonly TopologyDeclarationView[],
): z.ZodType<TopologyDefinitionFile> {
  return buildSchema(indexKinds(declarations));
}

/** The published "Rackwalk topology schema" over the enabled Extension_Declarations (Req 5.16). */
export function rackwalkTopologySchema(declarations: readonly TopologyDeclarationView[]) {
  return z.toJSONSchema(topologyDefinitionFileSchema(declarations));
}

// ---------------------------------------------------------------------------------------------
// Topology_Parser
// ---------------------------------------------------------------------------------------------

type Path = (string | number)[];

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

/** A field path as text: `entities[3].fields.model`, `links[0].fields["length m"]`. */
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

function notWellFormed(text: string, offset: number, reason: string): TopologyFileError {
  const { line, column } = lineAndColumn(text, offset);
  return {
    reason: `The file is not well-formed JSON at line ${line}, column ${column}: ${reason}`,
    line,
    column,
  };
}

/** The JSON value of the file, comments tolerated, or the place and reason of the fault (Req 5.3). */
function readJson(
  text: string,
):
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; error: TopologyFileError } {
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function ownField(record: Record<string, unknown> | undefined, field: string): unknown {
  return record !== undefined && Object.hasOwn(record, field) ? record[field] : undefined;
}

function isNonBlank(value: unknown): value is string {
  return typeof value === "string" && /\S/.test(value);
}

const HEADER_FIELDS = [
  ["connectionId", "the Cloud_Connection identifier"],
  ["regionName", "the Region name"],
] as const;

/** The header fields that the file lacks or leaves blank (Req 5.5). */
function missingHeaderFields(value: unknown): (typeof HEADER_FIELDS)[number][] {
  const record = asRecord(value);
  if (record === undefined) {
    return [];
  }
  return HEADER_FIELDS.filter(([field]) => {
    const given = ownField(record, field);
    return (
      given === undefined || given === null || (typeof given === "string" && !/\S/.test(given))
    );
  });
}

function issueError(issue: z.core.$ZodIssue): TopologyFileError {
  const path: Path = issue.path.map((part) => (typeof part === "symbol" ? String(part) : part));
  if (issue.code === "unrecognized_keys") {
    const keys = issue.keys.map((key) => JSON.stringify(key)).join(", ");
    const noun = issue.keys.length === 1 ? "field" : "fields";
    const rejectedBy =
      path.at(-1) === "fields"
        ? "which the Extension_Declaration of the entry's kind does not declare as a field that a Topology_Definition may give"
        : "which the Rackwalk topology schema does not allow";
    return { reason: `${subject(path)} has the unknown ${noun} ${keys}, ${rejectedBy}`, path };
  }
  return { reason: `${subject(path)} ${issue.message}`, path };
}

function entriesOf(file: Record<string, unknown> | undefined, list: EntryList): unknown[] {
  const given = ownField(file, list);
  return Array.isArray(given) ? given : [];
}

/**
 * The entries whose kind is undeclared, listed by no declaration, or listed for another list
 * (Req 5.6), each with the path of its kind field. It reads the JSON value rather than the parsed
 * file, so a file with schema errors elsewhere still gets these errors; a kind that is no string
 * is left to the schema.
 */
function kindErrors(value: unknown, index: KindIndex): TopologyFileError[] {
  const file = asRecord(value);
  const errors: TopologyFileError[] = [];
  for (const list of ENTRY_LISTS) {
    const field = KIND_FIELD[list];
    entriesOf(file, list).forEach((entry, position) => {
      const given = ownField(asRecord(entry), field);
      if (!isNonBlank(given)) {
        return;
      }
      const path: Path = [list, position, field];
      const name = JSON.stringify(given);
      const listed = index.listed.get(given);
      if (!index.declared.has(given)) {
        errors.push({
          reason: `${subject(path)} names the kind ${name}, which no enabled Extension_Declaration declares`,
          path,
        });
      } else if (listed === undefined) {
        errors.push({
          reason: `${subject(path)} names the kind ${name}, which no enabled Extension_Declaration lists as a Topology_Definition entry`,
          path,
        });
      } else if (listed.list !== list) {
        errors.push({
          reason: `${subject(path)} names the ${KIND_NOUN[listed.list]} ${name}, whose entries belong in the list ${listed.list}, not in the list ${list}`,
          path,
        });
      }
    });
  }
  return errors;
}

/** The entities whose Region is not the Region that the file names (Req 5.8). */
function regionErrors(value: unknown): TopologyFileError[] {
  const file = asRecord(value);
  const regionName = ownField(file, "regionName");
  if (!isNonBlank(regionName)) {
    return [];
  }
  const errors: TopologyFileError[] = [];
  entriesOf(file, "entities").forEach((entry, position) => {
    const record = asRecord(entry);
    const region = ownField(record, "region");
    if (typeof region !== "string" || region === regionName) {
      return;
    }
    const id = ownField(record, "id");
    const entity = isNonBlank(id) ? `The entity ${JSON.stringify(id)}` : "The entity";
    const path: Path = ["entities", position, "region"];
    errors.push({
      reason: `${entity} at ${pathText(["entities", position])} has the Region ${JSON.stringify(region)}, which is not the Region ${JSON.stringify(regionName)} that the Topology_Definition names`,
      path,
    });
  });
  return errors;
}

function startsWith(path: readonly PropertyKey[], prefix: readonly PropertyKey[]): boolean {
  return prefix.every((part, at) => path[at] === part);
}

/**
 * The Topology_Parser: the `TopologyDefinitionFile` of a Topology_Definition file, comments
 * tolerated, or every error of criteria 3 to 6 and 8 of Requirement 5 that the file has.
 *
 * @param declarations The enabled Extension_Declarations.
 */
export function parseTopologyDefinitionFile(
  text: string,
  declarations: readonly TopologyDeclarationView[],
): TopologyParseResult {
  const json = readJson(text);
  if (!json.ok) {
    return { ok: false, errors: [json.error] };
  }
  const index = indexKinds(declarations);
  const missing = missingHeaderFields(json.value);
  const missingErrors: TopologyFileError[] = missing.map(([field, what]) => ({
    reason: `The file lacks ${what} of the Data_Hall to which the Topology_Definition applies, the field ${field}`,
    path: [field],
  }));
  const kinds = kindErrors(json.value, index);
  // An entry whose kind is wrong gets the kind error only, not the errors of a schema it does not
  // follow; a missing header field gets the missing-field error only.
  const covered: PropertyKey[][] = [
    ...missing.map(([field]): PropertyKey[] => [field]),
    ...kinds.map(({ path }) => (path ?? []).slice(0, 2)),
  ];
  const parsed = buildSchema(index).safeParse(json.value);
  const schemaErrors = parsed.success
    ? []
    : parsed.error.issues
        .filter((issue) => !covered.some((prefix) => startsWith(issue.path, prefix)))
        .map(issueError);
  const errors = [...missingErrors, ...schemaErrors, ...kinds, ...regionErrors(json.value)];
  return parsed.success && errors.length === 0
    ? { ok: true, definition: parsed.data }
    : { ok: false, errors };
}

// ---------------------------------------------------------------------------------------------
// Topology_Printer
// ---------------------------------------------------------------------------------------------

function copyFields(fields: FieldValues | undefined): { fields?: FieldValues } {
  return fields === undefined
    ? {}
    : {
        fields: Object.fromEntries(
          Object.entries(fields).map(([name, value]) => [
            name,
            Array.isArray(value) ? [...value] : value,
          ]),
        ),
      };
}

/**
 * The Topology_Printer: the Topology_Definition file of a `TopologyDefinitionFile`, conforming to
 * the Rackwalk topology schema (Req 5.16). It writes exactly the fields that the schema accepts,
 * and the entries in their given order.
 */
export function printTopologyDefinitionFile(file: TopologyDefinitionFile): string {
  const printed: TopologyDefinitionFile = {
    connectionId: file.connectionId,
    regionName: file.regionName,
    entities: file.entities.map((entry) => ({
      kind: entry.kind,
      id: entry.id,
      name: entry.name,
      region: entry.region,
      ...(entry.availabilityZone === undefined ? {} : { availabilityZone: entry.availabilityZone }),
      ...copyFields(entry.fields),
    })),
    components: file.components.map((entry) => ({
      kind: entry.kind,
      id: entry.id,
      name: entry.name,
      entityId: entry.entityId,
      ...copyFields(entry.fields),
    })),
    links: file.links.map((entry) => ({
      kind: entry.kind,
      id: entry.id,
      componentIds: [entry.componentIds[0], entry.componentIds[1]],
      ...copyFields(entry.fields),
    })),
    memberships: file.memberships.map(({ associationKind, memberId, groupEntityId }) => ({
      associationKind,
      memberId,
      groupEntityId,
    })),
  };
  return `${JSON.stringify(printed, null, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------
// The items that the Inventory_Service merges
// ---------------------------------------------------------------------------------------------

/**
 * The contract `TopologyItem`s of a Topology_Definition (Req 5.12), in the raw shape that a
 * Cloud_Adapter reports: entities, then Components, Links, and memberships, each in file order. A
 * Topology_Definition gives no Health_Signals, so each item has none.
 */
export function toTopologyItems(file: TopologyDefinitionFile): TopologyItem[] {
  return [
    ...file.entities.map(
      (entry): TopologyItem => ({
        category: "entity",
        providerId: entry.id,
        kind: entry.kind,
        name: entry.name,
        region: entry.region,
        ...(entry.availabilityZone === undefined
          ? {}
          : { availabilityZone: entry.availabilityZone }),
        healthSignals: [],
        fields: copyFields(entry.fields).fields ?? {},
      }),
    ),
    ...file.components.map(
      (entry): TopologyItem => ({
        category: "component",
        providerId: entry.id,
        kind: entry.kind,
        name: entry.name,
        entityProviderId: entry.entityId,
        healthSignals: [],
        fields: copyFields(entry.fields).fields ?? {},
      }),
    ),
    ...file.links.map(
      (entry): TopologyItem => ({
        category: "link",
        providerId: entry.id,
        kind: entry.kind,
        endpoints: [entry.componentIds[0], entry.componentIds[1]],
        healthSignals: [],
        fields: copyFields(entry.fields).fields ?? {},
      }),
    ),
    ...file.memberships.map(
      (entry): TopologyItem => ({
        category: "membership",
        associationKind: entry.associationKind,
        memberProviderId: entry.memberId,
        groupEntityProviderId: entry.groupEntityId,
      }),
    ),
  ];
}

// biome-ignore lint/correctness/noUnusedVariables: compile-time check, read by tsc only.
type TopologyDefinitionFileIsJson = ExpectTrue<IsJson<TopologyDefinitionFile>>;
