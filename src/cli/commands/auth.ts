// `vzrouter auth` manages the stored API key from a script. People should use
// `login`, which checks the key first. The token is never printed back in full.

import pc from "picocolors";
import { getCredentialStore, getCredentialStoreInfo, getSavedSession, storeLabel, withCredentialLock } from "../../auth.js";
import { resolveConfig } from "../../config.js";
import { redact, UsageError } from "../../errors.js";
import { reporter } from "../output.js";

export type AuthOpts = {
  status?: boolean;
  login?: boolean;
  logout?: boolean;
  apiKey?: string;
  account?: string;
  json?: boolean;
  readOnly?: boolean;
};

/**
 * Dispatch `vzrouter auth`. `--status` is checked first, so
 * `auth --status --api-key x` reports and writes nothing. Explicit intent wins.
 */
export async function authCommand(opts: AuthOpts): Promise<void> {
  if (opts.status) return authStatus(opts);
  if (opts.logout) {
    const { logoutCommand } = await import("./login.js");
    return logoutCommand(opts);
  }
  if (opts.login || opts.apiKey) return authLogin(opts);
  return authStatus(opts);
}

async function authLogin(opts: AuthOpts): Promise<void> {
  const apiKey = opts.apiKey || process.env.VZROUTER_PASSWORD;
  if (!apiKey) {
    throw new UsageError(
      "No API key given.",
      "Run `vzrouter login`, or pass --api-key for automation."
    );
  }
  const { account } = resolveConfig({ account: opts.account });
  const store = getCredentialStore();
  const savedTo = await withCredentialLock(() => store.setApiKey(account, apiKey) ?? store.kind);
  const r = reporter(opts);

  if (!store.persistent) {
    r.warn(
      pc.yellow(
        "Warning: this key will NOT persist after the process exits. " +
          "Use VZROUTER_PASSWORD for automation."
      )
    );
  }
  r.result(
    { saved: true, account, apiKey: redact(apiKey), credentialStore: savedTo, persistent: store.persistent },
    `Saved API key for account "${account}" (${redact(apiKey)}) in your ${storeLabel(savedTo)}.`
  );
}

function authStatus(opts: AuthOpts): void {
  const cfg = resolveConfig({ account: opts.account });
  const store = getCredentialStoreInfo();
  const status = {
    account: cfg.account,
    baseUrl: cfg.baseUrl,
    authenticated: Boolean(cfg.apiKey || getSavedSession(cfg)),
    apiKey: cfg.apiKey ? redact(cfg.apiKey) : null,
    credentialStore: store.kind,
    persistent: store.persistent,
  };

  reporter(opts).result(
    status,
    [
      `Account:       ${status.account}`,
      `Base URL:      ${status.baseUrl}`,
      `Authenticated: ${status.authenticated ? "yes" : "no"}`,
      ...(status.apiKey ? [`API key:       ${status.apiKey}`] : []),
      `Store:         ${status.credentialStore} (persistent: ${status.persistent})`,
    ].join("\n")
  );
}
