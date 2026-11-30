// The canonical JSON and SHA-256 digest of the recorded preservation baselines. The canonical
// JSON writes Maps and Sets as lists in their order, objects with sorted keys and without
// undefined fields, and numbers rounded to 1e-9, so that a change in the last bits of a float
// does not count as a change in behavior.

/** The canonical form of a value. */
export function canonical(value: unknown): unknown {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return String(value);
    const rounded = Math.round(value * 1e9) / 1e9;
    return rounded === 0 ? 0 : rounded;
  }
  if (value instanceof Map) return [...value].map(([k, v]) => [canonical(k), canonical(v)]);
  if (value instanceof Set) return [...value].map(canonical);
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      const v: unknown = Reflect.get(value, key);
      if (v !== undefined) out[key] = canonical(v);
    }
    return out;
  }
  return value;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The SHA-256 digest, in hex, of the canonical JSON of the outputs. */
export async function digestOf(outputs: unknown): Promise<string> {
  return sha256(JSON.stringify(canonical(outputs)));
}
