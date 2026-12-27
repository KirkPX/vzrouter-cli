// `vzrouter doctor` and `doctor --repair` against a fake router. createClient is
// replaced with a RouterClient on a fake transport, so no request leaves this process.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createClient } from "../src/cli/client-helpers.js";
import { doctorCommand, type DoctorOptions } from "../src/cli/commands/doctor.js";
import { RouterClient, type WifiBand } from "../src/client.js";
import type { Finding } from "../src/diagnose.js";
import type { TransportRequest, TransportResponse } from "../src/transport.js";

vi.mock("../src/cli/client-helpers.js", () => ({ createClient: vi.fn() }));

const FINGERPRINT = Array.from({ length: 32 }, () => "AB").join(":");
const NETWORK_TYPE = { primary: 0, guest: 1, iot: 2 } as const;

function band(radioAlias: string, ssid: string): WifiBand {
  return { radioAlias, radioEnabled: true, ssid, key: "not-a-real-key", enabled: true, securityType: 2 };
}

/** A router with three networks. The IoT network was renamed, and so was the main one. */
function fakeRouter() {
  const wifi: Record<number, WifiBand[]> = {
    [NETWORK_TYPE.primary]: [band("WLAN_24G", "Renamed Main"), band("WLAN_5G", "Renamed Main")],
    [NETWORK_TYPE.guest]: [band("WLAN_24G", "MyHome Guest")],
    [NETWORK_TYPE.iot]: [band("WLAN_24G", "MyHome IoT Old"), band("WLAN_5G", "MyHome IoT Old")],
  };
  const updates: { networkType: number; wifiInfoList: WifiBand[] }[] = [];

  async function transport(req: TransportRequest): Promise<TransportResponse> {
    const endpoint = new URL(req.url).pathname.replace(/^\/CRSP\//, "");
    const body = req.body ? (JSON.parse(req.body) as Record<string, unknown>) : {};
    let json: unknown = {};
    const headers: Record<string, string> = {};
    if (endpoint === "open/login") headers["set-cookie"] = "SESSION=test; Path=/";
    else if (endpoint === "/CreateXSRFToken") headers["x-xsrf-token"] = "token";
    else if (endpoint === "getRouterDetails") json = { upTime: 10 * 86_400, deviceModel: "TEST" };
    else if (endpoint === "getDeviceDetails") json = { deviceList: [{ mac: "AA:BB:CC:00:11:22", deviceName: "Plug", status: 1 }] };
    else if (endpoint === "getWifiDetailsByNetworkType") json = { wifiInfoList: structuredClone(wifi[body.networkType as number]) };
    else if (endpoint === "updateWifiDetailsByNetworkType") {
      const update = body as { networkType: number; wifiInfoList: WifiBand[] };
      updates.push(update);
      wifi[update.networkType] = update.wifiInfoList;
    }
    return { status: 200, statusText: "OK", headers, body: JSON.stringify(json) };
  }

  return { transport, updates, wifi };
}

let router: ReturnType<typeof fakeRouter>;
let dir: string;
const saved = { config: process.env.VZROUTER_CLI_CONFIG_FILE, password: process.env.VZROUTER_PASSWORD };

beforeEach(() => {
  router = fakeRouter();
  vi.mocked(createClient).mockClear();
  vi.mocked(createClient).mockImplementation(
    () => new RouterClient({ baseUrl: "https://router.test", apiKey: "test-password", transport: router.transport })
  );
  // A settings file of this test's own, so test files running at once do not share one.
  dir = mkdtempSync(path.join(tmpdir(), "vzrouter-doctor-"));
  const config = path.join(dir, "config.json");
  writeFileSync(
    config,
    JSON.stringify({
      certFingerprint: FINGERPRINT,
      expect: { primary: { name: "MyHome" }, iot: { name: "MyHome IoT", enabled: true } },
    })
  );
  process.env.VZROUTER_CLI_CONFIG_FILE = config;
  process.env.VZROUTER_PASSWORD = "test-password";
});

afterEach(() => {
  process.env.VZROUTER_CLI_CONFIG_FILE = saved.config;
  process.env.VZROUTER_PASSWORD = saved.password;
  process.exitCode = undefined;
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

type Report = { ok: boolean; cli: string; findings: Finding[]; devices: { mac: string }[] };

/** Run doctor in JSON mode and return the one document it prints. */
async function doctor(opts: DoctorOptions): Promise<Report> {
  const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await doctorCommand({ json: true, settleSeconds: 0, ...opts });
  expect(log).toHaveBeenCalledOnce();
  return JSON.parse(log.mock.calls[0]![0] as string) as Report;
}

const renamed = (report: Report, network: string) =>
  report.findings.filter((f) => f.id === "router.network-renamed" && f.fix?.params?.network === network);

describe("doctor against the router", () => {
  it("reports the renamed networks and the devices, and changes nothing", async () => {
    const report = await doctor({});
    expect(report.ok).toBe(false);
    expect(report.cli).toBe("vzrouter");
    expect(renamed(report, "iot")).toHaveLength(2);
    expect(renamed(report, "primary")).toHaveLength(2);
    expect(report.devices.map((d) => d.mac)).toEqual(["aa:bb:cc:00:11:22"]);
    expect(router.updates).toEqual([]);
    expect(process.exitCode).toBe(1);
  });

  it("never puts the password in its output", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    await doctorCommand({ json: true, settleSeconds: 0 });
    expect(String(log.mock.calls[0]![0])).not.toContain("test-password");
  });
});

describe("doctor --repair", () => {
  it("--dry-run changes nothing", async () => {
    const report = await doctor({ repair: true, dryRun: true });
    expect(router.updates).toEqual([]);
    for (const f of renamed(report, "iot")) expect(f.repair).toMatchObject({ attempted: false, result: "skipped", detail: "dry run" });
  });

  it("in JSON mode without --yes, skips each fix with \"needs --yes\"", async () => {
    const report = await doctor({ repair: true });
    expect(router.updates).toEqual([]);
    const iot = renamed(report, "iot");
    expect(iot.length).toBeGreaterThan(0);
    for (const f of iot) expect(f.repair).toMatchObject({ attempted: false, result: "skipped", detail: "needs --yes" });
  });

  it("--yes renames the IoT network and never touches the main one", async () => {
    const report = await doctor({ repair: true, yes: true });

    const iotUpdates = router.updates.filter((u) => u.networkType === NETWORK_TYPE.iot);
    expect(router.updates.some((u) => u.networkType === NETWORK_TYPE.primary)).toBe(false);
    expect(iotUpdates.length).toBeGreaterThan(0);
    // Every band of the IoT network is sent each time, so no band is reset.
    for (const u of iotUpdates) expect(u.wifiInfoList).toHaveLength(2);
    expect(router.wifi[NETWORK_TYPE.iot]!.map((b) => b.ssid)).toEqual(["MyHome IoT", "MyHome IoT"]);
    expect(router.wifi[NETWORK_TYPE.primary]!.map((b) => b.ssid)).toEqual(["Renamed Main", "Renamed Main"]);

    const fixed = report.findings.filter((f) => f.repair?.result === "fixed");
    expect(fixed.length).toBeGreaterThan(0);
    for (const f of fixed) expect(f.status).toBe("ok");
    for (const f of renamed(report, "primary")) {
      expect(f.status).toBe("fail");
      expect(f.repair).toMatchObject({ attempted: false, result: "skipped" });
    }
    // The main network still differs, so doctor still fails.
    expect(report.ok).toBe(false);
  });

  it("calls updateWifi once when only one IoT band was renamed", async () => {
    router.wifi[NETWORK_TYPE.iot] = [band("WLAN_24G", "MyHome IoT Old"), band("WLAN_5G", "MyHome IoT")];
    const spy = vi.spyOn(RouterClient.prototype, "updateWifi");
    await doctor({ repair: true, yes: true });
    expect(spy).toHaveBeenCalledOnce();
    expect(spy.mock.calls[0]![0]).toBe("iot");
  });

  it("refuses with --read-only before it signs in", async () => {
    await expect(doctorCommand({ json: true, repair: true, yes: true, readOnly: true, settleSeconds: 0 })).rejects.toThrow(
      "Read-only mode is on"
    );
    expect(createClient).not.toHaveBeenCalled();
    expect(router.updates).toEqual([]);
  });
});
