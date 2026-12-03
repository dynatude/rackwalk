import { describe, expect, it } from "vitest";
import { ciede2000, cielabChroma, hueAngle, type Lab, labOf, labToHex } from "./colour.js";

// The 34 test pairs of Sharma, Wu, and Dalal (2005), Table 1: L1 a1 b1, L2 a2 b2, ΔE00.
const SHARMA: readonly (readonly [number, number, number, number, number, number, number])[] = [
  [50.0, 2.6772, -79.7751, 50.0, 0.0, -82.7485, 2.0425],
  [50.0, 3.1571, -77.2803, 50.0, 0.0, -82.7485, 2.8615],
  [50.0, 2.8361, -74.02, 50.0, 0.0, -82.7485, 3.4412],
  [50.0, -1.3802, -84.2814, 50.0, 0.0, -82.7485, 1.0],
  [50.0, -1.1848, -84.8006, 50.0, 0.0, -82.7485, 1.0],
  [50.0, -0.9009, -85.5211, 50.0, 0.0, -82.7485, 1.0],
  [50.0, 0.0, 0.0, 50.0, -1.0, 2.0, 2.3669],
  [50.0, -1.0, 2.0, 50.0, 0.0, 0.0, 2.3669],
  [50.0, 2.49, -0.001, 50.0, -2.49, 0.0009, 7.1792],
  [50.0, 2.49, -0.001, 50.0, -2.49, 0.001, 7.1792],
  [50.0, 2.49, -0.001, 50.0, -2.49, 0.0011, 7.2195],
  [50.0, 2.49, -0.001, 50.0, -2.49, 0.0012, 7.2195],
  [50.0, -0.001, 2.49, 50.0, 0.0009, -2.49, 4.8045],
  [50.0, -0.001, 2.49, 50.0, 0.001, -2.49, 4.8045],
  [50.0, -0.001, 2.49, 50.0, 0.0011, -2.49, 4.7461],
  [50.0, 2.5, 0.0, 50.0, 0.0, -2.5, 4.3065],
  [50.0, 2.5, 0.0, 73.0, 25.0, -18.0, 27.1492],
  [50.0, 2.5, 0.0, 61.0, -5.0, 29.0, 22.8977],
  [50.0, 2.5, 0.0, 56.0, -27.0, -3.0, 31.903],
  [50.0, 2.5, 0.0, 58.0, 24.0, 15.0, 19.4535],
  [50.0, 2.5, 0.0, 50.0, 3.1736, 0.5854, 1.0],
  [50.0, 2.5, 0.0, 50.0, 3.2972, 0.0, 1.0],
  [50.0, 2.5, 0.0, 50.0, 1.8634, 0.5757, 1.0],
  [50.0, 2.5, 0.0, 50.0, 3.2592, 0.335, 1.0],
  [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
  [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.263],
  [61.2901, 3.7196, -5.3901, 61.4292, 2.248, -4.962, 1.8731],
  [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
  [22.7233, 20.0904, -46.694, 23.0331, 14.973, -42.5619, 2.0373],
  [36.4612, 47.858, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
  [90.8027, -2.0831, 1.441, 91.1528, -1.6435, 0.0447, 1.4441],
  [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
  [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
  [2.0776, 0.0795, -1.135, 0.9033, -0.0636, -0.5514, 0.9082],
];

describe("ciede2000", () => {
  it.each(SHARMA.map((row, i) => [i + 1, ...row] as const))(
    "matches Sharma, Wu, and Dalal pair %i",
    (_n, L1, a1, b1, L2, a2, b2, expected) => {
      const x: Lab = { L: L1, a: a1, b: b1 };
      const y: Lab = { L: L2, a: a2, b: b2 };
      expect(ciede2000(x, y)).toBeCloseTo(expected, 4);
      expect(ciede2000(y, x)).toBeCloseTo(expected, 4);
    },
  );

  it("is 0 for equal colours", () => {
    const lab = labOf("#4f5761");
    expect(ciede2000(lab, lab)).toBe(0);
  });
});

describe("labOf", () => {
  it("maps black and white to the ends of the lightness axis", () => {
    const black = labOf("#000000");
    expect(black.L).toBeCloseTo(0, 6);
    expect(black.a).toBeCloseTo(0, 6);
    expect(black.b).toBeCloseTo(0, 6);
    const white = labOf("#fff");
    expect(white.L).toBeCloseTo(100, 3);
    expect(white.a).toBeCloseTo(0, 6);
    expect(white.b).toBeCloseTo(0, 6);
  });

  it("gives the published CIELAB of the sRGB primaries under D65", () => {
    const red = labOf("#ff0000");
    expect(red.L).toBeCloseTo(53.2408, 2);
    expect(red.a).toBeCloseTo(80.0925, 2);
    expect(red.b).toBeCloseTo(67.2032, 2);
    const green = labOf("#00ff00");
    expect(green.L).toBeCloseTo(87.7347, 2);
    expect(green.a).toBeCloseTo(-86.1827, 2);
    expect(green.b).toBeCloseTo(83.1793, 2);
    const blue = labOf("#0000ff");
    expect(blue.L).toBeCloseTo(32.297, 2);
    expect(blue.a).toBeCloseTo(79.1875, 2);
    expect(blue.b).toBeCloseTo(-107.8602, 2);
  });

  it("rejects colours with an alpha channel and non-hex input", () => {
    expect(() => labOf("#ffffff80")).toThrow(RangeError);
    expect(() => labOf("red")).toThrow(RangeError);
  });
});

describe("cielabChroma", () => {
  it("is 0 for every neutral grey, including the Light_Fixture colour", () => {
    for (const grey of ["#000000", "#777777", "#f6f6f6", "#ffffff"]) {
      expect(cielabChroma(grey)).toBeLessThan(1e-9);
    }
  });

  it("is the length of (a*, b*)", () => {
    const { a, b } = labOf("#ff0000");
    expect(cielabChroma("#ff0000")).toBeCloseTo(Math.hypot(a, b), 10);
  });
});

describe("hueAngle", () => {
  it("is 0 for a neutral grey", () => {
    for (const grey of ["#000000", "#777777", "#ffffff"]) {
      expect(hueAngle({ ...labOf(grey), a: 0, b: 0 })).toBe(0);
    }
    expect(hueAngle({ L: 50, a: 0, b: 0 })).toBe(0);
  });

  // Published CIELAB (D65) hues of the sRGB primaries: red 40.0°, green 136.0°, blue 306.3°.
  it.each([
    ["#ff0000", 40.0],
    ["#00ff00", 136.0],
    ["#0000ff", 306.3],
  ] as const)("gives the published hue of %s", (hex, hue) => {
    expect(Math.abs(hueAngle(labOf(hex)) - hue)).toBeLessThan(0.1);
  });

  it("stays in [0, 360)", () => {
    const h = hueAngle({ L: 50, a: 10, b: -1e-6 });
    expect(h).toBeGreaterThanOrEqual(0);
    expect(h).toBeLessThan(360);
  });
});

describe("labToHex", () => {
  it("returns the hex colour that labOf came from", () => {
    for (const hex of [
      "#000000",
      "#ffffff",
      "#ff0000",
      "#00ff00",
      "#0000ff",
      "#3a7bd5",
      "#c0ffee",
    ]) {
      expect(labToHex(labOf(hex))).toBe(hex);
    }
  });

  it("round-trips an in-gamut colour within the 8-bit rounding", () => {
    const samples: Lab[] = [
      { L: 50, a: 0, b: 0 },
      { L: 20, a: 4, b: -3 },
      { L: 80, a: -5, b: 4 },
      { L: 60, a: 30, b: 20 },
      { L: 40, a: -10, b: -20 },
    ];
    for (const lab of samples) {
      const hex = labToHex(lab);
      expect(hex).toMatch(/^#[0-9a-f]{6}$/);
      const back = labOf(hex as string);
      expect(Math.abs(back.L - lab.L)).toBeLessThan(0.5);
      expect(Math.abs(back.a - lab.a)).toBeLessThan(1);
      expect(Math.abs(back.b - lab.b)).toBeLessThan(1);
    }
  });

  it("gives null outside the sRGB gamut", () => {
    expect(labToHex({ L: 50, a: 150, b: 0 })).toBeNull();
    expect(labToHex({ L: 50, a: 0, b: -150 })).toBeNull();
  });
});
