import { describe, expect, it } from "vitest";
import { COMPUTE_KINDS } from "./inventory.js";
import {
  type DeclaredLayoutKinds,
  type LayoutFileError,
  parseLayoutDefinitionFile,
  RACKWALK_LAYOUT_SCHEMA,
} from "./layout-definition-file.js";

const DECLARED: DeclaredLayoutKinds = {
  equipmentKinds: [COMPUTE_KINDS.hostServer, COMPUTE_KINDS.vmServer],
  rackKinds: [COMPUTE_KINDS.hostRack, COMPUTE_KINDS.vmRack],
};

/** A valid Layout_Definition file as a JSON value, which each case changes. */
function validFile(): Record<string, unknown> {
  return {
    connectionId: "conn-1",
    regionName: "region-a",
    options: { hostSlotsPerRack: 20, racksPerRow: 10 },
    rows: [{ position: 1, availabilityZone: "zone-a" }],
    racks: [{ rowPosition: 1, position: 1, rackKind: COMPUTE_KINDS.hostRack }],
    entries: [
      {
        providerId: "host-1",
        equipmentKind: COMPUTE_KINDS.hostServer,
        rowPosition: 1,
        rackPosition: 1,
        firstSlot: 1,
      },
    ],
  };
}

function errorsOf(text: string): LayoutFileError[] {
  const result = parseLayoutDefinitionFile(text, DECLARED);
  if (result.ok) {
    throw new Error("expected the Layout_Parser to reject the file");
  }
  return result.errors;
}

function errorsOfValue(value: unknown): LayoutFileError[] {
  return errorsOf(JSON.stringify(value, null, 2));
}

describe("parseLayoutDefinitionFile", () => {
  it("accepts a valid file with comments and returns the LayoutDefinition", () => {
    const text = `// exported layout\n${JSON.stringify(validFile(), null, 2)}\n/* end */`;
    const result = parseLayoutDefinitionFile(text, DECLARED);
    expect(result).toEqual({ ok: true, definition: validFile() });
  });

  describe("a file that is not well-formed JSON (Req 3.2)", () => {
    it("states the line, column, and reason of an invalid character", () => {
      const errors = errorsOf('{\n  "connectionId": x1\n}');
      expect(errors).toEqual([
        {
          reason:
            "The file is not well-formed JSON at line 2, column 19: the character there is not valid JSON at that place",
          line: 2,
          column: 19,
        },
      ]);
    });

    it("states that the file ends before the JSON value does", () => {
      const [error, ...rest] = errorsOf('{\n  "connectionId": "conn-1",\n');
      expect(rest).toEqual([]);
      expect(error?.reason).toMatch(
        /^The file is not well-formed JSON at line \d+, column \d+: the file ends before the JSON value does$/,
      );
      expect(error?.line).toBeTypeOf("number");
      expect(error?.column).toBeTypeOf("number");
    });

    it("states where a block comment that does not end starts", () => {
      expect(errorsOf('{\n  /* open\n  "connectionId": "conn-1"\n}')).toEqual([
        {
          reason:
            "The file is not well-formed JSON at line 2, column 3: the comment that starts there does not end",
          line: 2,
          column: 3,
        },
      ]);
    });
  });

  describe("a file that violates the Rackwalk layout schema (Req 3.3)", () => {
    it("states the field path and the rule of a value out of range", () => {
      const file = validFile();
      file.rows = [{ position: 0, availabilityZone: "zone-a" }];
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The field rows[0].position must be a whole number of 1 or more, the position of the Row in the Data_Hall",
          path: ["rows", 0, "position"],
        },
      ]);
    });

    it("states the allowed range of a layout option", () => {
      const file = validFile();
      file.options = { vmSlotsPerRack: 49 };
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The field options.vmSlotsPerRack must be a whole number from 1 to 48, the allowed numbers of VM_Slots_Per_Rack",
          path: ["options", "vmSlotsPerRack"],
        },
      ]);
    });

    it("states that a required list is missing", () => {
      const file = validFile();
      delete file.entries;
      expect(errorsOfValue(file)).toEqual([
        { reason: "The field entries is missing: it must be a list of entries", path: ["entries"] },
      ]);
    });

    it("names an unknown field without quoting its value", () => {
      const file = validFile();
      file.extra = "do-not-echo-this-value";
      const errors = errorsOfValue(file);
      expect(errors).toEqual([
        {
          reason:
            'The file has the unknown field "extra", which the Rackwalk layout schema does not allow',
          path: [],
        },
      ]);
      expect(JSON.stringify(errors)).not.toContain("do-not-echo-this-value");
    });

    it("rejects a file that is no JSON object", () => {
      expect(errorsOf("[]")).toEqual([
        {
          reason: "The file must be a JSON object that holds one Layout_Definition",
          path: [],
        },
      ]);
    });
  });

  describe("a file that lacks the Cloud_Connection identifier or the Region name (Req 3.18)", () => {
    it("states the missing Cloud_Connection identifier once", () => {
      const file = validFile();
      delete file.connectionId;
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The file lacks the Cloud_Connection identifier of the Data_Hall to which the Layout_Definition applies, the field connectionId",
          path: ["connectionId"],
        },
      ]);
    });

    it("counts a blank Region name as missing", () => {
      const file = validFile();
      file.regionName = "   ";
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            "The file lacks the Region name of the Data_Hall to which the Layout_Definition applies, the field regionName",
          path: ["regionName"],
        },
      ]);
    });
  });

  describe("a file that names an undeclared kind (Req 3.22)", () => {
    it("states the field path and the name of an undeclared Equipment_Kind", () => {
      const file = validFile();
      file.entries = [
        {
          providerId: "host-1",
          equipmentKind: "Toaster_Unit",
          rowPosition: 1,
          rackPosition: 1,
          firstSlot: 1,
        },
      ];
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            'The field entries[0].equipmentKind names the Equipment_Kind "Toaster_Unit", which no enabled Extension_Declaration declares',
          path: ["entries", 0, "equipmentKind"],
        },
      ]);
    });

    it("states the field paths and the names of undeclared Rack_Kinds in racks and options", () => {
      const file = validFile();
      file.options = { rackKindSlots: { "Toaster rack": 10 } };
      file.racks = [{ rowPosition: 1, position: 1, rackKind: "Toaster_Rack" }];
      expect(errorsOfValue(file)).toEqual([
        {
          reason:
            'The field options.rackKindSlots["Toaster rack"] names the Rack_Kind "Toaster rack", which no enabled Extension_Declaration declares',
          path: ["options", "rackKindSlots", "Toaster rack"],
        },
        {
          reason:
            'The field racks[0].rackKind names the Rack_Kind "Toaster_Rack", which no enabled Extension_Declaration declares',
          path: ["racks", 0, "rackKind"],
        },
      ]);
    });
  });
});

describe("RACKWALK_LAYOUT_SCHEMA", () => {
  it("is the published JSON Schema of the strict file schema", () => {
    expect(RACKWALK_LAYOUT_SCHEMA).toMatchObject({
      type: "object",
      additionalProperties: false,
      required: expect.arrayContaining(["connectionId", "regionName", "rows", "racks", "entries"]),
    });
    expect(Object.keys(RACKWALK_LAYOUT_SCHEMA.properties ?? {})).toEqual([
      "connectionId",
      "regionName",
      "options",
      "rows",
      "racks",
      "entries",
    ]);
  });
});
