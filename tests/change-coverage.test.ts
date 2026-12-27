import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterClient } from "../src/client.js";
import { createClient } from "../src/cli/client-helpers.js";
import { callCommand } from "../src/cli/commands/call.js";
import { CHANGE_ENDPOINTS } from "../src/endpoints.js";
import type { TransportRequest } from "../src/transport.js";

vi.mock("../src/cli/client-helpers.js", () => ({ createClient: vi.fn() }));

const mac = "02:00:00:00:00:01";
const address = "192.0.2.10";
const scope = "lab-fixture";

// Representative requests from the admin page. Values are for the fake router.
const requestsByEndpoint: Record<string, unknown> = {
  addRoutingTable: { destination: "192.0.2.0", gateway: address },
  checkForUpdates: undefined,
  clearBackhaulLogs: undefined,
  clearInactiveDevice: undefined,
  clearLogs: { logType: "wifi" },
  createAccessControlRules: { networkDevice: [mac], enabled: true },
  createIpv6Pinhole: { name: scope, enabled: true },
  createNetWorkObjectRules: { name: scope, deviceList: [mac] },
  createParentalControlRule: { name: scope, allowDuring: true },
  createPortMappingRule: { name: scope, externalPortRange: [8443] },
  createPortTriggeringRule: { name: scope, enabled: true },
  createPortforwardingRule: { name: scope, ipAddress: address },
  createSchedulerRules: { name: scope, schedules: [], active: 1 },
  createStaticConnection: { macAddress: mac, ipv4Address: address },
  createStaticNatRules: [{ name: scope, enabled: true }],
  "deleteAccessControlRules/7": undefined,
  deleteAutoBackupFiles: undefined,
  deleteDynamicDnsEntry: { objPath: "Device.DynamicDNS.Client.1." },
  "deleteIpv6Pinhole/7": undefined,
  "deleteNetWorkObjectRules/7": undefined,
  "deleteParentalControlRule/7": undefined,
  "deletePortMappingRule/7": undefined,
  "deletePortTriggeringRule/7": undefined,
  "deletePortforwardingRule/7": undefined,
  "deleteSchedulerRules/7": undefined,
  deleteStaticNatRules: [7],
  performChannelScan: undefined,
  releaseOrRenewIpv6DhcpLease: { action: 1 },
  restoreAutoSave: { restoreAutoSavedConfigFile: scope, restoreOption: 1 },
  restoreManualSave: { restoreManualSave: true },
  saveLogs: { logList: [] },
  set5gSlicedDevices: { deviceMacList: [mac] },
  setCwmpSettings: { periodicInformInterval: 3600 },
  setDeviceRole: { role: 1 },
  setSSHStatus: { enabled: false },
  startIPPing: { host: address },
  startNodeSpeedTest: { ipAddress: address },
  "tr181/deleteTR181object": { objectName: "Device.IP.Interface.100." },
  "tr181/updateParameterValues": { nameValuePairs: { "Device.DeviceInfo.HostName": scope } },
  updateAccessControlRules: { accessControlId: "7", enabled: true },
  updateAutoSave: { autoBackupEnable: true },
  updateCellularPingCount: { numberOfPings: 5 },
  updateCwmpStatus: { enabled: false },
  updateDMZConfig: { enabled: false },
  updateDNSServer: { isConnList: true, hostName: scope, ipAddress: address },
  updateDateAndTime: { isAutoOn: true, timeZone: "GMT0" },
  [`updateDeviceDetails/${mac}`]: { deviceName: scope },
  updateDynamicDNS: { hostName: "fixture.invalid", sslEncMode: true },
  updateFirewallLogFilters: { acceptIncomingConnections: 0 },
  "updateIPv6Pinhole/7": { enabled: false },
  updateIpv6Configuration: { ipv6Enabled: true },
  updateLanIpv6Config: { enabled: true },
  updateManualSave: { manualSave: 1 },
  "updateNetWorkObjectRules/7": { networkObjectId: "7", name: scope },
  "updateNetworkConnections/7": { name: scope, enable: true },
  "updateNetworkConnections/4": { name: scope, DHCPEnable: 1 },
  "updateParentalControlRule/7": { parentalControlId: "7", enabled: false, allowDuring: true },
  updatePassword: { password: "fake-replacement-password" },
  "updatePortMappingRule/7": { portMappingId: "7", externalPortRange: [] },
  updatePortServices: [{ portType: 1, enabled: true }],
  "updatePortTriggeringRule/7": { portTriggerId: "7", enabled: false },
  "updatePortforwardingRule/7": { enabled: false },
  updateQSWStatus: { launchId: 7 },
  updateRadioSettings: { settingsUpdateList: [{ alias: "WLAN_24G", enabled: true }] },
  updateRouterDetails: { action: 0 },
  "updateRoutingTable/7": { gateway: address },
  updateScanSettings: { channelSelectionPersistent: true, enableDFSChannels: false },
  "updateSchedulerRules/7": { name: scope, schedules: [] },
  updateSecurityGeneral: { ipv4SecurityLevel: 2 },
  "updateStaticConnection/7": { type: 1, ipv4Address: address },
  updateStaticNatRules: [{ id: 7, enabled: false }],
  updateSystemSettings: { hostname: scope },
  updateUpnpConfig: { enabled: false, autoCleanEnabled: false },
  updateWanIpv6Config: { enabled: true },
  updateWifiDetailsByNetworkType: { networkType: 2, wifiInfoList: [{ radioAlias: "WLAN_24G", ssid: scope }] },
  updateWpsSettings: { enabled: false, wpsAdvertised: false },
  upgradeFirmwareWithUrl: { remoteUrl: "https://firmware.invalid/image.bin", username: "", password: "" },
};

const uploads = [
  { endpoint: "importManualSave", name: "backup.cfg", contentType: undefined, extension: undefined, timeoutMs: 90_000 },
  { endpoint: "upgradeFirmware", name: "router.bin", contentType: "application/octet-stream", extension: "bin", timeoutMs: 300_000 },
  { endpoint: "upgradeFirmwareWithFota", name: "router.swu", contentType: "application/x-tar", extension: "swu", timeoutMs: 300_000 },
  { endpoint: "upgradeModemFirmware", name: "modem.zip", contentType: "application/zip", extension: "zip", timeoutMs: 300_000 },
  { endpoint: "uploadContainerFile", name: "container.tar.gz", contentType: "application/x-tar", extension: ".tar.gz", timeoutMs: 300_000 },
];

const observed: TransportRequest[] = [];
let status: number;
let stdout: ReturnType<typeof vi.spyOn>;
let folder: string;

beforeEach(() => {
  observed.length = 0;
  status = 200;
  stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  folder = mkdtempSync(join(tmpdir(), "vzrouter-change-"));
  vi.mocked(createClient).mockImplementation(() => new RouterClient({
    baseUrl: "https://fake-router.test",
    apiKey: "fake-admin-password",
    transport: async (request) => {
      observed.push(request);
      const headers: Record<string, string> = {};
      switch (new URL(request.url).pathname) {
        case "/CRSP/open/getLoginToken":
          return { status: 200, statusText: "", headers, body: "{}" };
        case "/CRSP/open/login":
          headers["set-cookie"] = "SESSION=fixture";
          return { status: 200, statusText: "", headers, body: "{}" };
        case "/CreateXSRFToken":
          headers["x-xsrf-token"] = "fake-token";
          return { status: 200, statusText: "", headers, body: "{}" };
        default:
          return { status, statusText: "", headers, body: status === 204 ? "" : '{"accepted":true}' };
      }
    },
  }));
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

function result(): unknown {
  return JSON.parse(String(stdout.mock.calls.at(-1)?.[0]));
}

async function verifyControls(endpoint: string, options: { data?: string; upload?: string }): Promise<void> {
  const opts = { json: true, ...options };
  await expect(callCommand(endpoint, { ...opts, readOnly: true, yes: true })).rejects.toThrow("Read-only");
  await callCommand(endpoint, { ...opts, readOnly: true, dryRun: true, yes: true });
  expect(result()).toMatchObject({ ok: true, dryRun: true, changed: false });
  await callCommand(endpoint, opts);
  expect(result()).toMatchObject({ ok: false, aborted: true, changed: false });
  expect(process.exitCode).toBe(1);
  process.exitCode = undefined;
  expect(observed).toHaveLength(0);
  await callCommand(endpoint, { ...opts, yes: true });
  expect(result()).toMatchObject({ ok: true, dryRun: false, changed: true });
  expect(observed).toHaveLength(4);
  expect(observed.at(-1)).toMatchObject({
    url: `https://fake-router.test/CRSP/${endpoint}`,
    method: "POST",
    headers: { Cookie: "SESSION=fixture", "x-xsrf-token": "fake-token" },
  });
}

describe("admin-page changes", () => {
  it("has a fake request for every change in the coverage inventory", () => {
    const paths = new Set([...Object.keys(requestsByEndpoint), ...uploads.map(({ endpoint }) => endpoint)]);
    expect(paths.size).toBe(CHANGE_ENDPOINTS.length);
    for (const route of CHANGE_ENDPOINTS) {
      const base = route.replace(/\/<id>$/, "");
      const hasRequest = paths.has(route) || (
        [...paths].some(path => path.startsWith(`${base}/`) && (
          route !== "updateNetworkConnections" || path !== "updateNetworkConnections/4"
        ))
      );
      expect(hasRequest, route).toBe(true);
    }
  });

  it.each(Object.entries(requestsByEndpoint))("guards and sends %s with its request body", async (endpoint, body) => {
    await verifyControls(endpoint, { data: JSON.stringify(body) });
    expect(observed.at(-1)?.body).toBe(JSON.stringify(body));
    if (endpoint === "updatePassword") expect(JSON.stringify(stdout.mock.calls)).not.toContain("fake-replacement-password");
  });

  it.each(uploads)("guards and sends $endpoint with the original file bytes", async (fixture) => {
    const upload = join(folder, fixture.name);
    const bytes = Buffer.from([0, 0xff, 0x80, 0x0a]);
    writeFileSync(upload, bytes);
    status = 204;
    await verifyControls(fixture.endpoint, { upload });
    const sent = observed.at(-1);
    expect(sent?.upload).toEqual(bytes);
    expect(sent?.body).toBeUndefined();
    expect(sent?.headers["Content-Type"]).toBe(fixture.contentType);
    expect(sent?.headers.extention).toBe(fixture.extension);
    expect(sent?.timeoutMs).toBe(fixture.timeoutMs);
  });

  it("refuses to send a rule endpoint without its identifier", async () => {
    await expect(callCommand("deletePortMappingRule", { yes: true })).rejects.toThrow("identifier");
    expect(observed).toEqual([]);
  });
});
