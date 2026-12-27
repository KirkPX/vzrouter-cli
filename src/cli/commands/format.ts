// Shared wording and a plain text table for the router commands.

const BANDS: Record<string, string> = {
  WLAN_24G: "2.4 GHz",
  WLAN_5G: "5 GHz",
  WLAN_6G: "6 GHz",
};

/** The router's band names, and the short names people type. */
export const BAND_ALIASES: Record<string, string> = { "2.4": "WLAN_24G", "5": "WLAN_5G", "6": "WLAN_6G" };

export function bandName(alias: unknown): string {
  return BANDS[String(alias)] ?? String(alias ?? "");
}

export function networkName(type: unknown): string {
  if (type === 0) return "primary";
  if (type === 1) return "guest";
  if (type === 2) return "iot";
  return "extender link";
}

/** What the router's security numbers mean (from its admin page). */
export function securityName(type: unknown): string {
  switch (type) {
    case 0:
      return "none";
    case 1:
    case 2:
      return "WPA2";
    case 3:
      return "WPA3";
    case 4:
      return "WPA2/WPA3";
    default:
      return String(type ?? "");
  }
}

/** A plain table: one header row, columns padded to the widest value. */
export function table(rows: Record<string, unknown>[], cols: string[]): string {
  if (rows.length === 0) return "(none)";
  const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const width = Object.fromEntries(
    cols.map((c) => [c, Math.max(c.length, ...rows.map((r) => text(r[c]).length))])
  );
  const line = (cells: string[]) => cells.map((v, i) => v.padEnd(width[cols[i]!]!)).join("  ").trimEnd();
  return [line(cols.map((c) => c.toUpperCase())), ...rows.map((r) => line(cols.map((c) => text(r[c]))))].join("\n");
}
