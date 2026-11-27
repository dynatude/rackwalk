// Compile-time checks that a contract type is JSON data. The contract sends some types to
// Rackwalk_Clients as JSON, and keeps others as data so that they can be validated and compared.
// These types hold no runtime code; `tsc` evaluates them during build and typecheck.

/**
 * The JSON-compatible type with the shape of `T`: each function, symbol, or bigint, at any depth,
 * becomes `never`. Strings (including branded strings), numbers, booleans, null, and undefined
 * (an absent optional property) stay as they are; arrays, tuples, and objects are mapped member by
 * member.
 */
export type JsonCompatible<T> = T extends string | number | boolean | null | undefined
  ? T
  : T extends (...args: never[]) => unknown
    ? never
    : T extends readonly unknown[]
      ? { [I in keyof T]: JsonCompatible<T[I]> }
      : T extends object
        ? { [K in keyof T]: JsonCompatible<T[K]> }
        : never;

/** `true` when `T` holds only JSON values at every depth, `false` otherwise. */
export type IsJson<T> = [T] extends [JsonCompatible<T>] ? true : false;

/**
 * Compiles only when `T` is `true`. `type Check = ExpectTrue<IsJson<SomeType>>` fails to compile
 * when `SomeType` holds a function, so the check runs in every build.
 */
export type ExpectTrue<T extends true> = T;

// Self-tests of IsJson, checked in every build.
// biome-ignore lint/correctness/noUnusedVariables: compile-time self-test, read by tsc only.
type AcceptsData = ExpectTrue<
  IsJson<{ name: string & { readonly brand: "Name" }; list: number[]; pair: [string, boolean] }>
>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time self-test, read by tsc only.
type AcceptsOptionalAndNull = ExpectTrue<IsJson<{ absent?: string; empty: null }>>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time self-test, read by tsc only.
type RejectsFunctionProperty = ExpectTrue<IsJson<{ run: () => void }> extends false ? true : false>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time self-test, read by tsc only.
type RejectsMethod = ExpectTrue<IsJson<{ list: { run(): void }[] }> extends false ? true : false>;
// biome-ignore lint/correctness/noUnusedVariables: compile-time self-test, read by tsc only.
type RejectsBigint = ExpectTrue<IsJson<{ big: bigint }> extends false ? true : false>;
