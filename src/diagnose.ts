// What `vzrouter doctor` concludes from what the router reports. Pure functions: they
// take a snapshot of the router and the expected settings, and return findings. The
// doctor command fetches the snapshot and makes the repairs; this file only judges.
// The JSON shape follows the shared doctor contract, so a hub command can join the
// router's view of each device with what each device's own CLI sees.

import { BAND_FIELDS, type NetworkName, type WifiBand, type WifiDetails } from "./client.js";
import type { Settings } from "./settings.js";

export type FindingStatus = "ok" | "warn" | "fail";

export type Finding = {
  id: string;
  target: string;
  status: FindingStatus;
  summary: string;
  cause?: string;
  fix?: {
    by: "cli" | "person" | "none";
    action?: string;
    step?: string;
    risk?: "low" | "high";
    /** For a CLI fix: what to send. Never holds a secret. */
    params?: Record<string, unknown>;
  };
  repair?: { attempted: boolean; result: "fixed" | "failed" | "skipped" | "waiting"; detail?: string };
};

export type RouterDevice = {
  id: string;
  name: string;
  mac: string;
  address: string | null;
  online: boolean;
  network: string | null;
  band: string | null;
  signal: number | null;
  lastSeen: string | null;
};

export type RouterSnapshot = {
  /** Milliseconds since 1970, from this computer's clock. */
  now: number;
  details: Record<string, unknown>;
  wifi: Partial<Record<NetworkName, WifiDetails>>;
  devices: Record<string, unknown>[];
};

export type Expectations = NonNullable<Settings["expect"]>;

const NETWORKS: NetworkName[] = ["primary", "guest", "iot"];
const BAND_LABEL: Record<string, string> = { WLAN_24G: "2.4 GHz", WLAN_5G: "5 GHz", WLAN_6G: "6 GHz" };
/** Security codes the router uses that need WPA3 support from the device, fully or as a fallback. */
const WPA3_CODES = new Set([3, 4]);
const DAY_MS = 86_400_000;
/** Below this signal strength (dBm), a device drops off often. */
const WEAK_SIGNAL = -78;

/** MACs are compared lowercase with colons everywhere in the home CLIs. */
export function normaliseMac(mac: unknown): string {
  return String(mac ?? "")
    .trim()
    .toLowerCase()
    .replace(/-/g, ":");
}

export function routerDevices(snapshot: RouterSnapshot): RouterDevice[] {
  return snapshot.devices
    .filter((d) => d.mac)
    .map((d) => {
      const mac = normaliseMac(d.mac);
      const lastSeen = typeof d.lastUserActivity === "number" && d.lastUserActivity > 0 ? d.lastUserActivity : null;
      const ssid = typeof d.connectedSSID === "string" && d.connectedSSID ? d.connectedSSID : null;
      return {
        id: mac,
        name: String(d.deviceName || d.hostName || mac),
        mac,
        address: typeof d.ipv4Address === "string" && d.ipv4Address ? d.ipv4Address : null,
        online: d.status === 1,
        network: ssid,
        band: typeof d.frequency === "string" && d.frequency ? d.frequency : null,
        signal: typeof d.rssi === "number" && d.rssi !== 0 ? d.rssi : null,
        lastSeen: lastSeen === null ? null : new Date(lastSeen).toISOString(),
      };
    });
}

export function diagnoseRouter(snapshot: RouterSnapshot, expect: Expectations = {}): Finding[] {
  const findings: Finding[] = [];
  findings.push(restartFinding(snapshot));
  for (const network of NETWORKS) {
    const details = snapshot.wifi[network];
    if (!details) continue;
    findings.push(...networkFindings(network, details.wifiInfoList ?? [], expect[network]));
  }
  findings.push(...signalFindings(routerDevices(snapshot)));
  return findings;
}

function restartFinding(snapshot: RouterSnapshot): Finding {
  const upTime = snapshot.details.upTime;
  if (typeof upTime !== "number") {
    return { id: "router.uptime", target: "router", status: "warn", summary: "The router did not report how long it has been up." };
  }
  const restartedAt = new Date(snapshot.now - upTime * 1000).toISOString();
  if (upTime * 1000 < DAY_MS) {
    return {
      id: "router.restarted",
      target: "router",
      status: "warn",
      summary: `The router restarted at ${restartedAt}, less than a day ago.`,
      cause:
        "A restart can bring Wi-Fi back with changed settings. Devices that went offline at that time probably could not rejoin.",
      fix: { by: "none" },
    };
  }
  return { id: "router.restarted", target: "router", status: "ok", summary: `Up since ${restartedAt}.` };
}

function networkFindings(
  network: NetworkName,
  bands: WifiBand[],
  expected: { name?: string; enabled?: boolean } | undefined
): Finding[] {
  const findings: Finding[] = [];
  // A change to the main network reaches every phone and laptop, so it is never repaired unasked.
  const risk = network === "primary" ? "high" : "low";
  for (const band of bands) {
    const label = `${network} ${BAND_LABEL[String(band.radioAlias)] ?? String(band.radioAlias)}`;
    const target = String(band.ssid ?? network);
    const on = band.enabled === true && band.radioEnabled !== false;

    if (expected?.name && band.ssid !== expected.name) {
      findings.push({
        id: "router.network-renamed",
        target,
        status: "fail",
        summary: `The ${label} network is called "${String(band.ssid)}", not "${expected.name}". Devices set up on "${expected.name}" cannot find it.`,
        fix: {
          by: "cli",
          action: "wifi.rename",
          risk,
          params: { network, band: band.radioAlias, name: expected.name },
        },
      });
    }
    if (expected?.enabled === true && !on) {
      findings.push({
        id: "router.network-off",
        target,
        status: "fail",
        summary: `The ${label} network is switched off, so nothing can join it.`,
        fix: { by: "cli", action: "wifi.enable", risk, params: { network, band: band.radioAlias } },
      });
    }
    if (network === "primary" && band.radioAlias === "WLAN_24G" && on && WPA3_CODES.has(Number(band.securityType))) {
      findings.push({
        id: "router.primary-24-wpa3",
        target,
        status: "warn",
        summary: `The main network's 2.4 GHz band uses WPA3 security (on its own or mixed with WPA2).`,
        cause:
          "Many older smart plugs and bulbs cannot join a network that offers WPA3. Keep them on the IoT network, which uses WPA2 only.",
        fix: {
          by: "person",
          risk: "high",
          step: "Set up smart plugs and bulbs on the IoT network. Changing the main network's security affects every phone and laptop, so decide that yourself.",
        },
      });
    }
    if (network === "iot" && on && WPA3_CODES.has(Number(band.securityType))) {
      findings.push({
        id: "router.iot-wpa3",
        target,
        status: "warn",
        summary: `The IoT network (${label}) offers WPA3. Older smart devices may not be able to join it.`,
        fix: { by: "person", risk: "low", step: "Set the IoT network to WPA2 only with `vzrouter wifi set iot`." },
      });
    }
  }
  if (expected?.name && findings.every((f) => f.status === "ok" || f.id === "router.primary-24-wpa3")) {
    findings.push({ id: "router.network-ok", target: expected.name, status: "ok", summary: `The ${network} network is as expected.` });
  }
  return findings;
}

function signalFindings(devices: RouterDevice[]): Finding[] {
  return devices
    .filter((d) => d.online && d.signal !== null && d.signal < WEAK_SIGNAL)
    .map((d) => ({
      id: "router.weak-signal",
      target: d.mac,
      status: "warn" as const,
      summary: `${d.name} has a weak Wi-Fi signal (${d.signal} dBm), so it may drop off.`,
      fix: { by: "person" as const, risk: "low" as const, step: `Move ${d.name} or the router closer together, or add an extender.` },
    }));
}

/**
 * The band list to send to the router for a CLI fix: every band of the network as it
 * is now, with only the fixed field changed. The router replaces the whole list, so
 * sending one band alone would reset the others.
 */
export function planRepair(finding: Finding, current: WifiBand[]): WifiBand[] | null {
  const p = finding.fix?.params;
  if (!p || finding.fix?.by !== "cli") return null;
  return current.map((band) => {
    // Send back exactly the fields the router's own page sends.
    const next: WifiBand = { radioAlias: band.radioAlias };
    for (const f of BAND_FIELDS) if (f in band) (next as Record<string, unknown>)[f] = band[f];
    if (band.radioAlias !== p.band) return next;
    if (finding.fix?.action === "wifi.rename") return { ...next, ssid: String(p.name) };
    if (finding.fix?.action === "wifi.enable") return { ...next, enabled: true, radioEnabled: true };
    return next;
  });
}
