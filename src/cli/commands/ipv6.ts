// `vzrouter ipv6` shows whether IPv6 is on. `vzrouter ipv6 on|off` changes it.
//
// Switching it affects every device on the network, and connections can drop while
// the router applies it, so it is guarded like `wifi set`: read-only mode refuses it,
// --dry-run shows it, and it asks first unless --yes is passed.
//
// The router rejects a request that holds only `ipv6Enable` ("Missing mandatory
// param"). It wants the current settings sent back with it. Which ones depends on how
// the router gets its IPv6 address, so ipv6Payload() follows the router's own page.

import type { RouterClient } from "../../client.js";
import { UsageError } from "../../errors.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun } from "../guardrails.js";
import { reporter } from "../output.js";

type Opts = { json?: boolean; account?: string; yes?: boolean; dryRun?: boolean; readOnly?: boolean };

export type Ipv6Config = Record<string, unknown> & { ipv6Enable: boolean };

const WAN_MODES = ["none", "DHCPv6", "automatic static", "manual static"] as const;
const LAN_MODES = ["stateless", "stateful"] as const;

/** Read the settings, and stop if the router's reply is not the shape this command relies on. */
export async function readIpv6(c: RouterClient): Promise<Ipv6Config> {
  const raw = await c.call("getIpv6Configuration");
  const bad = [
    ...(typeof raw.ipv6Enable === "boolean" ? [] : ["ipv6Enable"]),
    ...(WAN_MODES[raw.wanIpv6Protocol as number] ? [] : ["wanIpv6Protocol"]),
    ...(LAN_MODES[raw.lanIpv6Protocol as number] ? [] : ["lanIpv6Protocol"]),
  ];
  if (bad.length > 0) {
    throw new UsageError(
      `The router's IPv6 settings are not in the expected form (${bad.join(", ")}).`,
      "Nothing was changed. See the raw reply with `vzrouter call getIpv6Configuration`."
    );
  }
  return raw as Ipv6Config;
}

/** The body the router's own page sends to switch IPv6. Every value but `ipv6Enable` is the current one. */
export function ipv6Payload(current: Ipv6Config, enable: boolean): Record<string, unknown> {
  const fields = ["wanIpv6Protocol", "lanIpv6Protocol", "lanAdvertiseLifetime"];
  const mode = WAN_MODES[current.wanIpv6Protocol as number];
  if (mode === "DHCPv6") fields.push("lanSubnetId");
  if (mode === "manual static") fields.push("lanPrefix", "lanPrefixLength");
  if (LAN_MODES[current.lanIpv6Protocol as number] === "stateful") {
    fields.push("lanAddressLifetime", "lanClientAddrStart", "lanClientAddrEnd");
  }
  const body: Record<string, unknown> = {};
  for (const f of fields) {
    const value = current[f];
    if (value === undefined) {
      // The router's page reads a missing prefix length as empty.
      if (f === "lanPrefixLength") body[f] = "";
      else throw new UsageError(`The router did not report ${f}, which it needs for this change.`, "Nothing was changed.");
    } else {
      // The page drops the leading "::" from the two ends of the address range.
      body[f] = f.startsWith("lanClientAddr") ? String(value).replace("::", "") : value;
    }
  }
  return { ...body, ipv6Enable: enable };
}

export async function ipv6StatusCommand(opts: Opts = {}): Promise<void> {
  const r = reporter(opts);
  const cfg = await createClient(opts).withSession(readIpv6);
  const out = {
    on: cfg.ipv6Enable,
    wan: WAN_MODES[cfg.wanIpv6Protocol as number],
    lan: LAN_MODES[cfg.lanIpv6Protocol as number],
    prefix: String(cfg.lanPrefix ?? ""),
  };
  r.result(out, `IPv6 is ${out.on ? "on" : "off"} (internet side: ${out.wan}, home side: ${out.lan})`);
}

export async function ipv6SetCommand(enable: boolean, opts: Opts = {}): Promise<void> {
  const r = reporter(opts);
  if (!opts.dryRun) assertWritable(opts);
  const word = enable ? "on" : "off";
  await createClient(opts).withSession(async (c) => {
    const current = await readIpv6(c);
    if (current.ipv6Enable === enable) {
      printDryRun(dryRunSummary(false, `IPv6 is already ${word}.`), Boolean(opts.dryRun), r);
      return;
    }
    const body = ipv6Payload(current, enable);
    const summary = `IPv6: ${enable ? "off → on" : "on → off"}`;
    if (opts.dryRun) {
      printDryRun(dryRunSummary(true, summary), true, r);
      return;
    }
    const confirm = await confirmDestructive(
      `${summary}. This affects every device, and connections can drop for a minute. Apply?`,
      opts
    );
    if (!confirm.confirmed) {
      r.result(abortOutcome(confirm.reason, `Not applied: ${summary}`), `Not applied. ${summary}`);
      if (confirm.reason === "needs-yes") process.exitCode = 1;
      return;
    }
    await c.call("updateLanIpv6Config", body);
    // The router can accept a change and not keep it, so read it back.
    if ((await readIpv6(c)).ipv6Enable !== enable) {
      throw new UsageError(
        `The router accepted the change, but still reports IPv6 ${enable ? "off" : "on"}.`,
        "Wait a minute, then run `vzrouter ipv6` to check."
      );
    }
    printDryRun(dryRunSummary(true, `Applied. ${summary}. Restart a device that keeps its old address.`), false, r);
  });
}
