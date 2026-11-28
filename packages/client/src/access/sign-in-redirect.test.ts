// `signInUrl` keeps the current path and query as `returnTo` (access-and-audit Req 1.11).
import { describe, expect, it } from "vitest";
import { signInUrl } from "./sign-in-redirect.js";

function returnToOf(url: string): string | null {
  return new URL(url, "https://rackwalk.test").searchParams.get("returnTo");
}

describe("signInUrl", () => {
  it("points at the sign-in route with the path and query as returnTo", () => {
    const url = signInUrl({ pathname: "/halls/a b", search: "?hall=sim-1%2Feu&x=1" });
    expect(url.startsWith("/auth/sign-in?returnTo=")).toBe(true);
    expect(returnToOf(url)).toBe("/halls/a b?hall=sim-1%2Feu&x=1");
  });

  it("returns to the root path without a query", () => {
    expect(signInUrl({ pathname: "/", search: "" })).toBe("/auth/sign-in?returnTo=%2F");
    expect(returnToOf(signInUrl({ pathname: "/", search: "?" }))).toBe("/");
  });

  it("returns to / for a path that does not start with /", () => {
    expect(returnToOf(signInUrl({ pathname: "", search: "" }))).toBe("/");
  });
});
