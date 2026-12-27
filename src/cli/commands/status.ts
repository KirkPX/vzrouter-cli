// `vzrouter status`: is the router up, its Wi-Fi networks, and how many devices are online.
// A read command that reuses the saved router session.

import { createClient } from "../client-helpers.js";
import { reporter } from "../output.js";
import { bandName, networkName, table } from "./format.js";

type Opts = { json?: boolean; account?: string };

export async function statusCommand(opts: Opts = {}): Promise<void> {
  const r = reporter(opts);
  const { home, details } = await createClient(opts).withSession(async (c) => ({
    home: await c.homePage(),
    details: await c.routerDetails(),
  }));

  const devices = Array.isArray(home.deviceList) ? (home.deviceList as Record<string, unknown>[]) : [];
  const online = devices.filter((d) => d.status === 1).length;
  const wifi = (Array.isArray(home.wifiList) ? (home.wifiList as Record<string, unknown>[]) : []).map((w) => ({
    network: networkName(w.networkType),
    band: bandName(w.radioAlias),
    name: String(w.ssid ?? ""),
    on: w.enabled === true,
  }));
  const uptimeSeconds = typeof details.upTime === "number" ? details.upTime : null;

  const data = {
    router: home.routerStatus ?? null,
    model: details.deviceModel ?? null,
    software: details.softwareVersion ?? null,
    uptimeSeconds,
    internet: details.linkState ?? null,
    devicesOnline: online,
    devicesKnown: devices.length,
    wifi,
  };

  const lines = [
    `Router: ${data.router ?? "?"}   model ${data.model ?? "?"}   software ${data.software ?? "?"}`,
    `Up for: ${uptimeSeconds === null ? "?" : formatDuration(uptimeSeconds)}   internet link: ${data.internet ?? "?"}`,
    `Devices online: ${online} of ${devices.length} the router knows`,
    "",
    table(
      wifi.map((w) => ({ ...w, on: w.on ? "on" : "off" })),
      ["network", "band", "name", "on"]
    ),
  ];
  r.result(data, lines.join("\n"));
}

export function formatDuration(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3_600);
  const m = Math.floor((seconds % 3_600) / 60);
  return [d ? `${d}d` : "", h ? `${h}h` : "", `${m}m`].filter(Boolean).join(" ");
}
