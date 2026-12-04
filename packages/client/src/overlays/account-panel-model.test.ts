import type { CloudIdentityStatus, ConnectionId } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_PANEL_TEXTS,
  accountRows,
  type ConnectionAttempt,
  identityChangeTexts,
} from "./account-panel-model.js";

const LAB = "lab" as ConnectionId;
const PROD = "prod" as ConnectionId;
const SIGN_IN = { method: "simulated", displayName: "Simulated sign-in" } as const;

function status(
  connectionId: ConnectionId,
  state: CloudIdentityStatus["state"],
  extra: Partial<CloudIdentityStatus> = {},
): CloudIdentityStatus {
  return { connectionId, connectionName: connectionId, signIn: SIGN_IN, state, ...extra };
}

describe("accountRows (Req 3.1, 3.10, 3.11)", () => {
  it("gives each Cloud_Identity state its status text and control", () => {
    const rows = accountRows(
      [
        status(LAB, "connected", { identityName: "Ana" }),
        status(PROD, "expired", { identityName: "Ana@prod" }),
        status("none" as ConnectionId, "none"),
        status("plain" as ConnectionId, "none", { signIn: null }),
      ],
      new Map(),
    );
    expect(
      rows.map((row) => [row.statusText, row.action?.kind ?? null, row.action?.label]),
    ).toEqual([
      ["Connected as Ana.", "disconnect", "Disconnect"],
      [
        "Ana@prod has expired. You must sign in at the provider again.",
        "reconnect",
        "Sign in at the provider again",
      ],
      ["Not connected.", "connect", "Connect with Simulated sign-in"],
      ["This Cloud_Connection offers no cloud sign-in.", null, undefined],
    ]);
  });

  it("shows the provider's reason, the pending note, and the blocked-popup link", () => {
    const attempts = new Map<ConnectionId, ConnectionAttempt>([
      [LAB, { pending: false, disconnecting: false, failure: "Access denied by the provider." }],
      [PROD, { pending: true, disconnecting: false, blockedStartUrl: "https://r.example/x" }],
    ]);
    const [lab, prod] = accountRows([status(LAB, "none"), status(PROD, "none")], attempts);
    expect(lab?.failureText).toBe("The cloud sign-in failed: Access denied by the provider.");
    expect(lab?.progressText).toBeUndefined();
    expect(prod?.progressText).toBe(ACCOUNT_PANEL_TEXTS.pending);
    expect(prod?.blockedStartUrl).toBe("https://r.example/x");
  });

  it("shows the no-reader reason where the status carries noReader (keyless-connections Req 2.12)", () => {
    const [lab, prod] = accountRows(
      [status(LAB, "none", { noReader: true }), status(PROD, "none")],
      new Map(),
    );
    expect(lab?.noReaderText).toBe("Nobody who can read this account is connected.");
    expect(lab?.action?.kind).toBe("connect");
    expect(prod?.noReaderText).toBeUndefined();
  });
});

describe("identityChangeTexts", () => {
  it("speaks a connect, an expiry, and a disconnect, and nothing for an unchanged row", () => {
    const before = [status(LAB, "none"), status(PROD, "connected", { identityName: "Ana" })];
    expect(identityChangeTexts(before, before)).toEqual([]);
    expect(
      identityChangeTexts(before, [
        status(LAB, "connected", { identityName: "Bo" }),
        status(PROD, "expired", { identityName: "Ana" }),
      ]),
    ).toEqual([
      "Cloud identity connected for lab as Bo.",
      "The cloud identity for prod has expired. Sign in at the provider again.",
    ]);
    expect(identityChangeTexts(before, [status(LAB, "none"), status(PROD, "none")])).toEqual([
      "Cloud identity disconnected for prod.",
    ]);
  });
});
