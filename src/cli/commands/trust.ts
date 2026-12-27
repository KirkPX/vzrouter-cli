// `vzrouter trust`: show the router's certificate, and record it when it changed.
//
// The CLI refuses to talk to a router whose certificate differs from the one it
// recorded at sign-in, because that is what an impostor on the network looks like.
// A real router also gets a new certificate after a reset or some updates. This
// command shows both fingerprints and records the new one only after confirmation.

import pc from "picocolors";
import { resolveConfig } from "../../config.js";
import { updateSettings } from "../../settings.js";
import { readCertificate } from "../../transport.js";
import { abortOutcome, confirmDestructive, dryRunSummary, printDryRun } from "../guardrails.js";
import { reporter } from "../output.js";

type Opts = { json?: boolean; account?: string; yes?: boolean; dryRun?: boolean };

export async function trustCommand(opts: Opts = {}): Promise<void> {
  const r = reporter(opts);
  const { baseUrl, certFingerprint } = resolveConfig({ account: opts.account });
  const cert = await readCertificate(baseUrl);
  const details = { router: baseUrl, issuer: cert.issuer, validTo: cert.validTo, recorded: certFingerprint ?? null, current: cert.fingerprint256 };

  if (certFingerprint === cert.fingerprint256) {
    printDryRun(dryRunSummary(false, `The router's certificate matches the one recorded (${cert.issuer}).`), Boolean(opts.dryRun), r, details);
    return;
  }
  const summary = `Record the certificate of ${baseUrl} (${cert.issuer || "unknown issuer"}), fingerprint ${cert.fingerprint256}`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, details);
    return;
  }
  if (!/verizon/i.test(cert.issuer)) {
    r.warn(pc.yellow("Warning: this certificate does not name Verizon as its issuer."));
  }
  if (certFingerprint) {
    r.warn(
      pc.yellow(
        `The certificate changed. Recorded: ${certFingerprint}\nNow:      ${cert.fingerprint256}\n` +
          "Accept it only if you know the router was replaced, reset or updated."
      )
    );
  }
  const confirm = await confirmDestructive(`${summary}?`, opts);
  if (!confirm.confirmed) {
    r.result(abortOutcome(confirm.reason, "Certificate not recorded."), "Certificate not recorded.");
    if (confirm.reason === "needs-yes") process.exitCode = 1;
    return;
  }
  updateSettings({ certFingerprint: cert.fingerprint256 });
  printDryRun(dryRunSummary(true, "Router certificate recorded."), false, r, details);
}
