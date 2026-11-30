import { describe, expect, it } from "vitest";
import type { FieldDecl } from "./extension.js";
import type { FeatureId, KindName } from "./keys.js";
import { TEXT_FORM_PATTERNS } from "./text-forms.js";
import {
  parseTopologyDefinitionFile,
  rackwalkTopologySchema,
  type TopologyDeclarationView,
  type TopologyFileError,
} from "./topology-definition-file.js";

const kind = (name: string) => name as KindName;

const SWITCH_FIELDS: FieldDecl[] = [
  { name: "model", label: "Model", valueType: "string" },
  { name: "serial", label: "Serial", valueType: "string" },
];

/**
 * A declaration with one kind of each entry list: Switch (an entity kind with Equipment), Segment
 * (a group entity kind), Port, Cable, and Segment_Membership; Hidden, an entity kind that no
 * Topology_Definition entry lists; and Dependency, a pair Association_Kind.
 */
const DECLARATION: TopologyDeclarationView = {
  entityKinds: [
    { name: kind("Switch"), fields: SWITCH_FIELDS, healthSignals: [] },
    {
      name: kind("Segment"),
      fields: [{ name: "number", label: "Number", valueType: "number" }],
      healthSignals: [],
    },
    { name: kind("Hidden"), fields: [], healthSignals: [] },
  ],
  equipmentKinds: [
    {
      name: kind("Switch_Unit"),
      entityKind: kind("Switch"),
      height: 1,
      rackKinds: [kind("Switch_Rack")],
      appearanceId: "switch",
    },
  ],
  rackKinds: [
    {
      name: kind("Switch_Rack"),
      declaredSlotCount: 40,
      equipmentKinds: [kind("Switch_Unit")],
      overviewAppearanceId: "switch-rack",
    },
  ],
  componentKinds: [
    {
      name: kind("Port"),
      equipmentKinds: [kind("Switch_Unit")],
      panelFace: "rear",
      countsTowardEquipment: true,
      fields: [
        { name: "mac", label: "MAC", valueType: "string" },
        { name: "speeds", label: "Speeds", valueType: "number-list" },
      ],
      healthSignals: [],
      appearanceId: "port",
    },
  ],
  linkKinds: [
    {
      name: kind("Cable"),
      componentKinds: [kind("Port")],
      route: "overhead-trays",
      fields: [{ name: "lengthMeters", label: "Length", valueType: "number" }],
      healthSignals: [],
      appearanceId: "cable",
    },
  ],
  associationKinds: [
    {
      name: kind("Segment_Membership"),
      membershipGroupEntityKind: kind("Segment"),
      memberKinds: [kind("Port")],
    },
    {
      name: kind("Dependency"),
      holderKinds: [kind("Switch_Unit")],
      otherEndKinds: [kind("Port")],
      feature: "dependencies" as FeatureId,
    },
  ],
  topologyEntries: [
    { kind: kind("Switch"), fields: [{ name: "model" }, { name: "serial", required: true }] },
    { kind: kind("Segment"), fields: [] },
    { kind: kind("Port"), fields: [{ name: "mac", required: true }, { name: "speeds" }] },
    { kind: kind("Cable"), fields: [{ name: "lengthMeters" }] },
    { kind: kind("Segment_Membership"), fields: [] },
  ],
};

const DECLARATIONS = [DECLARATION];

type Json = Record<string, unknown>;

/** A valid Topology_Definition file as a JSON value, which each case changes. */
function validFile(): Json & { entities: Json[]; components: Json[]; links: Json[] } {
  return {
    connectionId: "conn-1",
    regionName: "region-a",
    entities: [
      {
        kind: "Switch",
        id: "sw-1",
        name: "Switch 1",
        region: "region-a",
        availabilityZone: "none",
        fields: { model: "X1", serial: "S-1" },
      },
      { kind: "Segment", id: "seg-1", name: "Segment 1", region: "region-a" },
    ],
    components: [
      {
        kind: "Port",
        id: "p-1",
        name: "Port 1",
        entityId: "sw-1",
        fields: { mac: "02:00:00:00:00:01", speeds: [1, 10] },
      },
      { kind: "Port", id: "p-2", name: "Port 2", entityId: "sw-1", fields: { mac: "m-2" } },
    ],
    links: [{ kind: "Cable", id: "c-1", componentIds: ["p-1", "p-2"] }],
    memberships: [
      { associationKind: "Segment_Membership", memberId: "p-1", groupEntityId: "seg-1" },
    ],
  };
}

function errorsOf(text: string, declarations = DECLARATIONS): TopologyFileError[] {
  const result = parseTopologyDefinitionFile(text, declarations);
  if (result.ok) {
    throw new Error("expected the Topology_Parser to reject the file");
  }
  return result.errors;
}

function errorsOfValue(value: unknown, declarations = DECLARATIONS): TopologyFileError[] {
  return errorsOf(JSON.stringify(value, null, 2), declarations);
}

/** The first entity of a file, typed for changes. */
function firstEntity(file: ReturnType<typeof validFile>): Json {
  return file.entities[0] as Json;
}

describe("parseTopologyDefinitionFile", () => {
  it("accepts a valid file with comments and returns the TopologyDefinitionFile", () => {
    const text = `// topology\n${JSON.stringify(validFile(), null, 2)}`;
    expect(parseTopologyDefinitionFile(text, DECLARATIONS)).toEqual({
      ok: true,
      definition: validFile(),
    });
  });

  it("states the line, column, and reason of a file that is not well-formed JSON (Req 5.3)", () => {
    expect(errorsOf('{\n  "connectionId": "conn-1",\n  "regionName": ]\n}')).toEqual([
      {
        reason:
          "The file is not well-formed JSON at line 3, column 17: the character there is not valid JSON at that place",
        line: 3,
        column: 17,
      },
    ]);
  });

  describe("a file that violates the schema or the field declarations (Req 5.4)", () => {
    it("states the field path and the declared type of a field value", () => {
      const file = validFile();
      firstEntity(file).fields = { serial: 5 };
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The field entities[0].fields.serial must be a string, the type that the Extension_Declaration declares for the field; every entry of the kind gives it",
          path: ["entities", 0, "fields", "serial"],
        },
      ]);
    });

    it("states the path of a list value of the wrong type", () => {
      const file = validFile();
      (file.components[0] as Json).fields = { mac: "m-1", speeds: [1, "fast"] };
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The field components[0].fields.speeds[1] must be a number, the type that the Extension_Declaration declares for the values of the field's list",
          path: ["components", 0, "fields", "speeds", 1],
        },
      ]);
    });

    it("states that a required declared field is missing", () => {
      const file = validFile();
      firstEntity(file).fields = { model: "X1" };
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The field entities[0].fields.serial is missing: it must be a string, the type that the Extension_Declaration declares for the field; every entry of the kind gives it",
          path: ["entities", 0, "fields", "serial"],
        },
      ]);
    });

    it("names a field that the declaration does not let a Topology_Definition give", () => {
      const file = validFile();
      firstEntity(file).fields = { serial: "S-1", color: "do-not-echo-this-value" };
      const errors = errorsOfValue(file);
      expect(errors).toEqual([
        {
          reason:
            'The field entities[0].fields has the unknown field "color", which the Extension_Declaration of the entry\'s kind does not declare as a field that a Topology_Definition may give',
          path: ["entities", 0, "fields"],
        },
      ]);
      expect(JSON.stringify(errors)).not.toContain("do-not-echo-this-value");
    });

    it("names a fixed field that the schema does not allow", () => {
      const file = validFile();
      (file.links[0] as Json).extra = true;
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            'The field links[0] has the unknown field "extra", which the Rackwalk topology schema does not allow',
          path: ["links", 0],
        },
      ]);
    });

    it("asks for the Availability_Zone of an entity of a kind that an Equipment_Kind represents", () => {
      const file = validFile();
      delete firstEntity(file).availabilityZone;
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            'The field entities[0].availabilityZone is missing: it must be the name of the Availability_Zone of the entity, or "none" for an entity that belongs to no single Availability_Zone',
          path: ["entities", 0, "availabilityZone"],
        },
      ]);
    });

    it("rejects an entry in a list of which no enabled declaration lists a kind", () => {
      const file = { ...validFile(), entities: [], components: [], memberships: [] };
      expect(errorsOfValue(file, [])).toEqual([
        {
          reason:
            'The field links[0].kind names the kind "Cable", which no enabled Extension_Declaration declares',
          path: ["links", 0, "kind"],
        },
      ]);
      expect(
        errorsOfValue({ ...file, links: [{ id: "c-1", componentIds: ["p-1", "p-2"] }] }, []),
      ).toEqual([
        {
          reason:
            "The field links[0] must not be given: no enabled Extension_Declaration lists a Link_Kind as a Topology_Definition entry",
          path: ["links", 0],
        },
      ]);
    });
  });

  describe("a file that lacks the Cloud_Connection identifier or the Region name (Req 5.5)", () => {
    it("states each missing field once", () => {
      const file: Json = validFile();
      delete file.connectionId;
      file.regionName = "";
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The file lacks the Cloud_Connection identifier of the Data_Hall to which the Topology_Definition applies, the field connectionId",
          path: ["connectionId"],
        },
        {
          reason:
            "The file lacks the Region name of the Data_Hall to which the Topology_Definition applies, the field regionName",
          path: ["regionName"],
        },
      ]);
    });
  });

  describe("an entry of an undeclared or unlisted kind (Req 5.6)", () => {
    it("states the field path and the name of an undeclared kind, and no schema error of the entry", () => {
      const file = validFile();
      file.entities[0] = { kind: "Toaster", id: "t-1", unknownField: 1 };
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            'The field entities[0].kind names the kind "Toaster", which no enabled Extension_Declaration declares',
          path: ["entities", 0, "kind"],
        },
      ]);
    });

    it("states the name of a declared kind that no declaration lists as an entry", () => {
      const file = validFile();
      file.entities[1] = { kind: "Hidden", id: "h-1", name: "Hidden 1", region: "region-a" };
      const pair: Json = {
        associationKind: "Dependency",
        memberId: "p-1",
        groupEntityId: "seg-1",
      };
      expect(errorsOfValue({ ...file, memberships: [pair] })).toEqual([
        {
          reason:
            'The field entities[1].kind names the kind "Hidden", which no enabled Extension_Declaration lists as a Topology_Definition entry',
          path: ["entities", 1, "kind"],
        },
        {
          reason:
            'The field memberships[0].associationKind names the kind "Dependency", which no enabled Extension_Declaration lists as a Topology_Definition entry',
          path: ["memberships", 0, "associationKind"],
        },
      ]);
    });

    it("states the list to which a kind given in another list belongs", () => {
      const file = validFile();
      file.entities[1] = { kind: "Port", id: "p-9", name: "Port 9", entityId: "sw-1" };
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            'The field entities[1].kind names the Component_Kind "Port", whose entries belong in the list components, not in the list entities',
          path: ["entities", 1, "kind"],
        },
      ]);
    });
  });

  it("names the entity and the Region of an entity outside the file's Region (Req 5.8)", () => {
    const file = validFile();
    firstEntity(file).region = "region-b";
    expect(errorsOfValue(file)).toEqual([
      {
        reason:
          'The entity "sw-1" at entities[0] has the Region "region-b", which is not the Region "region-a" that the Topology_Definition names',
        path: ["entities", 0, "region"],
      },
    ]);
  });
});

/**
 * DECLARATION with text forms on the Port fields: `mac` in the form mac-address and the list `ips`
 * in the form ip-address. The Switch fields keep no text form.
 */
const PORT_FORM_FIELDS: FieldDecl[] = [
  { name: "mac", label: "MAC", valueType: "string", textForm: "mac-address" },
  { name: "speeds", label: "Speeds", valueType: "number-list" },
  { name: "ips", label: "IP addresses", valueType: "string-list", textForm: "ip-address" },
];

const FORM_DECLARATION: TopologyDeclarationView = {
  ...DECLARATION,
  componentKinds: DECLARATION.componentKinds.map((componentKind) => ({
    ...componentKind,
    fields: PORT_FORM_FIELDS,
  })),
  topologyEntries: DECLARATION.topologyEntries.map((entry) =>
    entry.kind === kind("Port")
      ? { ...entry, fields: [{ name: "mac", required: true }, { name: "speeds" }, { name: "ips" }] }
      : entry,
  ),
};

const FORM_DECLARATIONS = [FORM_DECLARATION];

/** validFile with Port values in the declared text forms. */
function validFormFile(): ReturnType<typeof validFile> {
  const file = validFile();
  (file.components[0] as Json).fields = {
    mac: "02:00:00:00:00:01",
    speeds: [1, 10],
    ips: ["192.0.2.1", "2001:db8::1", "::ffff:192.0.2.1"],
  };
  (file.components[1] as Json).fields = { mac: "02:00:00:00:00:02" };
  return file;
}

describe("parseTopologyDefinitionFile: fields with a text form (network-topology Req 10.11)", () => {
  const MAC_RULE =
    "must be a MAC address of six two-digit lowercase hexadecimal numbers separated by colons, the text form mac-address that the Extension_Declaration declares for the field";
  const IP_LIST_RULE =
    "must be an IPv4 address in dotted-decimal notation without leading zeros or an IPv6 address in the text form of RFC 5952, the text form ip-address that the Extension_Declaration declares for the values of the field's list";

  it("accepts values in the declared text forms", () => {
    const text = JSON.stringify(validFormFile());
    expect(parseTopologyDefinitionFile(text, FORM_DECLARATIONS)).toEqual({
      ok: true,
      definition: validFormFile(),
    });
  });

  it.each([
    ["uppercase", "02:00:00:00:00:0A"],
    ["dashes", "02-00-00-00-00-02"],
    ["a missing octet", "02:00:00:00:00"],
  ])("rejects a malformed MAC address (%s) and names the field", (_, mac) => {
    const file = validFormFile();
    (file.components[1] as Json).fields = { mac };
    const errors = errorsOfValue(file, FORM_DECLARATIONS);
    expect(errors).toEqual([
      {
        reason: `The field components[1].fields.mac ${MAC_RULE}`,
        path: ["components", 1, "fields", "mac"],
      },
    ]);
    expect(JSON.stringify(errors)).not.toContain(mac);
  });

  it("rejects one malformed value of a list and names its place in the list", () => {
    const file = validFormFile();
    (file.components[0] as Json).fields = {
      mac: "02:00:00:00:00:01",
      ips: ["192.0.2.1", "192.0.2.01", "2001:db8::1"],
    };
    expect(errorsOfValue(file, FORM_DECLARATIONS)).toEqual([
      {
        reason: `The field components[0].fields.ips[1] ${IP_LIST_RULE}`,
        path: ["components", 0, "fields", "ips", 1],
      },
    ]);
  });

  it("still states the declared type of a value that is no string", () => {
    const file = validFormFile();
    (file.components[0] as Json).fields = { mac: "02:00:00:00:00:01", ips: [7] };
    expect(errorsOfValue(file, FORM_DECLARATIONS)).toEqual([
      {
        reason:
          "The field components[0].fields.ips[0] must be a string, the type that the Extension_Declaration declares for the values of the field's list",
        path: ["components", 0, "fields", "ips", 0],
      },
    ]);
  });

  it("leaves a field without a text form unchanged", () => {
    const file = validFormFile();
    firstEntity(file).fields = { model: "0A-1B", serial: "192.0.2.01" };
    expect(parseTopologyDefinitionFile(JSON.stringify(file), FORM_DECLARATIONS)).toEqual({
      ok: true,
      definition: file,
    });
    firstEntity(file).fields = { serial: 5 };
    expect(errorsOfValue(file, FORM_DECLARATIONS)).toEqual([
      {
        reason:
          "The field entities[0].fields.serial must be a string, the type that the Extension_Declaration declares for the field; every entry of the kind gives it",
        path: ["entities", 0, "fields", "serial"],
      },
    ]);
    // Without a text form on the Port fields, any string is a MAC value.
    expect(parseTopologyDefinitionFile(JSON.stringify(validFile()), DECLARATIONS).ok).toBe(true);
  });

  it("publishes each text form as the pattern of the field's values", () => {
    const published = JSON.stringify(rackwalkTopologySchema(FORM_DECLARATIONS));
    expect(published).toContain(JSON.stringify(TEXT_FORM_PATTERNS["mac-address"].source));
    expect(published).toContain(JSON.stringify(TEXT_FORM_PATTERNS["ip-address"].source));
    const plain = JSON.stringify(rackwalkTopologySchema(DECLARATIONS));
    expect(plain).not.toContain(JSON.stringify(TEXT_FORM_PATTERNS["mac-address"].source));
  });
});

describe("rackwalkTopologySchema", () => {
  it("generates the published JSON Schema over the declarations and over none", () => {
    const schema = rackwalkTopologySchema(DECLARATIONS);
    expect(schema).toMatchObject({ type: "object", additionalProperties: false });
    expect(Object.keys(schema.properties ?? {})).toEqual([
      "connectionId",
      "regionName",
      "entities",
      "components",
      "links",
      "memberships",
    ]);
    expect(() => rackwalkTopologySchema([])).not.toThrow();
  });
});
