// `vzrouter doctor` checks this computer (runtime, command, settings, credential
// store, password, certificate), then signs in to the router and checks its Wi-Fi
// networks and devices. `--repair` puts a renamed or switched-off network back the
// way the settings say it should be; it never changes the main network. `--install`
// checks this computer only, with no network call. The JSON follows a shared doctor
// contract, so a hub command can join it with the other device CLIs. It never prints
// a secret, and it reports problems without stopping.

import { createRequire } from "node:module";
import { accessSync, constants, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pc from "picocolors";
import { credentialsFilePath, getCredentialStoreInfo, getSavedSession } from "../../auth.js";
import { getConfigPath, resolveConfig } from "../../config.js";
import { loadSettings, type Settings } from "../../settings.js";
import { reporter } from "../output.js";
import { createClient } from "../client-helpers.js";
import { assertWritable, confirmDestructive } from "../guardrails.js";
import type { NetworkName } from "../../client.js";
import { ConfigError, NetworkError, TimeoutError } from "../../errors.js";
import {
  diagnoseRouter,
  normaliseMac,
  planRepair,
  routerDevices,
  type Finding,
  type RouterDevice,
  type RouterSnapshot,
} from "../../diagnose.js";

const COMMAND = "vzrouter";
const PACKAGE = "vzrouter-cli";

type CheckResult = {
  name: string;
  ok: boolean;
  value: string;
  fix?: string[];
};

export type DoctorOptions = {
  install?: boolean;
  json?: boolean;
  repair?: boolean;
  dryRun?: boolean;
  yes?: boolean;
  readOnly?: boolean;
  device?: string;
  account?: string;
  /** Seconds to wait after a repair before checking again. Tests set 0. */
  settleSeconds?: number;
};

export async function doctorCommand(opts: DoctorOptions = {}): Promise<void> {
  const pathCheck = commandOnPathCheck();
  const checks: CheckResult[] = [
    { name: "Node.js", ok: isSupportedNode(), value: process.version },
    { name: "Platform", ok: true, value: `${process.platform}/${process.arch}` },
    pathCheck,
  ];

  // Doctor exists to diagnose problems, so a broken settings file is a result
  // here and not a crash. The checks below carry on as if the file were empty.
  let settings: Settings = {};
  try {
    settings = loadSettings();
    checks.push({ name: "Config file", ok: true, value: getConfigPath() });
  } catch (error) {
    checks.push({
      name: "Config file",
      ok: false,
      value: getConfigPath(),
      fix: [(error as Error).message],
    });
  }

  const cfg = resolveConfig({}, settings);
  const hasSession = !opts.install && Boolean(getSavedSession(cfg));
  checks.push({ name: "Router address", ok: Boolean(cfg.baseUrl), value: cfg.baseUrl });
  checks.push({
    name: "Router password",
    // Never the password itself, only whether one is reachable.
    ok: Boolean(cfg.apiKey) || hasSession,
    value: cfg.apiKey
      ? "present"
      : hasSession ? "saved session available" : "not found — run `vzrouter login`, or set VZROUTER_PASSWORD",
  });
  checks.push({
    name: "Router certificate",
    ok: Boolean(cfg.certFingerprint),
    value: cfg.certFingerprint
      ? `recorded (${cfg.certFingerprint.slice(0, 23)}…)`
      : "not recorded yet — `vzrouter login` records it",
  });
  checks.push(credentialStoreCheck());

  const r = reporter(opts);

  // --install keeps the old behaviour: install checks only, no network.
  if (opts.install) {
    const pretty = checks.map(formatCheck).join("\n");
    r.result({ ok: checks.every((c) => c.ok), checks }, pretty);
    if (pathCheck.ok) {
      r.warn("\n" + pc.green("Installed.") + " Next: " + pc.cyan(`${COMMAND} login`));
    } else {
      r.warn(
        "\n" +
          pc.yellow(`Almost there — the \`${COMMAND}\` command is not reachable yet.`) +
          "\nDo this, then run " +
          pc.cyan(`${COMMAND} login`) +
          ":\n" +
          (pathCheck.fix ?? []).map((line) => `  ${line}`).join("\n")
      );
    }
    return;
  }

  if (opts.repair && !opts.dryRun) assertWritable(opts);

  let findings: Finding[] = [];
  let devices: RouterDevice[] = [];
  if ((!cfg.apiKey && !hasSession) || !cfg.certFingerprint) {
    findings.push({
      id: "router.signin",
      target: "router",
      status: "fail",
      summary: "The CLI is not signed in to the router, so it checked only this computer.",
      fix: { by: "person", risk: "low", step: "Run `vzrouter login`." },
    });
  } else {
    ({ findings, devices } = await checkRouter(opts, settings, r));
  }

  if (opts.device) {
    const want = opts.device.toLowerCase();
    devices = devices.filter((d) => d.mac === normaliseMac(want) || d.name.toLowerCase() === want || d.address === want);
  }

  const ok = checks.every((c) => c.ok) && findings.every((f) => f.status !== "fail");
  const data = { ok, cli: COMMAND, checkedAt: new Date().toISOString(), checks, devices, findings };
  r.result(data, prettyReport(checks, findings, devices));
  if (!ok) process.exitCode = 1;
}

async function checkRouter(
  opts: DoctorOptions,
  settings: Settings,
  r: ReturnType<typeof reporter>
): Promise<{ findings: Finding[]; devices: RouterDevice[] }> {
  const expect = settings.expect ?? {};
  try {
    return await createClient(opts).withSession(async (c) => {
      const snap = async (): Promise<RouterSnapshot> => ({
        now: Date.now(),
        details: await c.routerDetails(),
        wifi: { primary: await c.wifi("primary"), guest: await c.wifi("guest"), iot: await c.wifi("iot") },
        devices: (await c.devices()).deviceList ?? [],
      });
      let snapshot = await snap();
      let findings = diagnoseRouter(snapshot, expect);
      if (!opts.repair) return { findings, devices: routerDevices(snapshot) };

      const repairs: Finding[] = [];
      for (const f of findings) {
        if (f.status !== "fail" || f.fix?.by !== "cli") continue;
        if (f.fix.risk === "high") {
          f.repair = { attempted: false, result: "skipped", detail: "This changes the main network, so you decide it." };
          repairs.push(f);
          continue;
        }
        const network = f.fix.params?.network as NetworkName;
        const bands = snapshot.wifi[network]?.wifiInfoList ?? [];
        const send = planRepair(f, bands);
        if (!send) continue;
        if (opts.dryRun) {
          f.repair = { attempted: false, result: "skipped", detail: "dry run" };
          repairs.push(f);
          continue;
        }
        const confirm = await confirmDestructive(`${f.summary} Fix it?`, opts);
        if (!confirm.confirmed) {
          f.repair = { attempted: false, result: "skipped", detail: confirm.reason === "needs-yes" ? "needs --yes" : "declined" };
          repairs.push(f);
          continue;
        }
        try {
          await c.updateWifi(network, send);
          // The router replaces the whole band list. The next fix on this network
          // must start from what was just sent, or it would undo this one.
          snapshot.wifi[network] = { ...snapshot.wifi[network], wifiInfoList: send };
          f.repair = { attempted: true, result: "fixed" };
        } catch (error) {
          f.repair = { attempted: true, result: "failed", detail: (error as Error).message };
        }
        repairs.push(f);
      }

      if (repairs.some((f) => f.repair?.attempted)) {
        // The router restarts its Wi-Fi after a change. Check again once it is back,
        // so the report says what is fixed, not what was tried.
        r.warn("Waiting for the router to restart its Wi-Fi, then checking again…");
        await sleep((opts.settleSeconds ?? 20) * 1000);
        snapshot = await snap();
        const after = diagnoseRouter(snapshot, expect);
        for (const f of repairs) {
          if (f.repair?.result !== "fixed") continue;
          const still = after.find((a) => a.id === f.id && a.target === f.target && a.status === "fail");
          if (still) f.repair = { attempted: true, result: "failed", detail: "The router accepted the change, but it did not stick." };
        }
        // Keep the repair record on each finding; take everything else from the fresh check.
        findings = after.filter((a) => a.status !== "fail").concat(repairs.filter((f) => f.repair?.result !== "fixed"));
        findings.push(...repairs.filter((f) => f.repair?.result === "fixed").map((f) => ({ ...f, status: "ok" as const })));
      }
      return { findings, devices: routerDevices(snapshot) };
    });
  } catch (error) {
    if (error instanceof NetworkError || error instanceof TimeoutError || error instanceof ConfigError) {
      return {
        findings: [
          {
            id: error instanceof ConfigError ? "router.certificate" : "router.unreachable",
            target: "router",
            status: "fail",
            summary: error.message,
            fix: { by: "person", risk: "low", step: ("hint" in error && typeof error.hint === "string" ? error.hint : undefined) ?? "Check this computer is on the home Wi-Fi, with no VPN." },
          },
        ],
        devices: [],
      };
    }
    throw error;
  }
}

function formatCheck(check: CheckResult): string {
  return [
    `${check.ok ? pc.green("OK  ") : pc.yellow("WARN")} ${check.name}: ${check.value}`,
    ...(check.fix ?? []).map((line) => `     ${pc.dim(line)}`),
  ].join("\n");
}

const MARK = { ok: pc.green("OK  "), warn: pc.yellow("WARN"), fail: pc.red("FAIL") } as const;

function prettyReport(checks: CheckResult[], findings: Finding[], devices: RouterDevice[]): string {
  const lines = ["This computer", ...checks.map(formatCheck), "", "Router"];
  for (const f of findings) {
    lines.push(`${MARK[f.status]} ${f.summary}`);
    if (f.cause) lines.push(`     ${pc.dim(f.cause)}`);
    if (f.repair) lines.push(`     ${pc.cyan(`repair: ${f.repair.result}${f.repair.detail ? ` (${f.repair.detail})` : ""}`)}`);
    else if (f.status !== "ok" && f.fix?.step) lines.push(`     ${pc.dim(`To fix: ${f.fix.step}`)}`);
    else if (f.status !== "ok" && f.fix?.by === "cli") lines.push(`     ${pc.dim("To fix: run `vzrouter doctor --repair`.")}`);
  }
  const offline = devices.filter((d) => !d.online).length;
  lines.push("", `Devices: ${devices.length - offline} online, ${offline} known but offline. See \`vzrouter devices\`.`);
  return lines.join("\n");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function credentialStoreCheck(): CheckResult {
  const store = getCredentialStoreInfo();
  let keyringInstalled = false;
  try {
    createRequire(import.meta.url).resolve("@napi-rs/keyring");
    keyringInstalled = true;
  } catch {
    // not installed, or not loadable on this platform
  }

  let value: string;
  if (store.kind === "file") {
    value = `no keychain here (credentials persist in ${credentialsFilePath()})`;
  } else if (keyringInstalled && store.kind === "keyring") {
    value = `OS keychain (or ${credentialsFilePath()} where the keychain is closed, as over SSH)`;
  } else {
    value = "in memory (credentials do not persist; use VZROUTER_PASSWORD for automation)";
  }
  return { name: "Credential store", ok: store.persistent, value };
}

/**
 * Is the command actually runnable by name?
 *
 * The CLI cannot report this failure when it is run by name: if the command is
 * missing, the shell prints an error and nothing here ever runs. So `npm run
 * doctor` calls this through Node directly, which works before the command resolves.
 */
export function commandOnPathCheck(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  // argv[1] is the entry script, which is what the installed command links to.
  // The module path is not usable here: the bundler splits the code, so
  // import.meta.url points at a chunk that no installed command references.
  ownEntry: string = process.argv[1] ?? fileURLToPath(import.meta.url)
): CheckResult {
  const name = `${COMMAND} on PATH`;
  const found = findCommandOnPath(COMMAND, env, platform);

  if (!found) {
    return {
      name,
      ok: false,
      value: `not found — the \`${COMMAND}\` command will not be recognised yet`,
      fix:
        platform === "win32"
          ? [
              "`npm link` writes its launcher scripts to %APPDATA%\\npm.",
              "Open a NEW terminal — an existing one keeps the old PATH.",
              "Still missing? Check that directory is on your PATH:",
              "  npm config get prefix",
              "  $env:PATH -split ';' | Select-String 'npm'",
            ]
          : [
              "Run `npm link` in the repo, then open a new terminal.",
              "Still missing? Check npm's bin directory is on your PATH:",
              "  npm config get prefix    # binaries are in <prefix>/bin",
            ],
    };
  }

  // Finding a command of this name is not enough. Another tool of the same name
  // earlier on PATH wins, and the user gets its errors while believing they
  // are running this one.
  if (!pointsAtUs(found, ownEntry, platform)) {
    return {
      name,
      ok: false,
      value: `shadowed — \`${COMMAND}\` runs ${found}, which is not this CLI`,
      fix: [
        "Another program of the same name comes first on your PATH.",
        "If you already fixed your PATH, open a NEW terminal — this one",
        "still has the PATH it started with.",
        "Otherwise put npm's bin directory ahead of the other program.",
        `This CLI lives at ${ownEntry}`,
      ],
    };
  }

  return { name, ok: true, value: found };
}

/** Does the command on PATH actually lead back to this build? */
function pointsAtUs(found: string, ownEntry: string, platform: NodeJS.Platform): boolean {
  try {
    if (realpathSync(found) === realpathSync(ownEntry)) return true;
  } catch {
    // fall through to the Windows check
  }

  // npm writes .cmd and .ps1 wrapper scripts on Windows rather than symlinks, so
  // there is no path to compare. Read the wrapper and look for the package.
  if (platform === "win32") {
    try {
      return readFileSync(found, "utf-8").includes(PACKAGE);
    } catch {
      return false;
    }
  }

  return false;
}

function findCommandOnPath(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string | null {
  // Windows resolves a bare name through PATHEXT, and npm writes several
  // wrappers. Any one of them makes the command work.
  const candidates =
    platform === "win32" ? [`${name}.cmd`, `${name}.ps1`, `${name}.exe`, name] : [name];

  const dirs = (env.PATH ?? "").split(path.delimiter).filter(Boolean);

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const full = path.join(dir, candidate);
      try {
        accessSync(full, platform === "win32" ? constants.F_OK : constants.X_OK);
        return full;
      } catch {
        // keep looking
      }
    }
  }

  return null;
}

/** The versions named by `engines` in package.json. The build tools need them. */
export function isSupportedNode(version: string = process.version): boolean {
  const [major = 0, minor = 0] = version.replace(/^v/, "").split(".").map(Number);
  if (major === 22) return minor >= 18;
  if (major === 24) return minor >= 11;
  return major >= 26;
}
