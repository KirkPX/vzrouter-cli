// `vzrouter wifi` lists the three Wi-Fi networks. `vzrouter wifi set` changes one.
//
// A change can knock every device on that network offline (a new name or password),
// so `wifi set` is guarded: read-only mode refuses it, --dry-run shows it, and it
// asks first unless --yes is passed. A new Wi-Fi password is never taken as an
// argument, where it would land in shell history; it is typed or piped in.

import type { Readable } from "node:stream";
import { BAND_FIELDS, NETWORK_TYPES, type NetworkName, type WifiBand } from "../../client.js";
import { UsageError } from "../../errors.js";
import { promptSecret } from "../../login/prompt.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun } from "../guardrails.js";
import { reporter } from "../output.js";
import { BAND_ALIASES, bandName, securityName, table } from "./format.js";

type ListOpts = { json?: boolean; account?: string; showPassword?: boolean };

export type WifiRow = {
  network: NetworkName;
  band: string;
  name: string;
  on: boolean;
  radioOn: boolean;
  hidden: boolean;
  security: string;
  password?: string;
};

export function parseNetwork(value: string | undefined): NetworkName | undefined {
  if (value === undefined) return undefined;
  const key = value.toLowerCase();
  if (key in NETWORK_TYPES) return key as NetworkName;
  throw new UsageError(`"${value}" is not a Wi-Fi network.`, "Use primary, guest or iot.");
}

export async function wifiListCommand(network: string | undefined, opts: ListOpts = {}): Promise<void> {
  const r = reporter(opts);
  const chosen = parseNetwork(network);
  const names = chosen ? [chosen] : (Object.keys(NETWORK_TYPES) as NetworkName[]);
  const rows: WifiRow[] = await createClient(opts).withSession(async (c) => {
    const out: WifiRow[] = [];
    for (const n of names) {
      const details = await c.wifi(n);
      for (const b of details.wifiInfoList ?? []) out.push(toRow(n, b, Boolean(opts.showPassword)));
    }
    return out;
  });
  r.result(
    rows,
    table(
      rows.map((w) => ({
        ...w,
        on: w.on ? "on" : "off",
        radioOn: w.radioOn ? "on" : "off",
        hidden: w.hidden ? "yes" : "no",
        password: opts.showPassword ? w.password : "(hidden)",
      })),
      ["network", "band", "name", "on", "radioOn", "hidden", "security", "password"]
    )
  );
}

export function toRow(network: NetworkName, b: WifiBand, withPassword: boolean): WifiRow {
  return {
    network,
    band: bandName(b.radioAlias),
    name: String(b.ssid ?? ""),
    on: b.enabled === true,
    radioOn: b.radioEnabled === true,
    hidden: b.ssidBroadcastEnabled === false,
    security: securityName(b.securityType),
    ...(withPassword ? { password: String(b.key ?? "") } : {}),
  };
}

type SetOpts = {
  json?: boolean;
  account?: string;
  name?: string;
  enable?: boolean;
  disable?: boolean;
  newPassword?: boolean;
  passwordStdin?: boolean;
  band?: string;
  yes?: boolean;
  dryRun?: boolean;
  readOnly?: boolean;
};

export type WifiChange = { band: string; field: "name" | "on" | "password"; from: string; to: string };

/** Work out the bands to send and the changes they carry. Pure, so it is tested directly. */
export function planWifiChange(
  bands: WifiBand[],
  change: { name?: string; enabled?: boolean; password?: string; band?: string }
): { send: WifiBand[]; changes: WifiChange[] } {
  let chosen = bands;
  if (change.band !== undefined) {
    const alias = BAND_ALIASES[change.band];
    if (!alias) throw new UsageError(`"${change.band}" is not a band.`, "Use 2.4, 5 or 6.");
    chosen = bands.filter((b) => b.radioAlias === alias);
    if (chosen.length === 0) throw new UsageError(`This network has no ${change.band} GHz band.`);
  }
  const send: WifiBand[] = [];
  const changes: WifiChange[] = [];
  for (const b of chosen) {
    // Send back exactly the fields the router's own page sends, with ours changed.
    const next: WifiBand = { radioAlias: b.radioAlias };
    for (const f of BAND_FIELDS) if (f in b) (next as Record<string, unknown>)[f] = b[f];
    const band = bandName(b.radioAlias);
    if (change.name !== undefined && b.ssid !== change.name) {
      changes.push({ band, field: "name", from: String(b.ssid ?? ""), to: change.name });
      next.ssid = change.name;
    }
    if (change.enabled !== undefined && b.enabled !== change.enabled) {
      changes.push({ band, field: "on", from: b.enabled ? "on" : "off", to: change.enabled ? "on" : "off" });
      next.enabled = change.enabled;
    }
    if (change.password !== undefined && b.key !== change.password) {
      changes.push({ band, field: "password", from: "(hidden)", to: "(new password)" });
      next.key = change.password;
    }
    send.push(next);
  }
  return { send, changes };
}

export async function wifiSetCommand(
  network: string,
  opts: SetOpts = {},
  stdin: Readable & { isTTY?: boolean } = process.stdin
): Promise<void> {
  const r = reporter(opts);
  const net = parseNetwork(network)!;
  if (opts.enable && opts.disable) throw new UsageError("Pass --enable or --disable, not both.");
  if (opts.newPassword && opts.passwordStdin) {
    throw new UsageError("Pass --new-password or --password-stdin, not both.");
  }
  if (opts.name !== undefined && (opts.name.length < 1 || opts.name.length > 32)) {
    throw new UsageError("A Wi-Fi name must be 1 to 32 characters.");
  }
  if (!opts.name && !opts.enable && !opts.disable && !opts.newPassword && !opts.passwordStdin) {
    throw new UsageError(
      "Nothing to change.",
      "Pass --name, --enable, --disable, --new-password or --password-stdin."
    );
  }
  if (!opts.dryRun) assertWritable(opts);

  const password = await readNewPassword(opts, stdin);
  const client = createClient(opts);
  await client.withSession(async (c) => {
    const details = await c.wifi(net);
    const { send, changes } = planWifiChange(details.wifiInfoList ?? [], {
      ...(opts.name !== undefined ? { name: opts.name } : {}),
      ...(opts.enable ? { enabled: true } : opts.disable ? { enabled: false } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(opts.band !== undefined ? { band: opts.band } : {}),
    });
    const summary =
      changes.length === 0
        ? `The ${net} network already has these settings.`
        : `${net} network: ${changes.map(describe).join("; ")}`;

    if (changes.length === 0) {
      printDryRun(dryRunSummary(false, summary), Boolean(opts.dryRun), r, { changes });
      return;
    }
    if (opts.dryRun) {
      printDryRun(dryRunSummary(true, summary), true, r, { changes });
      return;
    }
    const knocksOff = changes.some((ch) => ch.field !== "on" || ch.to === "off");
    const question = `${summary}.${knocksOff ? " Devices on this network will drop off until they are given the new settings." : ""} Apply?`;
    const confirm = await confirmDestructive(question, opts);
    if (!confirm.confirmed) {
      r.result(abortOutcome(confirm.reason, `Not applied: ${summary}`), `Not applied. ${summary}`);
      if (confirm.reason === "needs-yes") process.exitCode = 1;
      return;
    }
    await c.updateWifi(net, send);
    printDryRun(dryRunSummary(true, `Applied. ${summary}. The router takes 10 to 15 seconds to restart the Wi-Fi.`), false, r, {
      changes,
    });
  });
}

function describe(ch: WifiChange): string {
  if (ch.field === "password") return `${ch.band} gets a new password`;
  if (ch.field === "on") return `${ch.band} ${ch.from} → ${ch.to}`;
  return `${ch.band} name "${ch.from}" → "${ch.to}"`;
}

async function readNewPassword(
  opts: SetOpts,
  stdin: Readable & { isTTY?: boolean }
): Promise<string | undefined> {
  let value: string | undefined;
  if (opts.passwordStdin) {
    if (stdin.isTTY) {
      throw new UsageError("--password-stdin reads the new password from standard input, but nothing is piped in.");
    }
    let text = "";
    stdin.setEncoding("utf-8");
    for await (const chunk of stdin) text += chunk;
    value = text.replace(/\r?\n$/, "");
  } else if (opts.newPassword) {
    if (!stdin.isTTY) {
      throw new UsageError("--new-password asks at the terminal.", "In a script, pipe the password in with --password-stdin.");
    }
    value = await promptSecret("New Wi-Fi password: ");
    const again = await promptSecret("Type it again: ");
    if (value !== again) throw new UsageError("The two passwords differ. Nothing was changed.");
  } else {
    return undefined;
  }
  if (value.length < 8 || value.length > 63) {
    throw new UsageError("A Wi-Fi password must be 8 to 63 characters. Nothing was changed.");
  }
  return value;
}
