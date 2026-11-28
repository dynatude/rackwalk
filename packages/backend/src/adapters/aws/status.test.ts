import { describe, expect, it } from "vitest";
import { awsEventIsScheduled, awsStatus } from "./status.js";

describe("awsStatus", () => {
  it("reports fault where any status check is impaired", () => {
    expect(awsStatus({ instanceCheck: "impaired", systemCheck: "ok" })).toBe("fault");
    expect(awsStatus({ instanceCheck: "ok", systemCheck: "impaired" })).toBe("fault");
    expect(awsStatus({ ebsCheck: "impaired" })).toBe("fault");
  });

  it("prefers fault over a scheduled event", () => {
    expect(awsStatus({ systemCheck: "impaired", events: [{ code: "instance-retirement" }] })).toBe(
      "fault",
    );
  });

  it("reports warning where AWS has scheduled an event", () => {
    expect(
      awsStatus({
        instanceCheck: "ok",
        systemCheck: "ok",
        events: [{ code: "system-reboot", description: "scheduled reboot" }],
      }),
    ).toBe("warning");
    expect(awsStatus({ events: [{ code: "instance-retirement" }] })).toBe("warning");
  });

  it("reports ok otherwise, an undetermined check included", () => {
    expect(awsStatus({})).toBe("ok");
    expect(awsStatus({ instanceCheck: "ok", systemCheck: "ok", ebsCheck: "ok" })).toBe("ok");
    expect(awsStatus({ instanceCheck: "insufficient-data", systemCheck: "initializing" })).toBe(
      "ok",
    );
    expect(awsStatus({ instanceCheck: "not-applicable", events: [] })).toBe("ok");
  });

  it("ignores events that have completed or been canceled", () => {
    const ended = [
      { code: "system-reboot", description: "[Completed] scheduled reboot" },
      { code: "instance-stop", description: "[Canceled] scheduled stop" },
    ];
    expect(ended.some(awsEventIsScheduled)).toBe(false);
    expect(awsStatus({ events: ended })).toBe("ok");
  });
});
