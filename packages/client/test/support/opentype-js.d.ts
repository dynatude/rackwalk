// The part of the opentype.js 2 API that `generate-font-metrics.ts` uses. The package ships no
// type declarations.
declare module "opentype.js" {
  export interface Glyph {
    index: number;
    advanceWidth?: number;
  }

  export interface LangSys {
    featureIndexes: number[];
  }

  export interface GposTable {
    scripts: { tag: string; script: { defaultLangSys?: LangSys } }[];
    features: { tag: string; feature: { lookupListIndexes: number[] } }[];
  }

  export interface Font {
    unitsPerEm: number;
    tables: { gpos?: GposTable };
    hasChar(char: string): boolean;
    charToGlyph(char: string): Glyph;
  }

  const opentype: { parse(buffer: ArrayBuffer): Font };
  export default opentype;
}
