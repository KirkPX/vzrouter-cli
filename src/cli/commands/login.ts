// `vzrouter login` is the single-call sign-in. It serves a page on loopback,
// opens the browser, receives the router's admin password, verifies it against the
// router and stores it.
//
// It also records the router's certificate the first time (trust on first use), so
// every later connection can prove it reaches the same router. `--account` names a
// second router.
import pc from "picocolors";
import { getCredentialStore, getSavedSession, storeLabel, type StoreKind } from "../../auth.js";
import { RouterClient } from "../../client.js";
import { resolveConfig } from "../../config.js";
import { ApiError, LoginError } from "../../errors.js";
import { updateSettings } from "../../settings.js";
import { isLocalHttp, readCertificate } from "../../transport.js";
import { runBrowserLogin } from "../../login/server.js";
import { promptSecret } from "../../login/prompt.js";
import { assertWritable } from "../guardrails.js";
import { reporter } from "../output.js";

export type LoginOpts = {
  json?: boolean;
  readOnly?: boolean;
  paste?: boolean;
  force?: boolean;
  account?: string;
};

type Verified = {
  account: string;
  identity: string | null;
  credentialStore: StoreKind;
  certificate: { fingerprint256: string; issuer: string; recorded: boolean };
};

export async function loginCommand(opts: LoginOpts = {}): Promise<void> {
  const r = reporter(opts);
  const cfg = resolveConfig({ account: opts.account });
  const { account, apiKey, baseUrl, certFingerprint } = cfg;

  if (!opts.force && (apiKey || getSavedSession(cfg))) {
    if (apiKey && !getSavedSession(cfg) && (certFingerprint || isLocalHttp(baseUrl))) {
      await new RouterClient(cfg).withSession(async () => undefined);
      r.result({ loggedIn: true, account, changed: true }, `Signed in (${account}).`);
      return;
    }
    r.result(
      { loggedIn: true, account, changed: false },
      `Already signed in (${account}).\n` +
        pc.dim("Run `vzrouter login --force` to sign in again.")
    );
    return;
  }

  // Read the certificate before asking for the password, so a wrong address or an
  // impostor is caught before the password is typed. A test router on this machine
  // speaks plain http and has no certificate; the transport allows that only there.
  const cert = isLocalHttp(baseUrl)
    ? { fingerprint256: "", issuer: "", subject: "", validTo: "" }
    : await readCertificate(baseUrl);
  if (cert.fingerprint256 && certFingerprint && cert.fingerprint256 !== certFingerprint) {
    throw new LoginError(
      `The router at ${baseUrl} shows a different certificate from the one recorded, so the password was not asked for.`,
      "If the router was replaced, reset or updated, run `vzrouter trust` to check and record the new certificate."
    );
  }
  if (cert.fingerprint256 && !certFingerprint) {
    r.note(`Router certificate: ${cert.issuer || "unknown issuer"}\nFingerprint: ${cert.fingerprint256}`);
    if (!/verizon/i.test(cert.issuer)) {
      r.warn(pc.yellow(`Warning: this certificate does not name Verizon as its issuer. Check ${baseUrl} is your router.`));
    }
  }
  const target = {
    account,
    baseUrl,
    fingerprint: cert.fingerprint256,
    issuer: cert.issuer,
    recorded: Boolean(cert.fingerprint256) && !certFingerprint,
  };

  const verified =
    opts.paste || !canUseBrowser()
      ? await pasteLogin(target)
      : await runBrowserLogin<Verified>({ accept: (c) => verify(c, target) });

  const { persistent } = getCredentialStore();
  if (!persistent) {
    r.warn(
      pc.yellow(
        "Warning: this password will not persist after the process exits. Use VZROUTER_PASSWORD for automation."
      )
    );
  }
  r.result(
    { loggedIn: true, ...verified, persistent },
    `${pc.green("Signed in")}${verified.identity ? ` to ${verified.identity}` : ""}.\n` +
      pc.dim(`Password saved to your ${storeLabel(verified.credentialStore)}.`) +
      (verified.certificate.recorded ? pc.dim("\nRouter certificate recorded.") : "") +
      "\n\nTry it: " +
      pc.cyan("vzrouter status")
  );
}

export async function logoutCommand(opts: LoginOpts = {}): Promise<void> {
  assertWritable(opts);
  const { account, baseUrl, apiKey, certFingerprint, timeoutMs } = resolveConfig({ account: opts.account });
  await new RouterClient({ account, baseUrl, apiKey, certFingerprint, timeoutMs }).logout(true);
  reporter(opts).result({ cleared: true, account }, pc.green(`Signed out (${account}).`));
}

/** True when a usable key is already on hand. */
export function isConfigured(): boolean {
  const cfg = resolveConfig();
  return Boolean(cfg.apiKey || getSavedSession(cfg));
}

type Target = { account: string; baseUrl: string; fingerprint: string; issuer: string; recorded: boolean };

async function pasteLogin(target: Target): Promise<Verified> {
  const credential = await promptSecret("Router admin password (on the router's sticker): ");
  if (!credential) throw new LoginError("Nothing entered.");
  return await verify(credential, target);
}

/**
 * Prove the password works against the router, THEN store it.
 *
 * Storing first would report a typo as success and fail later somewhere less
 * obvious. Keep the verified session so the next command can reuse it.
 */
async function verify(credential: string, target: Target): Promise<Verified> {
  const password = credential.trim();
  if (!password) throw new LoginError("Nothing entered.");

  const client = new RouterClient({
    account: target.account,
    baseUrl: target.baseUrl,
    apiKey: password,
    certFingerprint: target.fingerprint || undefined,
  });
  let model = "";
  let credentialStore: StoreKind | void;
  try {
    credentialStore = await client.login(true);
    const details = await client.routerDetails();
    model = typeof details.deviceModel === "string" ? details.deviceModel : "";
  } catch (error) {
    if (error instanceof ApiError && error.status === 429) {
      throw new LoginError(
        "The router already has the most admin sessions it allows.",
        "Sign out of the router's web page in your browser, or wait about 15 minutes, then try again."
      );
    }
    throw error;
  }

  if (target.recorded) updateSettings({ certFingerprint: target.fingerprint });
  const host = new URL(target.baseUrl).host;
  return {
    account: target.account,
    identity: model ? `${model} at ${host}` : host,
    credentialStore: credentialStore ?? getCredentialStore().kind,
    certificate: { fingerprint256: target.fingerprint, issuer: target.issuer, recorded: target.recorded },
  };
}

function canUseBrowser(): boolean {
  // No terminal to return to, or an explicitly headless environment: the
  // browser has nowhere to open.
  if (process.env.VZROUTER_CLI_NO_BROWSER) return false;
  return process.stdout.isTTY === true;
}
