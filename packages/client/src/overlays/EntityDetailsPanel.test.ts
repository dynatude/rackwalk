// `copyIdentifier` of the Copy identifier control (hall-polish task 22.6; Req 19.1, 19.3). The
// control's announcement, 2-second statement, and selection are DOM tests of task 22.10.

import { describe, expect, it } from "vitest";
import { copyIdentifier } from "./EntityDetailsPanel.js";

describe("copyIdentifier", () => {
  it("writes the shown identifier and reports it copied", async () => {
    const written: string[] = [];
    const result = await copyIdentifier("i-0abc", {
      writeText: async (text) => {
        written.push(text);
      },
    });
    expect(result).toBe("copied");
    expect(written).toEqual(["i-0abc"]);
  });

  it("reports a refusal where the clipboard rejects, throws, or is absent", async () => {
    const rejects = { writeText: () => Promise.reject(new Error("NotAllowedError")) };
    const throws = {
      writeText: (): Promise<void> => {
        throw new Error("NotAllowedError");
      },
    };
    expect(await copyIdentifier("i-0abc", rejects)).toBe("refused");
    expect(await copyIdentifier("i-0abc", throws)).toBe("refused");
    expect(await copyIdentifier("i-0abc", undefined)).toBe("refused");
  });
});
