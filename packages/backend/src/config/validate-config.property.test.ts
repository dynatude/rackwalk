// Feature: hall-model, Property 6: Backend_Configuration validation error conditions.
// For all Backend_Configurations that contain a plain-text credential, a Cloud_Connection without a
// name, a duplicate or missing Cloud_Connection identifier, a core setting outside the range the
// shared glossary gives, or a simulation count outside its declared range, loading aborts startup
// with a message that names the offending Cloud_Connection, setting, or count and its allowed range
// and that contains no credential value; and for all configurations with none of these faults,
// loading succeeds.
//
// **Validates: Requirements 1.18, 1.21, 1.22, 1.28, 1.30**
//
// Each case is a valid Backend_Configuration with the fixture Extension enabled: the core settings
// within their glossary ranges or left out, up to four Cloud_Connections with distinct identifiers
// (simulated ones from `arbSimSettings`, and `aws` and `azure` ones), and every credential as a
// Secret_Reference. Two cases in eight stay valid; each other case gets exactly one injected fault:
// - `plain-text-credential`: a credential given as a string that holds a distinctive marker, as a
//   bare value, as text that looks like a Secret_Reference in JSON, with quotes and backslashes,
//   over several lines, or with non-ASCII characters (Req 1.18);
// - `connection-without-name`: a name left out, empty, or blank (Req 1.21);
// - `connection-without-identifier`: an identifier left out, empty, or blank (Req 1.30);
// - `duplicate-connection-identifier`: the identifier of one Cloud_Connection given to one or two
//   others (Req 1.30);
// - `core-setting-out-of-range`: a core setting at the top of the file or in the Simulated_Adapter
//   settings below its minimum, above its maximum, or, for a whole-number setting, fractional
//   (Req 1.22);
// - `simulation-count-out-of-range`: a count of the fixture's simulation definition below its
//   minimum or above its maximum (Req 1.28). The counts are whole numbers: the schema rejects a
//   fractional count as a malformed value before the Extension_Registry checks the range.
//
// The test checks each case with `validateConfig` and the fixture's modules: a valid case loads,
// with its Cloud_Connections in file order; a faulted case does not, every fault is of the type of
// the injected one, and some fault message names what the criterion says it reports: the
// Cloud_Connection by name (by position where it has none), the credential's setting name, the
// setting or count name and its allowed range, the Extension, and the repeated identifier. The
// structured fields of that fault agree. No fault, fault message, or `startupFaultReport` holds the
// credential's marker or value. Each case is also written as a JSON file, compact or indented with
// `//` and `/* */` comments, read back with `parseConfigText`, and checked again: the result is the
// same as for the value itself. A coverage check at the end confirms that each fault, each of its
// forms, each core setting, each simulation count, and each comment style occurred.
import {
  CORE_SETTING_RANGES,
  type ExtensionModule,
  type SettingRange,
  settingRangeText,
} from "@rackwalk/contract";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { withAccessAndAudit } from "../../test/support/access-config.js";
import { arbSimSettings } from "../../test/support/arb/sim-settings.js";
import {
  FIXTURE_COUNT_RANGES,
  FIXTURE_EXTENSION_NAME,
  type FixtureCountName,
  fixtureExtension,
} from "../../test/support/fixture-extension.js";
import { computeExtension } from "../extensions/compute.js";
import { parseConfigText } from "./load-config.js";
import {
  type ConfigResult,
  type StartupFault,
  startupFaultReport,
  validateConfig,
} from "./validate-config.js";

const MODULES: readonly ExtensionModule[] = [computeExtension, fixtureExtension];
/** Plain HTTP in place of `server.tls`, which these cases do not cover. */
const OPTIONS = { plainHttpForTests: true } as const;
const CONFIG_PATH = "rackwalk.config.json";
const R = CORE_SETTING_RANGES;

type Json = { [key: string]: unknown };

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

const FAULT_LABELS = [
  "plain-text-credential",
  "connection-without-name",
  "connection-without-identifier",
  "duplicate-connection-identifier",
  "core-setting-out-of-range",
  "simulation-count-out-of-range",
] as const;

type FaultLabel = (typeof FAULT_LABELS)[number];

/** The fault type that each injected fault must give. */
const EXPECTED_TYPE: Readonly<Record<FaultLabel, StartupFault["type"]>> = {
  "plain-text-credential": "plain-text-credential",
  "connection-without-name": "connection-without-name",
  "connection-without-identifier": "connection-without-identifier",
  "duplicate-connection-identifier": "duplicate-connection-identifier",
  "core-setting-out-of-range": "config-setting-out-of-range",
  "simulation-count-out-of-range": "simulation-count-out-of-range",
};

/** The one fault injected into a case, with what a correct report of it holds. */
interface InjectedFault {
  readonly label: FaultLabel;
  /** The form of the fault, for the coverage check. */
  readonly variant: string;
  /** Further coverage tags, such as the setting or count at fault. */
  readonly tags: readonly string[];
  /** Texts that one fault message of the expected type holds, every one of them. */
  readonly texts: readonly string[];
  /** The `setting` field of that fault, where the fault has one. */
  readonly setting?: string;
  /** The `range` field of that fault, where the fault has one. */
  readonly range?: { readonly min: number; readonly max: number };
  /** The `connection` field of a simulation count fault: the Cloud_Connection's name. */
  readonly connection?: string;
  /** The credential given as plain text: its distinctive marker and its whole value. */
  readonly secret?: { readonly marker: string; readonly value: string };
}

const COMMENT_STYLES = ["compact", "line", "block", "mixed"] as const;

type CommentStyle = (typeof COMMENT_STYLES)[number];

interface ConfigCase {
  /** The Backend_Configuration as parsed JSON. */
  readonly config: Json;
  /** Undefined for a valid configuration. */
  readonly fault?: InjectedFault;
  /** How the configuration is written as a file. */
  readonly comments: CommentStyle;
}

/** The character in every credential marker, which no generated name, key, or reference holds. */
const SECRET_MARK = "!";

// ---------------------------------------------------------------------------------------------
// Valid configurations
// ---------------------------------------------------------------------------------------------

const arbConnectionId = fc.stringMatching(/^[a-z][a-z0-9-]{0,11}$/);

const arbConnectionName = fc.oneof(
  fc.integer({ min: 1, max: 999 }).map((n) => `Lab ${n}`),
  fc
    .string({ minLength: 1, maxLength: 16 })
    .filter((name) => name.trim() !== "" && !name.includes(SECRET_MARK)),
  fc.constantFrom(
    "Rechenzentrum Zürich",
    'The "prod" account',
    "back\\slash \\u0041",
    "  padded  ",
  ),
);

const arbCredentialKey = fc.stringMatching(/^[a-zA-Z][a-zA-Z0-9_]{0,11}$/);

const arbSecretReference = fc.oneof(
  fc.stringMatching(/^[A-Z_][A-Z0-9_]{0,15}$/).map((env) => ({ secretRef: { env } })),
  fc.stringMatching(/^[a-z][a-z0-9._-]{0,19}$/).map((store) => ({ secretRef: { store } })),
);

/** Up to three credentials, each as a Secret_Reference. */
const arbCredentials: fc.Arbitrary<Json> = fc
  .uniqueArray(fc.tuple(arbCredentialKey, arbSecretReference), {
    maxLength: 3,
    selector: ([key]) => key,
  })
  .map((entries) => Object.fromEntries(entries));

const arbProviderConnection: fc.Arbitrary<Json> = fc
  .record({
    id: arbConnectionId,
    name: arbConnectionName,
    adapterType: fc.constantFrom("aws", "azure"),
    credentials: arbCredentials,
    endpoint: fc.option(fc.constantFrom("https://cloud.example.test", "https://10.0.0.1:8443"), {
      nil: undefined,
    }),
  })
  .map(
    ({ endpoint, ...connection }): Json =>
      endpoint === undefined ? connection : { ...connection, endpoint },
  );

const arbSimulatedConnection: fc.Arbitrary<Json> = fc
  .record({
    id: arbConnectionId,
    name: arbConnectionName,
    credentials: arbCredentials,
    sim: arbSimSettings(),
  })
  .map(
    ({ id, name, credentials, sim }): Json => ({
      ...structuredClone(sim.connectionConfig),
      id,
      name,
      credentials,
    }),
  );

/** A whole-number core setting within its range, either end at times, or left out. */
function arbOptionalSetting(range: SettingRange): fc.Arbitrary<number | undefined> {
  return fc.option(
    fc.oneof(fc.constantFrom(range.min, range.max), fc.integer({ min: range.min, max: range.max })),
    { nil: undefined },
  );
}

const arbValidConfig: fc.Arbitrary<Json> = fc
  .record({
    core: fc.record({
      refreshIntervalSeconds: arbOptionalSetting(R.refreshInterval),
      hostSlotsPerRack: arbOptionalSetting(R.hostSlotsPerRack),
      vmSlotsPerRack: arbOptionalSetting(R.vmSlotsPerRack),
      racksPerRow: arbOptionalSetting(R.racksPerRow),
    }),
    port: fc.option(fc.integer({ min: 0, max: 65_535 }), { nil: undefined }),
    connections: fc.uniqueArray(
      fc.oneof(
        { arbitrary: arbSimulatedConnection, weight: 2 },
        { arbitrary: arbProviderConnection, weight: 1 },
      ),
      { maxLength: 4, selector: (connection) => connection.id },
    ),
  })
  .map(({ core, port, connections }) => {
    // The access and audit sections that every startup needs (access-and-audit task 2.1).
    const config: Json = withAccessAndAudit({
      extensions: { [FIXTURE_EXTENSION_NAME]: { enabled: true } },
    });
    for (const [key, value] of Object.entries(core)) {
      if (value !== undefined) {
        config[key] = value;
      }
    }
    if (port !== undefined) {
      config.server = { port };
    }
    config.cloudConnections = connections;
    return config;
  });

// ---------------------------------------------------------------------------------------------
// Fault injection
// ---------------------------------------------------------------------------------------------

function connectionsOf(config: Json): Json[] {
  return config.cloudConnections as Json[];
}

function nameOf(connection: Json): string {
  return connection.name as string;
}

function simulatedIndexes(config: Json): number[] {
  return connectionsOf(config).flatMap((connection, index) =>
    connection.adapterType === "simulated" ? [index] : [],
  );
}

/** The ways of writing a plain-text credential around its marker. */
const SECRET_FORMS = {
  bare: (marker: string) => marker,
  "json-like": (marker: string) => `{"secretRef":{"env":"${marker}"}}`,
  quoted: (marker: string) => `p"a's\\s${marker}"\\`,
  multiline: (marker: string) => `first line\n${marker}\r\n\tlast`,
  unicode: (marker: string) => `ключ-${marker}-🔑`,
} as const;

type SecretForm = keyof typeof SECRET_FORMS;

const SECRET_FORM_NAMES = Object.keys(SECRET_FORMS) as SecretForm[];

const arbMarker = fc
  .stringMatching(/^[a-z0-9]{12}$/)
  .map((random) => `cred${SECRET_MARK}${random}`);

/** Req 1.18: one credential of one Cloud_Connection given as plain text. */
function injectPlainTextCredential(config: Json): fc.Arbitrary<InjectedCase> {
  return fc
    .record({
      index: fc.nat({ max: connectionsOf(config).length - 1 }),
      key: arbCredentialKey,
      form: fc.constantFrom(...SECRET_FORM_NAMES),
      marker: arbMarker,
    })
    .map(({ index, key, form, marker }) => {
      const next = structuredClone(config);
      const connection = connectionsOf(next)[index] as Json;
      const value = SECRET_FORMS[form](marker);
      connection.credentials = { ...(connection.credentials as Json), [key]: value };
      return {
        config: next,
        fault: {
          label: "plain-text-credential",
          variant: form,
          tags: [],
          texts: [JSON.stringify(nameOf(connection)), JSON.stringify(key)],
          setting: key,
          secret: { marker, value },
        },
      };
    });
}

const MISSING_TEXT_FORMS = {
  absent: undefined,
  empty: "",
  blank: " \t ",
} as const;

type MissingTextForm = keyof typeof MISSING_TEXT_FORMS;

const MISSING_TEXT_FORM_NAMES = Object.keys(MISSING_TEXT_FORMS) as MissingTextForm[];

function setMissing(connection: Json, key: "id" | "name", form: MissingTextForm): void {
  const value = MISSING_TEXT_FORMS[form];
  if (value === undefined) {
    delete connection[key];
  } else {
    connection[key] = value;
  }
}

/** Req 1.21: one Cloud_Connection without a name. */
function injectMissingName(config: Json): fc.Arbitrary<InjectedCase> {
  return fc
    .record({
      index: fc.nat({ max: connectionsOf(config).length - 1 }),
      form: fc.constantFrom(...MISSING_TEXT_FORM_NAMES),
    })
    .map(({ index, form }) => {
      const next = structuredClone(config);
      setMissing(connectionsOf(next)[index] as Json, "name", form);
      return {
        config: next,
        fault: {
          label: "connection-without-name",
          variant: form,
          tags: [],
          texts: [`position ${index + 1} of cloudConnections`],
        },
      };
    });
}

/** Req 1.30: one Cloud_Connection without an identifier. */
function injectMissingIdentifier(config: Json): fc.Arbitrary<InjectedCase> {
  return fc
    .record({
      index: fc.nat({ max: connectionsOf(config).length - 1 }),
      form: fc.constantFrom(...MISSING_TEXT_FORM_NAMES),
    })
    .map(({ index, form }) => {
      const next = structuredClone(config);
      const connection = connectionsOf(next)[index] as Json;
      setMissing(connection, "id", form);
      return {
        config: next,
        fault: {
          label: "connection-without-identifier",
          variant: form,
          tags: [],
          texts: [JSON.stringify(nameOf(connection))],
        },
      };
    });
}

/** Req 1.30: the identifier of one Cloud_Connection given to one or two others. */
function injectDuplicateIdentifier(config: Json): fc.Arbitrary<InjectedCase> {
  const count = connectionsOf(config).length;
  const positions = Array.from({ length: count }, (_, index) => index);
  return fc
    .constantFrom(...(count >= 3 ? [2, 3] : [2]))
    .chain((sharing) => fc.shuffledSubarray(positions, { minLength: sharing, maxLength: sharing }))
    .map((chosen) => {
      const indexes = [...chosen].sort((a, b) => a - b);
      const next = structuredClone(config);
      const connections = connectionsOf(next);
      const sharers = indexes.map((index) => connections[index] as Json);
      const id = (sharers[0] as Json).id as string;
      for (const connection of sharers) {
        connection.id = id;
      }
      return {
        config: next,
        fault: {
          label: "duplicate-connection-identifier",
          variant: sharers.length === 2 ? "pair" : "three",
          tags: [],
          texts: [
            ...sharers.map((connection) => JSON.stringify(nameOf(connection))),
            JSON.stringify(id),
          ],
        },
      };
    });
}

type Direction = "below" | "above" | "fraction";

const arbDelta = fc.oneof(
  fc.constant(1),
  fc.integer({ min: 1, max: 1_000_000 }),
  fc.double({ min: 0.001, max: 1_000_000, noNaN: true }),
);

/** A value outside the range: below it, above it, or, for whole numbers, fractional within it. */
function arbOutOfRange(range: SettingRange): fc.Arbitrary<{ direction: Direction; value: number }> {
  const options: fc.Arbitrary<{ direction: Direction; value: number }>[] = [
    arbDelta.map((delta) => ({ direction: "below" as const, value: range.min - delta })),
    arbDelta.map((delta) => ({ direction: "above" as const, value: range.max + delta })),
  ];
  if (range.whole) {
    options.push(
      fc
        .tuple(
          fc.integer({ min: range.min, max: range.max - 1 }),
          fc.double({ min: 0.01, max: 0.99, noNaN: true }),
        )
        .map(([whole, fraction]) => ({ direction: "fraction" as const, value: whole + fraction })),
    );
  }
  return fc.oneof(...options);
}

/** Where a core setting lies in the Backend_Configuration. */
type SettingPlace = "root" | "simulated" | "period";

interface CoreTarget {
  readonly place: SettingPlace;
  readonly key: string;
  readonly range: SettingRange;
  /** The Cloud_Connection, for the Simulated_Adapter settings. */
  readonly index?: number;
}

const ROOT_SETTINGS: readonly (readonly [string, SettingRange])[] = [
  ["refreshIntervalSeconds", R.refreshInterval],
  ["hostSlotsPerRack", R.hostSlotsPerRack],
  ["vmSlotsPerRack", R.vmSlotsPerRack],
  ["racksPerRow", R.racksPerRow],
];

const SIMULATED_SETTINGS: readonly (readonly [string, SettingRange])[] = [
  ["migrationRate", R.migrationRate],
  ["faultRate", R.faultRate],
  ["faultDurationSeconds", R.faultDuration],
  ["readFailurePercentage", R.readFailurePercentage],
  ["rateLimitRate", R.rateLimitRate],
  ["operationDelaySeconds", R.operationDelay],
  ["operationFailurePercentage", R.operationFailurePercentage],
];

const PERIOD_SETTINGS: readonly (readonly [string, SettingRange])[] = [
  ["startSeconds", R.authenticationFailurePeriodStart],
  ["lengthSeconds", R.authenticationFailurePeriodLength],
];

/** Every core setting key, for the coverage check. */
const CORE_SETTING_KEYS = [...ROOT_SETTINGS, ...SIMULATED_SETTINGS, ...PERIOD_SETTINGS].map(
  ([key]) => key,
);

function arbCoreTarget(config: Json): fc.Arbitrary<CoreTarget> {
  const simulated = simulatedIndexes(config);
  const targets = (place: SettingPlace, settings: readonly (readonly [string, SettingRange])[]) =>
    fc
      .constantFrom(...settings)
      .chain(([key, range]) =>
        place === "root"
          ? fc.constant<CoreTarget>({ place, key, range })
          : fc
              .constantFrom(...simulated)
              .map((index): CoreTarget => ({ place, key, range, index })),
      );
  const groups = [targets("root", ROOT_SETTINGS)];
  if (simulated.length > 0) {
    groups.push(targets("simulated", SIMULATED_SETTINGS), targets("period", PERIOD_SETTINGS));
  }
  return fc.oneof(...groups);
}

/** Req 1.22: one core setting outside the range that the glossary gives. */
function injectCoreSetting(config: Json): fc.Arbitrary<InjectedCase> {
  return arbCoreTarget(config)
    .chain((target) => arbOutOfRange(target.range).map((outside) => ({ target, ...outside })))
    .map(({ target, direction, value }) => {
      const next = structuredClone(config);
      const texts = [target.range.setting, settingRangeText(target.range)];
      if (target.place === "root") {
        next[target.key] = value;
      } else {
        const connection = connectionsOf(next)[target.index as number] as Json;
        const simulated = connection.simulated as Json;
        if (target.place === "simulated") {
          simulated[target.key] = value;
        } else {
          const period = (simulated.authenticationFailurePeriod as Json | undefined) ?? {
            startSeconds: R.authenticationFailurePeriodStart.min,
            lengthSeconds: R.authenticationFailurePeriodLength.min,
          };
          simulated.authenticationFailurePeriod = { ...period, [target.key]: value };
        }
        texts.push(JSON.stringify(nameOf(connection)));
      }
      return {
        config: next,
        fault: {
          label: "core-setting-out-of-range",
          variant: direction,
          tags: [`setting:${target.key}`, `place:${target.place}`],
          texts,
          setting: target.range.setting,
          range: { min: target.range.min, max: target.range.max },
        },
      };
    });
}

const COUNT_NAMES = Object.keys(FIXTURE_COUNT_RANGES) as FixtureCountName[];

const numberFormat = new Intl.NumberFormat("en-US");

/** Req 1.28: one count of the fixture's simulation definition outside its declared range. */
function injectSimulationCount(config: Json): fc.Arbitrary<InjectedCase> {
  const intDelta = fc.oneof(fc.constant(1), fc.integer({ min: 1, max: 1_000_000 }));
  return fc
    .record({
      index: fc.constantFrom(...simulatedIndexes(config)),
      count: fc.constantFrom(...COUNT_NAMES),
      direction: fc.constantFrom("below" as const, "above" as const),
      delta: intDelta,
    })
    .map(({ index, count, direction, delta }) => {
      const range = FIXTURE_COUNT_RANGES[count];
      const value = direction === "below" ? range.min - delta : range.max + delta;
      const next = structuredClone(config);
      const connection = connectionsOf(next)[index] as Json;
      const simulated = connection.simulated as Json;
      const counts = (simulated.extensionCounts as Json | undefined) ?? {};
      simulated.extensionCounts = {
        ...counts,
        [FIXTURE_EXTENSION_NAME]: {
          ...(counts[FIXTURE_EXTENSION_NAME] as Json | undefined),
          [count]: value,
        },
      };
      const name = nameOf(connection);
      return {
        config: next,
        fault: {
          label: "simulation-count-out-of-range",
          variant: direction,
          tags: [`count:${count}`],
          texts: [
            `Extension ${FIXTURE_EXTENSION_NAME}`,
            count,
            `from ${numberFormat.format(range.min)} to ${numberFormat.format(range.max)}`,
            JSON.stringify(name),
          ],
          setting: count,
          range: { min: range.min, max: range.max },
          connection: name,
        },
      };
    });
}

interface InjectedCase {
  readonly config: Json;
  readonly fault: InjectedFault;
}

/** The faults that the configuration can take: some need a Cloud_Connection, or a simulated one. */
function injectorsFor(config: Json): ((config: Json) => fc.Arbitrary<InjectedCase>)[] {
  const count = connectionsOf(config).length;
  const injectors = [injectCoreSetting];
  if (count >= 1) {
    injectors.push(injectPlainTextCredential, injectMissingName, injectMissingIdentifier);
  }
  if (count >= 2) {
    injectors.push(injectDuplicateIdentifier);
  }
  if (simulatedIndexes(config).length > 0) {
    injectors.push(injectSimulationCount);
  }
  return injectors;
}

const arbCase: fc.Arbitrary<ConfigCase> = fc
  .record({ config: arbValidConfig, comments: fc.constantFrom(...COMMENT_STYLES) })
  .chain(({ config, comments }) =>
    fc.oneof(
      { arbitrary: fc.constant<ConfigCase>({ config, comments }), weight: 2 },
      ...injectorsFor(config).map((inject) => ({
        arbitrary: inject(config).map((injected): ConfigCase => ({ ...injected, comments })),
        weight: 1,
      })),
    ),
  );

// ---------------------------------------------------------------------------------------------
// The file form
// ---------------------------------------------------------------------------------------------

/**
 * The configuration as the text of a file: compact JSON, or indented JSON with `//` comments at
 * line ends, `/* *\/` comments at line starts, or both, with CRLF line ends for `mixed`. Every line
 * of indented JSON starts and ends outside a string, so the comments never land in one.
 */
function fileText(config: Json, style: CommentStyle): string {
  if (style === "compact") {
    return JSON.stringify(config);
  }
  const lines = JSON.stringify(config, null, 2)
    .split("\n")
    .map((line, index) => {
      const indent = line.length - line.trimStart().length;
      let text = line;
      if ((style === "block" || style === "mixed") && index % 3 === 0) {
        text = `${line.slice(0, indent)}/* note ${index} // "x" */ ${line.slice(indent)}`;
      }
      if ((style === "line" || style === "mixed") && index % 2 === 0) {
        text = `${text} // note ${index} "quoted" /* not a block */`;
      }
      return text;
    });
  return ["// The Backend_Configuration", ...lines].join(style === "mixed" ? "\r\n" : "\n");
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

/** The fields of a fault that the checks compare; not every fault type has all of them. */
interface FaultFields {
  readonly setting?: string;
  readonly range?: { readonly min: number; readonly max: number };
  readonly connection?: string;
  readonly extensions?: readonly string[];
}

function fieldsOf(fault: StartupFault): FaultFields {
  return fault as FaultFields;
}

/** Whether the fault reports the injected fault as its criterion says. */
function reports(fault: StartupFault, injected: InjectedFault): boolean {
  const fields = fieldsOf(fault);
  return (
    fault.type === EXPECTED_TYPE[injected.label] &&
    injected.texts.every((text) => fault.message.includes(text)) &&
    (injected.setting === undefined || fields.setting === injected.setting) &&
    (injected.range === undefined ||
      (fields.range?.min === injected.range.min && fields.range?.max === injected.range.max)) &&
    (injected.connection === undefined || fields.connection === injected.connection) &&
    (injected.label !== "simulation-count-out-of-range" ||
      (fields.extensions ?? []).includes(FIXTURE_EXTENSION_NAME))
  );
}

function messagesOf(result: ConfigResult): string[] {
  return result.ok ? [] : result.faults.map(({ message }) => message);
}

/** The case read from its file form gives the same result as the value itself. */
function checkFileForm(c: ConfigCase, direct: ConfigResult): void {
  const read = parseConfigText(fileText(c.config, c.comments), CONFIG_PATH);
  expect(read.ok, `the ${c.comments} file form does not parse`).toBe(true);
  if (!read.ok) {
    return;
  }
  const fromFile = validateConfig(read.value, MODULES, OPTIONS);
  expect(fromFile.ok, `the ${c.comments} file form loads otherwise`).toBe(direct.ok);
  if (!direct.ok && !fromFile.ok) {
    expect(fromFile.faults).toEqual(direct.faults);
  }
  if (direct.ok && fromFile.ok) {
    expect(fromFile.config.parsed).toEqual(direct.config.parsed);
    expect(fromFile.config.cloudConnections).toEqual(direct.config.cloudConnections);
    expect(fromFile.config.refreshInterval).toBe(direct.config.refreshInterval);
  }
}

/** The coverage tags of a case: its comment style, and whether it is valid or which fault it has. */
function tagsOf(c: ConfigCase): string[] {
  const fault = c.fault;
  if (fault === undefined) {
    return [`comments:${c.comments}`, "valid"];
  }
  return [
    `comments:${c.comments}`,
    fault.label,
    `${fault.label}/${fault.variant}`,
    ...fault.tags.map((tag) => `${fault.label}/${tag}`),
  ];
}

function checkCase(c: ConfigCase): void {
  const result = validateConfig(c.config, MODULES, OPTIONS);
  checkFileForm(c, result);

  const fault = c.fault;
  if (fault === undefined) {
    expect(
      result.ok,
      `a valid configuration was rejected: ${JSON.stringify(messagesOf(result))}`,
    ).toBe(true);
    if (result.ok) {
      expect(result.config.cloudConnections.map(({ id, name }) => [id, name])).toEqual(
        connectionsOf(c.config).map(({ id, name }) => [id, name]),
      );
    }
    return;
  }

  expect(result.ok, `the injected fault ${fault.label} (${fault.variant}) was not reported`).toBe(
    false,
  );
  if (result.ok) {
    return;
  }
  const expectedType = EXPECTED_TYPE[fault.label];
  expect(
    result.faults.map(({ type }) => type),
    `the injected fault ${fault.label} gave faults of other types`,
  ).toEqual(result.faults.map(() => expectedType));
  expect(
    result.faults.some((reported) => reports(reported, fault)),
    `no ${expectedType} fault reports all of ${JSON.stringify({
      texts: fault.texts,
      setting: fault.setting,
      range: fault.range,
      connection: fault.connection,
    })}: ${JSON.stringify(result.faults)}`,
  ).toBe(true);

  // No credential value in any fault, message, or the exit report (Req 1.18).
  const report = startupFaultReport(result.faults);
  expect(report).toContain("cannot start");
  if (fault.secret !== undefined) {
    const everything = [JSON.stringify(result.faults), report, ...messagesOf(result)];
    for (const text of everything) {
      expect(text).not.toContain(fault.secret.marker);
      expect(text).not.toContain(fault.secret.value);
    }
  }
}

/** Each tag that the cases must reach, so that no check above stays vacuous. */
const REQUIRED_TAGS: readonly string[] = [
  "valid",
  ...COMMENT_STYLES.map((style) => `comments:${style}`),
  ...FAULT_LABELS,
  ...SECRET_FORM_NAMES.map((form) => `plain-text-credential/${form}`),
  ...MISSING_TEXT_FORM_NAMES.map((form) => `connection-without-name/${form}`),
  ...MISSING_TEXT_FORM_NAMES.map((form) => `connection-without-identifier/${form}`),
  "duplicate-connection-identifier/pair",
  "duplicate-connection-identifier/three",
  ...["below", "above", "fraction"].map((direction) => `core-setting-out-of-range/${direction}`),
  ...CORE_SETTING_KEYS.map((key) => `core-setting-out-of-range/setting:${key}`),
  ...["below", "above"].map((direction) => `simulation-count-out-of-range/${direction}`),
  ...COUNT_NAMES.map((name) => `simulation-count-out-of-range/count:${name}`),
];

/** Each case validates its configuration twice, and builds simulated settings with requests. */
const TEST_TIMEOUT_MS = 120_000;

/** The fixed sample of the coverage check. */
const COVERAGE_RUNS = 3000;
const COVERAGE_SEED = 6_006;

describe("Feature: hall-model, Property 6: Backend_Configuration validation error conditions", () => {
  it(
    "aborts startup for each injected fault with a message that names it and its range and holds no credential value, and loads every valid configuration",
    () => {
      fc.assert(
        fc.property(arbCase, (c) => {
          checkCase(c);
        }),
        { numRuns: 1000 },
      );
    },
    TEST_TIMEOUT_MS,
  );

  // A random run of 1,000 cases misses some tag about half the time: the simulated settings and
  // the simulation counts need a simulated Cloud_Connection and split their cases over seven and
  // ten names. A fixed seed keeps this check independent of the run, as in test/arb-*.test.ts.
  it("reaches each fault, each of its forms, each core setting, each simulation count, and each comment style", () => {
    const seen = new Map<string, number>();
    for (const c of fc.sample(arbCase, { numRuns: COVERAGE_RUNS, seed: COVERAGE_SEED })) {
      for (const tag of tagsOf(c)) {
        seen.set(tag, (seen.get(tag) ?? 0) + 1);
      }
    }
    for (const tag of REQUIRED_TAGS) {
      expect(seen.get(tag) ?? 0, tag).toBeGreaterThan(0);
    }
  });
});
