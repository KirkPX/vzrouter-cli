// The doctor's judgements, on made-up router snapshots. These are pure functions,
// so no router and no network are involved.

import { describe, expect, it } from "vitest";
import { BAND_FIELDS, type WifiBand } from "../src/client.js";
import {
  diagnoseRouter,
  normaliseMac,
  planRepair,
  routerDevices,
  type Finding,
  type RouterSnapshot,
} from "../src/diagnose.js";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const DAY = 86_400;

function band(radioAlias: string, extra: Partial<WifiBand> = {}): WifiBand {
  return {
    radioAlias,
    radioEnabled: true,
    ssid: "MyHome",
    key: "not-a-real-key",
    enabled: true,
    securityType: 2,
    ssidBroadcastEnabled: true,
    wmmConfig: { on: true },
    macAddressControl: { mode: 0 },
    groupKeyConfig: { interval: 3600 },
    ...extra,
  };
}

function snapshot(over: Partial<RouterSnapshot> = {}): RouterSnapshot {
  return {
    now: NOW,
    details: { upTime: 10 * DAY },
    wifi: {
      primary: { wifiInfoList: [band("WLAN_24G"), band("WLAN_5G")] },
      guest: { wifiInfoList: [band("WLAN_24G", { ssid: "MyHome Guest" })] },
      iot: { wifiInfoList: [band("WLAN_24G", { ssid: "MyHome IoT" })] },
    },
    devices: [],
    ...over,
  };
}

const byId = (findings: Finding[], id: string) => findings.filter((f) => f.id === id);

describe("restart", () => {
  it("warns when the router restarted less than a day ago", () => {
    const [f] = byId(diagnoseRouter(snapshot({ details: { upTime: 3_600 } })), "router.restarted");
    expect(f!.status).toBe("warn");
    expect(f!.summary).toContain(new Date(NOW - 3_600_000).toISOString());
  });

  it("is ok after a day or more", () => {
    const [f] = byId(diagnoseRouter(snapshot({ details: { upTime: DAY } })), "router.restarted");
    expect(f!.status).toBe("ok");
  });

  it("warns when the router does not say how long it has been up", () => {
    const [f] = byId(diagnoseRouter(snapshot({ details: {} })), "router.uptime");
    expect(f!.status).toBe("warn");
  });
});

describe("network names", () => {
  it.each(["iot", "guest"] as const)("a renamed %s network fails with a low-risk CLI fix", (network) => {
    const wifi = snapshot().wifi;
    wifi[network] = { wifiInfoList: [band("WLAN_24G", { ssid: "Renamed" })] };
    const findings = diagnoseRouter(snapshot({ wifi }), { [network]: { name: "MyHome Expected" } });
    const [f] = byId(findings, "router.network-renamed");

    expect(f!.status).toBe("fail");
    expect(f!.target).toBe("Renamed");
    expect(f!.fix).toMatchObject({
      by: "cli",
      action: "wifi.rename",
      risk: "low",
      params: { network, band: "WLAN_24G", name: "MyHome Expected" },
    });
  });

  it("a renamed main network fails with a high-risk fix, so --repair leaves it alone", () => {
    const findings = diagnoseRouter(snapshot(), { primary: { name: "Another Name" } });
    const renamed = byId(findings, "router.network-renamed");
    expect(renamed).toHaveLength(2); // one per band
    for (const f of renamed) expect(f.fix).toMatchObject({ by: "cli", risk: "high" });
  });

  it("is ok when the name matches", () => {
    const findings = diagnoseRouter(snapshot(), { iot: { name: "MyHome IoT" } });
    expect(byId(findings, "router.network-renamed")).toEqual([]);
    expect(byId(findings, "router.network-ok")[0]).toMatchObject({ status: "ok", target: "MyHome IoT" });
  });

  it("says nothing about a network with no expectation", () => {
    const wifi = snapshot().wifi;
    wifi.guest = { wifiInfoList: [band("WLAN_24G", { ssid: "Anything" })] };
    expect(diagnoseRouter(snapshot({ wifi })).filter((f) => f.status === "fail")).toEqual([]);
  });
});

describe("switched-off networks", () => {
  it.each([
    ["the network", { enabled: false }],
    ["the radio", { radioEnabled: false }],
  ])("fails when %s is off and enabled: true is expected", (_what, off) => {
    const wifi = snapshot().wifi;
    wifi.iot = { wifiInfoList: [band("WLAN_24G", { ssid: "MyHome IoT", ...off })] };
    const [f] = byId(diagnoseRouter(snapshot({ wifi }), { iot: { enabled: true } }), "router.network-off");
    expect(f!.status).toBe("fail");
    expect(f!.fix).toMatchObject({ by: "cli", action: "wifi.enable", risk: "low", params: { network: "iot", band: "WLAN_24G" } });
  });

  it("says nothing when no one expects it on", () => {
    const wifi = snapshot().wifi;
    wifi.guest = { wifiInfoList: [band("WLAN_24G", { enabled: false })] };
    expect(byId(diagnoseRouter(snapshot({ wifi })), "router.network-off")).toEqual([]);
  });
});

describe("WPA3 on the main 2.4 GHz band", () => {
  it.each([3, 4])("warns for security type %i, with a step for a person", (securityType) => {
    const wifi = snapshot().wifi;
    wifi.primary = { wifiInfoList: [band("WLAN_24G", { securityType }), band("WLAN_5G", { securityType })] };
    const found = byId(diagnoseRouter(snapshot({ wifi })), "router.primary-24-wpa3");
    expect(found).toHaveLength(1); // the 5 GHz band is not flagged
    expect(found[0]!.status).toBe("warn");
    expect(found[0]!.fix).toMatchObject({ by: "person", risk: "high" });
    expect(found[0]!.fix!.step).toBeTruthy();
  });

  it("is quiet for WPA2", () => {
    expect(byId(diagnoseRouter(snapshot()), "router.primary-24-wpa3")).toEqual([]);
  });
});

describe("planRepair", () => {
  const bands = [
    band("WLAN_24G", { ssid: "Old", extraFromRouter: "x", stats: { rx: 1 } }),
    band("WLAN_5G", { ssid: "Old", extraFromRouter: "y" }),
  ];

  function finding(action: string, params: Record<string, unknown>): Finding {
    return { id: "t", target: "Old", status: "fail", summary: "", fix: { by: "cli", action, risk: "low", params } };
  }

  it("keeps every band and changes only the target band's name", () => {
    const sent = planRepair(finding("wifi.rename", { network: "iot", band: "WLAN_5G", name: "MyHome IoT" }), bands)!;
    expect(sent).toHaveLength(2);
    expect(sent[0]!.ssid).toBe("Old");
    expect(sent[1]!.ssid).toBe("MyHome IoT");
    const { ssid: _a, ...restBefore } = bands[1]!;
    const { ssid: _b, ...restAfter } = sent[1]!;
    expect(restAfter).toEqual(Object.fromEntries(Object.entries(restBefore).filter(([k]) => (BAND_FIELDS as readonly string[]).includes(k))));
  });

  it("switches on only the target band", () => {
    const off = [band("WLAN_24G", { enabled: false, radioEnabled: false }), band("WLAN_5G", { enabled: false })];
    const sent = planRepair(finding("wifi.enable", { network: "iot", band: "WLAN_24G" }), off)!;
    expect(sent[0]).toMatchObject({ enabled: true, radioEnabled: true });
    expect(sent[1]).toMatchObject({ enabled: false });
  });

  it("sends only the fields the router's own page sends", () => {
    const sent = planRepair(finding("wifi.rename", { network: "iot", band: "WLAN_24G", name: "N" }), bands)!;
    for (const b of sent) {
      for (const key of Object.keys(b)) expect(BAND_FIELDS as readonly string[]).toContain(key);
    }
  });

  it("does not change the bands it was given", () => {
    const before = structuredClone(bands);
    planRepair(finding("wifi.rename", { network: "iot", band: "WLAN_24G", name: "N" }), bands);
    expect(bands).toEqual(before);
  });

  it("plans nothing for a fix a person must make", () => {
    const f: Finding = { id: "t", target: "x", status: "warn", summary: "", fix: { by: "person", step: "do it" } };
    expect(planRepair(f, bands)).toBeNull();
  });
});

describe("devices and MACs", () => {
  it("lowercases MACs and uses colons", () => {
    expect(normaliseMac("AA-BB-CC-DD-EE-0F")).toBe("aa:bb:cc:dd:ee:0f");
    expect(normaliseMac(" AA:BB:CC:DD:EE:0F ")).toBe("aa:bb:cc:dd:ee:0f");
    expect(normaliseMac(undefined)).toBe("");
  });

  it("reports each device under its lowercase MAC", () => {
    const devices = routerDevices(
      snapshot({
        devices: [
          {
            mac: "AA:BB:CC:00:11:22",
            deviceName: "Desk Lamp",
            ipv4Address: "192.168.1.50",
            status: 1,
            connectedSSID: "MyHome IoT",
            frequency: "2.4GHz",
            rssi: -60,
            lastUserActivity: NOW,
          },
          { hostName: "no mac" },
        ],
      })
    );
    expect(devices).toEqual([
      {
        id: "aa:bb:cc:00:11:22",
        name: "Desk Lamp",
        mac: "aa:bb:cc:00:11:22",
        address: "192.168.1.50",
        online: true,
        network: "MyHome IoT",
        band: "2.4GHz",
        signal: -60,
        lastSeen: new Date(NOW).toISOString(),
      },
    ]);
  });

  it("warns about an online device with a weak signal", () => {
    const findings = diagnoseRouter(
      snapshot({ devices: [{ mac: "AA:BB:CC:00:11:22", deviceName: "Far Plug", status: 1, rssi: -85 }] })
    );
    expect(byId(findings, "router.weak-signal")[0]).toMatchObject({ status: "warn", target: "aa:bb:cc:00:11:22" });
  });
});
