// fast-check arbitraries for the View_Link codec (hall-polish tasks.md, task 22.4; design.md,
// Property 28).
//
// - `arbViewLinkState` draws what the Rackwalk_Client writes into a View_Link: a Data_Hall
//   identifier, a pose, and, most of the time, the key of the selection. Identifiers and keys hold
//   the characters that the query encodes (`&`, `=`, `+`, `#`, `%`, `?`, `/`, spaces), markup such
//   as `<script>`, and any well-formed Unicode. Selection keys run from a few characters to past
//   the 2,048-character limit, ASCII and characters that percent-encode to 3 to 12 characters, so
//   the selection key is kept and left out. Poses stand in the Walkable_Area of a placed hall at
//   eye height, or anywhere on a floor of ±5 km for halls larger than those that
//   `arbDataHallLayout` draws, with any heading (`arbHeading`) and pitch (`arbPitch`).
// - `arbQuery` draws the other parameters of the page address's query as a raw query string
//   without the `?`: `bench` with and without a value, `hall`, repeated names, empty names and
//   values, encoded and Unicode names and values, long values, and earlier View_Link parameters,
//   which the codec replaces.
// - `arbPathname` draws the path of the page address as `location.pathname` gives it.
import type { DataHallId, ItemKey } from "@rackwalk/contract";
import fc from "fast-check";
import { EYE_HEIGHT, isWalkable, type Pose, placeHall } from "../../../src/geometry/place-hall.js";
import { vec3 } from "../../../src/geometry/vec.js";
import { VIEW_LINK_PARAMETERS, type ViewLinkState } from "../../../src/overlays/view-link.js";
import {
  arbDataHallLayout,
  arbFloorSample,
  arbGeometryOptions,
  arbHeading,
  arbPitch,
} from "./geometry.js";

/** Characters with a meaning in a query, in a fragment, in a path, or in markup. */
const SPECIAL = [
  "&",
  "=",
  "+",
  "#",
  "%",
  "?",
  "/",
  " ",
  ":",
  ";",
  "<",
  ">",
  '"',
  "'",
  "%25",
  "%3A",
];

/** One short piece of an identifier: a special character, ASCII, or any grapheme. */
const arbPiece: fc.Arbitrary<string> = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom(...SPECIAL) },
  { weight: 3, arbitrary: fc.string({ minLength: 1, maxLength: 6 }) },
  { weight: 1, arbitrary: fc.string({ unit: "grapheme", minLength: 1, maxLength: 3 }) },
  { weight: 1, arbitrary: fc.constantFrom("<script>alert(1)</script>", "<img src=x onerror=1>") },
);

/** A non-empty text made of `arbPiece`s. */
const arbText = (maxPieces: number): fc.Arbitrary<string> =>
  fc.array(arbPiece, { minLength: 1, maxLength: maxPieces }).map((pieces) => pieces.join(""));

/** A key of the form `${connectionId}:${rest}`, as Data_Hall identifiers and item keys are. */
const arbKeyText = (maxPieces: number): fc.Arbitrary<string> =>
  fc.oneof(
    fc
      .tuple(fc.constantFrom("sim-1", "aws-prod", "azure%3Aeu"), arbText(maxPieces))
      .map(([connection, rest]) => `${connection}:${rest}`),
    arbText(maxPieces),
  );

/** Data_Hall identifiers: the Simulated_Adapter's form often, and any non-empty text. */
export const arbDataHallId: fc.Arbitrary<DataHallId> = fc
  .oneof(
    fc.constantFrom("sim-1:eu-west", "aws-prod:us-east-1", "azure%3Aeu:westeurope"),
    arbKeyText(8),
  )
  .map((id) => id as DataHallId);

/** A long run of one character, 1,000 to 2,200 times, ASCII or percent-encoding to 3 to 12. */
const arbLongRun: fc.Arbitrary<string> = fc
  .tuple(fc.constantFrom("k", "-", " ", "&", "é", "€", "😀"), fc.integer({ min: 1000, max: 2200 }))
  .map(([ch, count]) => ch.repeat(count));

/** Selection keys: short and of any form, long, and long with a provider-like prefix. */
export const arbSelectionKey: fc.Arbitrary<ItemKey> = fc
  .oneof(
    { weight: 3, arbitrary: arbKeyText(10) },
    { weight: 1, arbitrary: arbLongRun },
    {
      weight: 1,
      arbitrary: fc
        .tuple(arbKeyText(4), arbLongRun, fc.string({ maxLength: 40 }))
        .map(([head, run, tail]) => `${head}${run}${tail}`),
    },
    {
      weight: 1,
      arbitrary: fc
        .array(fc.constantFrom("subscriptions", "resourceGroups", "rg-1", "providers", "vm-0042"), {
          minLength: 2,
          maxLength: 400,
        })
        .map((parts) => `azure-1:/${parts.join("/")}`),
    },
  )
  .map((key) => key as ItemKey);

/** Poses in the Walkable_Area of a placed hall, at eye height. */
const arbWalkablePose: fc.Arbitrary<Pose> = fc
  .tuple(arbDataHallLayout(), arbGeometryOptions())
  .chain(([dataHall, options]) => {
    const geometry = placeHall(dataHall, options);
    return fc.record({
      floor: arbFloorSample(geometry)
        .map((s) => s.point)
        .filter((p) => isWalkable(geometry, p)),
      heading: arbHeading(),
      pitch: arbPitch(),
    });
  })
  .map(({ floor, heading, pitch }) => ({
    position: vec3(floor.x, EYE_HEIGHT, floor.z),
    heading,
    pitch,
  }));

/** A coordinate in metres from −5 km to 5 km: whole centimetres, halves of them, and any. */
const arbCoordinate: fc.Arbitrary<number> = fc.oneof(
  fc.integer({ min: -500_000, max: 500_000 }).map((cm) => cm / 100),
  fc.integer({ min: -1_000_000, max: 1_000_000 }).map((halfCm) => halfCm / 200),
  fc.double({ min: -5000, max: 5000, noNaN: true, noDefaultInfinity: true }),
);

/** Poses on a floor of ±5 km, at eye height or any height from 0 to 3.5 m. */
const arbWidePose: fc.Arbitrary<Pose> = fc.record({
  position: fc
    .tuple(
      arbCoordinate,
      fc.oneof(
        fc.constant(EYE_HEIGHT),
        fc.double({ min: 0, max: 3.5, noNaN: true, noDefaultInfinity: true }),
      ),
      arbCoordinate,
    )
    .map(([x, y, z]) => vec3(x, y, z)),
  heading: arbHeading(),
  pitch: arbPitch(),
});

/** Camera poses: in the Walkable_Area of a placed hall, or on a floor of ±5 km. */
export const arbViewLinkPose: fc.Arbitrary<Pose> = fc.oneof(
  { weight: 3, arbitrary: arbWalkablePose },
  { weight: 2, arbitrary: arbWidePose },
);

/** What a View_Link records: a Data_Hall, a pose, and a selection most of the time. */
export const arbViewLinkState: fc.Arbitrary<ViewLinkState> = fc
  .record({
    dataHall: arbDataHallId,
    pose: arbViewLinkPose,
    selection: fc.option(arbSelectionKey, { nil: undefined, freq: 4 }),
  })
  .map(({ dataHall, pose, selection }) =>
    selection === undefined ? { dataHall, pose } : { dataHall, pose, selection },
  );

const VIEW_LINK_NAMES: readonly string[] = Object.values(VIEW_LINK_PARAMETERS);

/** Parameter names: `bench`, `hall`, other common names, the View_Link names, and any text. */
const arbName: fc.Arbitrary<string> = fc.oneof(
  { weight: 3, arbitrary: fc.constantFrom("bench", "hall") },
  { weight: 2, arbitrary: fc.constantFrom("a", "debug", "returnTo", "Bench", "pos2", "") },
  { weight: 2, arbitrary: fc.constantFrom(...VIEW_LINK_NAMES) },
  { weight: 2, arbitrary: arbText(3) },
);

/** Parameter values: empty, the bench mode values, any text, and long text. */
const arbValue: fc.Arbitrary<string> = fc.oneof(
  { weight: 2, arbitrary: fc.constantFrom("", "lines", "1", "all", "1,2,3", "sim-1:eu-west") },
  { weight: 3, arbitrary: arbText(5) },
  { weight: 1, arbitrary: fc.string({ minLength: 100, maxLength: 1200 }) },
);

/** One parameter as written in a query: `name=value` encoded, or a bare encoded `name`. */
const arbPair: fc.Arbitrary<string> = fc
  .tuple(arbName, arbValue, fc.boolean())
  .map(([name, value, bare]) => {
    const encoded = new URLSearchParams([[name, value]]).toString();
    return bare && value === "" ? (encoded.split("=")[0] ?? "") : encoded;
  });

/**
 * The query of the page address, without the `?`: empty sometimes, otherwise 1 to 8 parameters
 * that include `bench` often, and an encoded or Unicode name or value at times.
 */
export const arbQuery: fc.Arbitrary<string> = fc.oneof(
  {
    weight: 1,
    arbitrary: fc.constantFrom("", "bench", "bench=lines", "bench&hall=sim-1%3Aeu-west"),
  },
  {
    weight: 4,
    arbitrary: fc.array(arbPair, { minLength: 1, maxLength: 8 }).map((p) => p.join("&")),
  },
);

/** Paths of the page address as `location.pathname` gives them, percent-encoded, up to ~600 long. */
export const arbPathname: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("/", "/index.html", "/rackwalk/", "/hall"),
  fc
    .array(fc.webSegment(), { maxLength: 12 })
    .map((segments) => new URL(`https://rackwalk.test/${segments.join("/")}`).pathname),
  fc
    .string({ unit: "grapheme", minLength: 1, maxLength: 120 })
    .map((s) => new URL(`https://rackwalk.test/${encodeURIComponent(s)}`).pathname),
);
