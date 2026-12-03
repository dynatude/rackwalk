// One-off generator of the Block_Tint table of `src/render-model/block-tint.ts` (hall-polish
// design choice 28; task 38.3). It calls `deriveBlockTint` with the real colour, contrast, and
// shading modules over the plain frame tint and the frame tints of the registered Rack_Looks, and
// prints the thirteen Block_Tints with the figures that design choice 28 lists.
//
// Run once from the repository root:
//   node packages/client/test/support/generate-block-tints.ts

interface NodeBuiltins {
  "node:module": {
    registerHooks(hooks: {
      resolve(
        specifier: string,
        context: { parentURL?: string | undefined },
        next: (specifier: string, context: { parentURL?: string | undefined }) => unknown,
      ): unknown;
    }): void;
  };
}
const nodeProcess = (
  globalThis as unknown as {
    process: { getBuiltinModule<K extends keyof NodeBuiltins>(id: K): NodeBuiltins[K] };
  }
).process;

// The client sources import each other with `.js` specifiers, which Node's type stripping does not
// map to the `.ts` files; this hook does.
nodeProcess.getBuiltinModule("node:module").registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith(".") || !specifier.endsWith(".js")) throw error;
      return next(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});

const { ciede2000, hueAngle, labOf } = await import("../../src/a11y/colour.js");
const { contrastRatio } = await import("../../src/a11y/contrast.js");
const { HALL_COLOURS, HEALTH_COLOURS, SURFACES } = await import("../../src/overlays/palette.js");
const { AVAILABILITY_ZONE_TINTS } = await import("../../src/render-model/color-by.js");
const { onScreenColour } = await import("../../src/render-model/shading.js");
const { deriveBlockTint } = await import("../../src/render-model/block-tint.js");
const { FRAME_TINTS } = await import("./arb/hall-palette.js");

const frameTints = FRAME_TINTS.map((t) => t.colour);
const floor = onScreenColour(HALL_COLOURS.floorTile, "py");
const shaded = (hex: string) => onScreenColour(hex, "py");
const healthLabs = Object.values(HEALTH_COLOURS).map(labOf);
const nearest = (hex: string) => Math.min(...healthLabs.map((h) => ciede2000(labOf(hex), h)));
const lc = (hex: string) => {
  const lab = labOf(hex);
  return `L ${lab.L.toFixed(1)} C ${Math.hypot(lab.a, lab.b).toFixed(1)} h ${hueAngle(lab).toFixed(1)}`;
};
const f2 = (n: number) => n.toFixed(2);

console.log(`frame tints: ${frameTints.join(" ")}; floor as drawn ${floor}`);
const rows: [string, string | null][] = [
  ...AVAILABILITY_ZONE_TINTS.map((t, i): [string, string | null] => [String(i), t]),
  ["Regional", null],
];
for (const [index, zone] of rows) {
  const t = deriveBlockTint(zone, frameTints);
  const hue = zone === null ? "none" : hueAngle(labOf(zone)).toFixed(1);
  const fronts = frameTints.map((f) => contrastRatio(shaded(t.rackTop), onScreenColour(f, "pz")));
  console.log(
    [
      `${index} zone ${zone ?? "none"} hue ${hue}`,
      `  outline ${t.outline} (${shaded(t.outline)}) given ${lc(t.outline)}; drawn ${lc(shaded(t.outline))}; health ${nearest(shaded(t.outline)).toFixed(1)}; floor ${f2(contrastRatio(shaded(t.outline), floor))}`,
      `  rackTop ${t.rackTop} (${shaded(t.rackTop)}) given ${lc(t.rackTop)}; drawn ${lc(shaded(t.rackTop))}; health ${nearest(shaded(t.rackTop)).toFixed(1)}; frame fronts min ${f2(Math.min(...fronts))} max ${f2(Math.max(...fronts))}`,
      `  name ${t.name} ${lc(t.name)}; health ${nearest(t.name).toFixed(1)}; floor ${f2(contrastRatio(t.name, floor))}; rackTop ${f2(contrastRatio(t.name, shaded(t.rackTop)))}; map ${f2(contrastRatio(t.name, SURFACES.panel))}`,
    ].join("\n"),
  );
}
console.log(
  JSON.stringify(
    rows.map(([, zone]) => deriveBlockTint(zone, frameTints)),
    null,
    2,
  ),
);

export {};
