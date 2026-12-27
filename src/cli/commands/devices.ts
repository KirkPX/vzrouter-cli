// `vzrouter devices`: every device the router knows, with its address, network, signal
// and when it was last active. The best way to see when a device dropped off.

import { createClient } from "../client-helpers.js";
import { reporter } from "../output.js";
import { table } from "./format.js";

type Opts = { json?: boolean; account?: string; online?: boolean; search?: string };

export type DeviceRow = {
  name: string;
  ip: string;
  mac: string;
  online: boolean;
  wifi: string;
  band: string;
  signal: number | null;
  lastActive: string | null;
};

export async function devicesCommand(opts: Opts = {}): Promise<void> {
  const r = reporter(opts);
  const data = await createClient(opts).withSession((c) => c.devices());
  let rows = (data.deviceList ?? []).map(toRow);
  if (opts.online) rows = rows.filter((d) => d.online);
  if (opts.search) {
    const q = opts.search.toLowerCase();
    rows = rows.filter((d) => [d.name, d.ip, d.mac, d.wifi].some((v) => v.toLowerCase().includes(q)));
  }
  rows.sort((a, b) => ipSortKey(a.ip) - ipSortKey(b.ip));

  r.result(
    rows,
    table(
      rows.map((d) => ({
        ...d,
        online: d.online ? "yes" : "no",
        signal: d.signal ?? "",
        lastActive: d.lastActive ? d.lastActive.replace("T", " ").slice(0, 16) : "",
      })),
      ["name", "ip", "mac", "online", "wifi", "band", "signal", "lastActive"]
    )
  );
}

export function toRow(d: Record<string, unknown>): DeviceRow {
  const online = d.status === 1;
  const last = typeof d.lastUserActivity === "number" && d.lastUserActivity > 0 ? d.lastUserActivity : null;
  return {
    name: String(d.deviceName || d.hostName || ""),
    ip: String(d.ipv4Address ?? ""),
    mac: String(d.mac ?? ""),
    online,
    wifi: online ? String(d.connectedSSID ?? "") : "",
    band: online ? String(d.frequency ?? "") : "",
    signal: online && typeof d.rssi === "number" && d.rssi !== 0 ? d.rssi : null,
    lastActive: last ? localIso(new Date(last)) : null,
  };
}

/** Local time as YYYY-MM-DDTHH:MM, because a person reads it against their own clock. */
function localIso(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function ipSortKey(ip: string): number {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p))) return Number.MAX_SAFE_INTEGER;
  return parts.reduce((acc, p) => acc * 256 + p, 0);
}
