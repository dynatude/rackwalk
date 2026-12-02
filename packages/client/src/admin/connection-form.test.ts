// Unit tests of the Cloud_Connection form model (administration tasks.md, task 14.7; Req 1.2,
// 1.3, 1.12): a change request holds only the changed fields, blank credentials are left out, and
// out-of-range values are flagged with the range.
import type { ConnectionId, ConnectionView } from "@rackwalk/contract";
import { describe, expect, it } from "vitest";
import {
  changeConnectionForm,
  type ExtensionSimulationCounts,
  formIssues,
  hasChanges,
  newConnectionForm,
  saveRequest,
  setCount,
  setText,
  type TextFieldId,
} from "./connection-form.js";

const declared: ExtensionSimulationCounts[] = [
  { extension: "network", counts: [{ name: "switchesPerRegion", min: 0, max: 10, default: 2 }] },
];

const simView: ConnectionView = {
  id: "sim-1" as ConnectionId,
  name: "Lab",
  adapterType: "simulated",
  simSettings: {
    seed: 7,
    regionCount: 1,
    availabilityZonesPerRegion: 2,
    hostsPerAvailabilityZone: 4,
    vmsPerAvailabilityZone: 20,
    faultRate: 5,
    faultDuration: 60_000,
    extensionCounts: { network: { switchesPerRegion: 3 } },
  },
  capabilityRemovals: [],
  excludedResourceTypes: ["AWS::S3::Bucket"],
  credentialNames: [],
  definedInConfiguration: false,
};

const azureView: ConnectionView = {
  id: "az-1" as ConnectionId,
  name: "Prod",
  adapterType: "azure",
  capabilityRemovals: [],
  excludedResourceTypes: [],
  credentialNames: ["tenantId", "clientId", "clientSecret", "subscriptionId"],
  cloudSignIn: { options: { tenantId: "t-1", clientId: "c-1" }, secretNames: ["clientSecret"] },
  definedInConfiguration: false,
};

describe("a change request (Req 1.3)", () => {
  it("holds nothing but the adapter type when nothing changed", () => {
    const form = changeConnectionForm(simView, declared);
    expect(saveRequest(form)).toEqual({ adapterType: "simulated" });
    expect(hasChanges(form)).toBe(false);
  });

  it("holds only the changed name", () => {
    const form = setText(changeConnectionForm(simView, declared), "name", " Lab 2 ");
    expect(saveRequest(form)).toEqual({ adapterType: "simulated", name: "Lab 2" });
    expect(hasChanges(form)).toBe(true);
  });

  it("sends the Simulated_Adapter settings whole, in seconds, when one of them changed", () => {
    const form = setText(changeConnectionForm(simView, declared), "sim.faultRate", "6");
    expect(saveRequest(form)).toEqual({
      adapterType: "simulated",
      simulated: {
        hideHosts: false,
        seed: 7,
        regionCount: 1,
        availabilityZonesPerRegion: 2,
        hostsPerAvailabilityZone: 4,
        vmsPerAvailabilityZone: 20,
        faultRate: 6,
        faultDurationSeconds: 60,
        extensionCounts: { network: { switchesPerRegion: 3 } },
        // The value in effect, the default where the view gives none (hall-polish Req 26.1).
        activityIntervalSeconds: 60,
      },
    });
  });

  it("sends the excluded resource types only when the list changed", () => {
    const base = changeConnectionForm(simView, declared);
    const sameList = setText(base, "excludedResourceTypes", "  AWS::S3::Bucket  \n\n");
    expect(saveRequest(sameList)).toEqual({ adapterType: "simulated" });

    const changed = setText(base, "excludedResourceTypes", "AWS::S3::Bucket\nAWS::EC2::Volume");
    expect(saveRequest(changed)).toEqual({
      adapterType: "simulated",
      excludedResourceTypes: ["AWS::S3::Bucket", "AWS::EC2::Volume"],
    });
  });

  it("holds only the changed Cloud_Sign_In option", () => {
    const form = setText(changeConnectionForm(azureView, []), "signInOption.clientId", "c-2");
    expect(saveRequest(form)).toEqual({
      adapterType: "azure",
      cloudSignIn: { options: { clientId: "c-2" } },
    });
  });
});

describe("blank credentials (Req 1.3)", () => {
  it("are left out of a change, so the stored ones are kept", () => {
    const blank = setText(changeConnectionForm(azureView, []), "credential.tenantId", "   ");
    expect(saveRequest(blank)).toEqual({ adapterType: "azure" });
    expect(formIssues(blank, [])).toEqual([]);

    const one = setText(blank, "credential.clientSecret", "new-secret");
    expect(saveRequest(one)).toEqual({
      adapterType: "azure",
      credentials: { clientSecret: "new-secret" },
    });
  });

  it("are left out of a create", () => {
    let form = newConnectionForm("aws", []);
    form = setText(form, "name", "AWS prod");
    form = setText(form, "credential.accessKeyId", "AKIAEXAMPLE");
    form = setText(form, "credential.secretAccessKey", "secret-value");
    form = setText(form, "signInOption.region", "eu-west-1");
    form = setText(form, "signInOption.issuerUrl", "https://example.awsapps.com/start");
    form = setText(form, "signInOption.accountId", "123456789012");

    const body = saveRequest(form);
    expect(body.credentials).toEqual({
      accessKeyId: "AKIAEXAMPLE",
      secretAccessKey: "secret-value",
    });
    expect(body.cloudSignIn).toEqual({
      options: {
        region: "eu-west-1",
        issuerUrl: "https://example.awsapps.com/start",
        accountId: "123456789012",
      },
    });
    expect(formIssues(form, [])).toEqual([]);
  });
});

describe("out-of-range values (Req 1.2, 1.12)", () => {
  function simulatedForm(values: Record<string, string>, count: string) {
    let form = setText(newConnectionForm("simulated", declared), "name", "Lab");
    for (const [key, value] of Object.entries(values)) {
      form = setText(form, `sim.${key}` as TextFieldId, value);
    }
    return setCount(form, "network", "switchesPerRegion", count);
  }

  it("are flagged with the setting and its range", () => {
    const form = simulatedForm(
      { seed: "-1", faultRate: "1001", operationDelaySeconds: "2.5" },
      "11",
    );
    expect(formIssues(form, declared)).toEqual([
      {
        field: "sim.seed",
        message: "The Simulated_Adapter seed must be a whole number from 0 to 4,294,967,295",
      },
      { field: "sim.faultRate", message: "Fault_Rate must be a number from 0 to 1,000 per minute" },
      {
        field: "sim.operationDelaySeconds",
        message: "Operation_Delay must be a whole number from 0 to 600 seconds",
      },
      {
        field: "count.network.switchesPerRegion",
        message: "The network count switchesPerRegion must be a whole number from 0 to 10",
      },
    ]);
  });

  it("are not flagged at the ends of the range", () => {
    const form = simulatedForm(
      { seed: "4294967295", faultRate: "1000", operationDelaySeconds: "600" },
      "10",
    );
    expect(formIssues(form, declared)).toEqual([]);
  });
});

describe("the Activity_Interval (hall-polish Req 26.1, 26.2)", () => {
  it("is flagged outside 0 and the range of each adapter type", () => {
    const cases = [
      ["simulated", "5", "Activity_Interval must be 0 or a whole number from 10 to 3,600 seconds"],
      ["aws", "60", "Activity_Interval must be 0 or a whole number from 300 to 3,600 seconds"],
      ["azure", "3601", "Activity_Interval must be 0 or a whole number from 300 to 3,600 seconds"],
      ["aws", "300.5", "Activity_Interval must be 0 or a whole number from 300 to 3,600 seconds"],
    ] as const;
    for (const [adapterType, value, message] of cases) {
      const form = setText(newConnectionForm(adapterType, []), "activityIntervalSeconds", value);
      expect(
        formIssues(form, []).filter((issue) => issue.field === "activityIntervalSeconds"),
      ).toEqual([{ field: "activityIntervalSeconds", message }]);
    }
    for (const [adapterType, value] of [
      ["simulated", "0"],
      ["simulated", "10"],
      ["aws", "0"],
      ["aws", "300"],
      ["azure", "3600"],
      ["azure", ""],
    ] as const) {
      const form = setText(newConnectionForm(adapterType, []), "activityIntervalSeconds", value);
      expect(formIssues(form, []).some((issue) => issue.field === "activityIntervalSeconds")).toBe(
        false,
      );
    }
  });

  it("goes into the Simulated_Adapter settings or beside them, and a change sends it only when changed", () => {
    const sim = setText(newConnectionForm("simulated", []), "activityIntervalSeconds", "0");
    expect(saveRequest(sim)).toMatchObject({ simulated: { activityIntervalSeconds: 0 } });

    const aws = setText(newConnectionForm("aws", []), "activityIntervalSeconds", "600");
    expect(saveRequest(aws)).toMatchObject({ activityIntervalSeconds: 600 });
    expect("activityIntervalSeconds" in saveRequest(newConnectionForm("aws", []))).toBe(false);

    const stored = changeConnectionForm({ ...azureView, activityIntervalSeconds: 900 }, []);
    expect(stored.values.activityIntervalSeconds).toBe("900");
    expect(saveRequest(stored)).toEqual({ adapterType: "azure" });
    expect(saveRequest(setText(stored, "activityIntervalSeconds", ""))).toEqual({
      adapterType: "azure",
    });
    expect(saveRequest(setText(stored, "activityIntervalSeconds", "0"))).toEqual({
      adapterType: "azure",
      activityIntervalSeconds: 0,
    });
  });
});
