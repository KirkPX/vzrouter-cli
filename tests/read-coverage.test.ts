import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterClient } from "../src/client.js";
import { createClient } from "../src/cli/client-helpers.js";
import { callCommand, paramGetCommand } from "../src/cli/commands/call.js";
import { logsCommand } from "../src/cli/commands/logs.js";
import { BODY_READS, EMPTY_READS, PUBLIC_READS } from "../src/endpoints.js";
import type { TransportRequest } from "../src/transport.js";

vi.mock("../src/cli/client-helpers.js", () => ({ createClient: vi.fn() }));

const requests: TransportRequest[] = [];
const binary = Buffer.from([0x00, 0x80, 0xff, 0x0a]);
const logTimes = { start: "2026-01-02T03:04:05", end: "2026-01-02T09:04:05" };
let status = 200;
let reply: unknown;
let stdout: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  requests.length = 0;
  status = 200;
  reply = { observed: true };
  stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.mocked(createClient).mockImplementation(() => new RouterClient({
    baseUrl: "https://router.test",
    apiKey: "fake-password",
    transport: async (request) => {
      requests.push(request);
      const path = new URL(request.url).pathname;
      const headers: Record<string, string> = {};
      if (path === "/CRSP/open/getLoginToken") return { status: 200, statusText: "", headers, body: "{}" };
      if (path === "/CRSP/open/login") {
        headers["set-cookie"] = "SESSION=fake; Path=/";
        return { status: 200, statusText: "", headers, body: "{}" };
      }
      if (path === "/CreateXSRFToken") {
        headers["x-xsrf-token"] = "fake-token";
        return { status: 200, statusText: "", headers, body: "{}" };
      }
      return {
        status, statusText: "", headers,
        body: status === 204 ? "" : JSON.stringify(reply),
        ...(request.binary ? { bytes: binary } : {}),
      };
    },
  }));
});

afterEach(() => vi.restoreAllMocks());

function expectRequest(endpoint: string, body?: unknown, authenticated = true): void {
  const request = requests.at(-1);
  expect(request).toMatchObject({ url: `https://router.test/CRSP/${endpoint}`, method: "POST" });
  expect(request?.body).toBe(body === undefined ? undefined : JSON.stringify(body));
  expect(request?.headers.Cookie).toBe(authenticated ? "SESSION=fake" : undefined);
  expect(request?.headers["x-xsrf-token"]).toBe(authenticated ? "fake-token" : undefined);
  expect(requests).toHaveLength(authenticated ? 4 : 1);
}

// Request fields from the admin page. A poll checks the result of a prior operation.
const requestBodies: Record<string, unknown[]> = {
  getBackhaulLogs: [undefined, { deviceType: 1 }],
  getBroadbandIpStatus: [undefined, { ip: "192.0.2.1" }],
  getFirmwareUpgradeStatus: [{ kind: 0 }],
  getLogs: [{
    logType: "wifi", limit: 100, offset: 0, requestId: "test-request",
    startDateTime: logTimes.start, endDateTime: logTimes.end,
  }],
  getVendorClassTable: [undefined, { isConnList: true, filterGuestDevices: true }, {
    isConnList: true, isIpv4AddressDistribution: true,
  }],
  getWifiDetailsByNetworkType: [{ networkType: 2 }],
  pollDateAndTimeSettings: [{ timeZone: "GMT0", isAutoOn: true }],
  pollRadioSettings: [{ settingsUpdateList: [{ alias: "WLAN_24G", enabled: true }] }],
  pollUpnpConfig: [{ enabled: true, autoCleanEnabled: false }],
  pollWifiDetails: [{ networkType: 2, wifiInfoList: [{ radioAlias: "WLAN_24G", radioEnabled: true }] }],
  "tr181/getParameterValues": [{ parameters: ["Device.DeviceInfo.HostName"], reportFormat: "NameValuePair" }],
};

describe("admin-page read requests", () => {
  it.each(EMPTY_READS)("sends %s without a body", async (endpoint) => {
    await callCommand(endpoint, { json: true, readOnly: true });
    expectRequest(endpoint);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual(reply);
  });

  it.each(PUBLIC_READS)("calls %s without signing in", async (endpoint) => {
    await callCommand(endpoint, { json: true, readOnly: true });
    expectRequest(endpoint, undefined, false);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual(reply);
  });

  it("has a fixture for each read with request fields", () => {
    expect(Object.keys(requestBodies).sort()).toEqual([...BODY_READS].sort());
  });

  it.each(Object.entries(requestBodies).flatMap(([endpoint, bodies]) =>
    bodies.map((body) => ({ endpoint, body }))
  ))("sends $endpoint with the admin page's request fields", async ({ endpoint, body }) => {
    await callCommand(endpoint, { json: true, readOnly: true, data: JSON.stringify(body) });
    expectRequest(endpoint, body);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual(reply);
  });

  it("uses the router's name and value request format for param get", async () => {
    await paramGetCommand(["Device.DeviceInfo.HostName"], { json: true });
    expectRequest("tr181/getParameterValues", requestBodies["tr181/getParameterValues"]![0]);
  });

  it("reports an idle speed test when the router returns 405", async () => {
    status = 405;
    await callCommand("getNodeSpeedTestResult", { json: true, readOnly: true });
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual({ state: "not-started" });
  });

  it("reports the router's failure from a previous speed test", async () => {
    status = 500;
    reply = { errorMsg: "Speed test server timed out." };
    await expect(callCommand("getNodeSpeedTestResult", { json: true, readOnly: true }))
      .rejects.toThrow("Speed test server timed out.");
    expectRequest("getNodeSpeedTestResult");
  });

  it.each(["getUncatalogued", "open/unknown", "updateNetworkConnections/4", "updateParentalControlRule/7"])(
    "refuses %s in read-only mode before sending a request", async (endpoint) => {
      await expect(callCommand(endpoint, { json: true, readOnly: true, yes: true })).rejects.toThrow("Read-only");
      expect(requests).toEqual([]);
    }
  );

  it.each(["open/getLoginToken", "open/login", "logout"])("leaves %s to the session commands", async (endpoint) => {
    await expect(callCommand(endpoint, { json: true, readOnly: true })).rejects.toThrow("sign-in or sign-out command");
    expect(requests).toEqual([]);
  });
});

describe("router log reads", () => {
  it("uses a fresh string request ID and accepts an empty page", async () => {
    const options = { ...logTimes, json: true, limit: 42, offset: 9 };
    status = 204;
    const observed = [];
    for (let i = 0; i < 2; i++) {
      await logsCommand("wifi", options);
      const body = JSON.parse(requests.at(-1)!.body!);
      expect(body).toEqual({
        logType: "wifi", limit: 42, offset: 9, requestId: expect.any(String),
        startDateTime: logTimes.start, endDateTime: logTimes.end,
      });
      observed.push(body.requestId);
    }
    expect(new Set(observed).size).toBe(2);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual({ logs: "" });
  });

  it("refuses an invalid calendar date before contacting the router", async () => {
    await expect(logsCommand("system", {
      ...logTimes, start: "2026-02-30T03:04:05", limit: 100, offset: 0,
    })).rejects.toThrow("router-local");
    expect(requests).toEqual([]);
  });

  it("refuses an unexpected response shape", async () => {
    reply = { logs: 47 };
    await expect(logsCommand("system", { ...logTimes, limit: 100, offset: 0 })).rejects.toThrow("unexpected format");
  });
});

describe("binary router reads", () => {
  it("refuses a backup export body that would share stdin with the password", async () => {
    await expect(callCommand("exportManualSave", {
      out: "backup.cfg", backupPassword: true, data: "-",
    })).rejects.toThrow("empty request body");
    expect(requests).toEqual([]);
  });

  it.each([
    ["debugInformation", undefined, undefined],
    ["downloadBackhaulLogs", { deviceType: 0 }, { deviceType: 0 }],
    ["downloadLogs", 6, { logType: "wifi" }],
    ["exportManualSave", undefined, undefined],
  ])("saves %s as bytes in a private file", async (endpoint, body, expectedBody) => {
    const folder = mkdtempSync(join(tmpdir(), "vzrouter-download-"));
    const out = join(folder, "fixture é router data.bin");
    try {
      await callCommand(endpoint, { json: true, readOnly: true, out, data: JSON.stringify(body) });
      expectRequest(endpoint, expectedBody);
      expect(requests.at(-1)).toMatchObject({ binary: true, headers: { Responsetype: "blob" } });
      expect(readFileSync(out)).toEqual(binary);
      if (process.platform !== "win32") expect(statSync(out).mode & 0o777).toBe(0o600);
      expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toEqual({ file: out, bytes: binary.length });

      writeFileSync(out, "existing data");
      await expect(callCommand(endpoint, { json: true, readOnly: true, out, data: JSON.stringify(body) }))
        .rejects.toThrow("Cannot save the download");
      expect(readFileSync(out, "utf-8")).toBe("existing data");
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
