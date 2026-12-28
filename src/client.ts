// The router client. One place that talks to the router, so sign-in, timeout, retry and
// error redaction are the same for every command.
//
// The router's admin page is a web app over a JSON API: about 160 POST calls under
// /CRSP/. The sign-in works like this, taken from the admin page's own code:
//   1. POST /CRSP/open/getLoginToken                 (no body)
//   2. POST /CRSP/open/login  Authorization: Basic base64("admin:<password>")
//      body {"keepMeSignIn": false}  -> a session cookie
//   3. GET  /CreateXSRFToken  -> response header x-xsrf-token
// Every later call sends the cookies and that token back in the x-xsrf-token header.
//
// Commands reuse the session from the system keychain or private credentials file.
// Sign out with `vzrouter logout`.

import { getCredentialStore, getSavedSession, requireApiKey, withCredentialLock, type SavedSession, type StoreKind } from "./auth.js";
import { BINARY_READS, PUBLIC_READS } from "./endpoints.js";
import { ApiError, ConfigError, LoginError, UsageError } from "./errors.js";
import { pinnedTransport, type Transport, type TransportResponse } from "./transport.js";

export type ClientOptions = {
  baseUrl: string;
  /** The router's admin password (the "network settings password" on its sticker). */
  apiKey: string | null;
  /** The account used to keep a session across commands. */
  account?: string;
  /** SHA-256 fingerprint of the router's certificate, recorded at sign-in. */
  certFingerprint?: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseDelayMs?: number;
  onRetry?: (info: RetryInfo) => void;
  /** Replaces the network layer. Tests pass a fake router here. */
  transport?: Transport;
};

export type RetryInfo = {
  attempt: number;
  maxRetries: number;
  delayMs: number;
  status: number;
  operation: string;
};

export type RequestMethod = "GET" | "POST";

/** Network types the router uses for its three Wi-Fi networks. */
export const NETWORK_TYPES = { primary: 0, guest: 1, iot: 2 } as const;
export type NetworkName = keyof typeof NETWORK_TYPES;

export type WifiBand = {
  radioAlias: string;
  radioEnabled?: boolean;
  ssid?: string;
  key?: string;
  enabled?: boolean;
  securityType?: number;
  ssidBroadcastEnabled?: boolean;
  wmmConfig?: unknown;
  macAddressControl?: unknown;
  groupKeyConfig?: unknown;
  [extra: string]: unknown;
};

export type WifiDetails = { wifiInfoList?: WifiBand[]; sonEnabled?: boolean; [extra: string]: unknown };

/** The fields the admin page sends back for each band when it saves a Wi-Fi network. */
export const BAND_FIELDS = [
  "radioAlias",
  "radioEnabled",
  "ssid",
  "key",
  "enabled",
  "securityType",
  "ssidBroadcastEnabled",
  "wmmConfig",
  "macAddressControl",
  "groupKeyConfig",
] as const;

export class RouterClient {
  private readonly baseUrl: string;
  private readonly apiKey: string | null;
  private readonly account?: string;
  private readonly certFingerprint?: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseDelayMs: number;
  private readonly onRetry?: (info: RetryInfo) => void;
  private readonly transport: Transport;
  private readonly cookies = new Map<string, string>();
  private xsrf: string | undefined;
  private session?: SavedSession;
  private signedInHere = false;

  constructor(options: ClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.account = options.account;
    this.certFingerprint = options.certFingerprint;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 3;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? 1_000;
    this.onRetry = options.onRetry;
    this.transport = options.transport ?? pinnedTransport(options.certFingerprint);
  }

  /** Use the saved session for this command. */
  async withSession<T>(fn: (client: RouterClient) => Promise<T>): Promise<T> {
    await this.ensureSession();
    return fn(this);
  }

  /** Explicit sign-in verifies the supplied password, even if a session exists. */
  async login(savePassword = false): Promise<StoreKind | void> {
    return this.withLock(async (assertHeld) => {
      await this.signIn(assertHeld, true);
      if (savePassword && this.account !== undefined && this.apiKey) {
        const store = getCredentialStore();
        return store.setApiKey(this.account, this.apiKey) ?? store.kind;
      }
    });
  }

  private async signIn(assertHeld: () => void, force = false): Promise<void> {
    const apiKey = this.apiKey;
    requireApiKey(apiKey);
    const store = this.account === undefined ? undefined : getCredentialStore();
    const backoffEntry = `signInBackoff:${this.account}`;
    const backoffPrefix = `${this.baseUrl} ${this.certFingerprint ?? ""} `;
    const backoff = store?.getSecret(backoffEntry) ?? "";
    const [retryAt, refusal] = backoff.startsWith(backoffPrefix)
      ? backoff.slice(backoffPrefix.length).split("/").map(Number)
      : [0, 0];
    if ((!force || refusal === 429) && retryAt > Date.now()) {
      throw new LoginError(
        "The router recently refused sign-in.",
        `Try again in ${Math.ceil((retryAt - Date.now()) / 1000)} seconds. Check the password if the router refuses it again.`
      );
    }

    this.signedInHere = true;
    this.cookies.clear();
    this.xsrf = undefined;
    const tokenPath = "/CRSP/open/getLoginToken";
    const preflight = await this.send("POST", tokenPath, undefined, {}, { label: "sign in (token)" });
    if (preflight.status !== 200) throw this.apiError(preflight, `POST ${tokenPath}`);
    assertHeld();
    const credential = Buffer.from(`admin:${apiKey}`, "utf-8").toString("base64");
    const res = await this.send(
      "POST",
      "/CRSP/open/login",
      { keepMeSignIn: false },
      { Authorization: `Basic ${credential}` },
      { label: "sign in", maxAttempts: 1 }
    );
    assertHeld();
    if (res.status === 429 || res.status === 401) {
      const delay = res.status === 429 ? retryDelayMs(res, 1, this.retryBaseDelayMs) : 30_000;
      store?.setSecret(backoffEntry, `${backoffPrefix}${Date.now() + delay}/${res.status}`);
    }
    if (res.status === 401) {
      throw new LoginError(
        "The router refused the admin password.",
        "Check the password on the router's sticker (it is case-sensitive), then run `vzrouter login --force`. The router counts failed tries and may lock sign-in for a while."
      );
    }
    if (res.status !== 200) throw this.apiError(res, "POST /CRSP/open/login");
    if (!await this.refreshToken() || this.cookies.size === 0) {
      throw new ConfigError(
        "The router did not give a complete session.",
        "Sign out of the router's web page in the browser, then try again."
      );
    }
    this.saveSession(assertHeld);
    if (backoff) store?.deleteSecret(backoffEntry);
  }

  /** End the saved session without starting a new one. */
  async logout(forgetPassword = false): Promise<void> {
    await this.withLock(async (assertHeld) => {
      const session = this.account === undefined ? this.session : this.savedSession();
      const store = this.account === undefined ? undefined : getCredentialStore();
      try {
        if (!session) return;
        this.loadSession(session);
        const sendLogout = () => {
          assertHeld();
          return this.send("POST", "/CRSP/logout", undefined, this.tokenHeader(), { label: "sign out" });
        };
        let res = await sendLogout();
        assertHeld();
        if (authRejected(res) && await this.refreshToken()) res = await sendLogout();
        if (!authRejected(res) && (res.status < 200 || res.status >= 300)) {
          throw this.apiError(res, "POST /CRSP/logout");
        }
      } finally {
        if (store && this.account !== undefined) {
          assertHeld();
          store.deleteSession(this.account);
          if (forgetPassword) store.deleteApiKey(this.account);
        }
        this.session = undefined;
        this.cookies.clear();
        this.xsrf = undefined;
      }
    });
  }

  /** Call a router endpoint, renewing a rejected session within the sign-in limit. */
  async call<T = Record<string, unknown>>(endpoint: string, body?: unknown): Promise<T> {
    const path = endpointPath(endpoint);
    const res = await this.authenticatedCall(path, body);
    if (res.status === 204 && ["/CRSP/getLogs", "/CRSP/getBackhaulLogs"].includes(path)) {
      return { logs: "" } as T;
    }
    if (res.status === 405 && path === "/CRSP/getNodeSpeedTestResult") {
      return { state: "not-started" } as T;
    }
    if (res.status !== 200) throw this.apiError(res, `POST ${path}`);
    return parseJson(res.body) as T;
  }

  async download(endpoint: string, body?: unknown, backupPassword?: string): Promise<Buffer> {
    if (!BINARY_READS.includes(endpoint)) throw new UsageError("This endpoint does not return a file.");
    const path = endpointPath(endpoint);
    const encoded = encodeBackupPassword(backupPassword);
    const res = await this.authenticatedCall(path, downloadBody(endpoint, body), {
      binary: true,
      headers: { Responsetype: "blob", ...(encoded ? { XAuthDocument: encoded } : {}) },
      timeoutMs: ["exportManualSave", "debugInformation"].includes(endpoint) ? 90_000 : undefined,
    });
    if (res.status !== 200) throw this.apiError(res, `POST ${path}`, [backupPassword, encoded]);
    if (!res.bytes?.length) throw new ConfigError("The router returned an empty download.");
    const contentType = headerValue(res, "content-type") ?? "";
    const start = res.bytes.subarray(0, 64).toString("utf-8").trimStart();
    if (/application\/json|text\/html/i.test(contentType) || /^<(?:!doctype|html)/i.test(start)) {
      throw new ConfigError("The router returned a message instead of a file.");
    }
    return res.bytes;
  }

  async change(
    endpoint: string,
    body?: unknown,
    options: { upload?: Buffer; headers?: Record<string, string>; timeoutMs?: number; backupPassword?: string } = {}
  ): Promise<unknown> {
    const path = endpointPath(endpoint);
    const encoded = encodeBackupPassword(options.backupPassword);
    const res = await this.authenticatedCall(path, body, {
      upload: options.upload,
      timeoutMs: options.timeoutMs,
      headers: { ...options.headers, ...(encoded ? { XAuthDocument: encoded } : {}) },
    });
    const result = parseJson(res.body);
    const secret = path === "/CRSP/updatePassword" && body && typeof body === "object"
      ? (body as Record<string, unknown>).password : undefined;
    if (res.status < 200 || res.status >= 300) {
      throw this.apiError(res, `POST ${path}`, [options.backupPassword, encoded, typeof secret === "string" ? secret : undefined]);
    }
    if (path === "/CRSP/updatePassword" || encoded) return {};
    return result;
  }

  private async authenticatedCall(
    path: string,
    body: unknown,
    options: { binary?: boolean; upload?: Buffer; headers?: Record<string, string>; timeoutMs?: number } = {}
  ): Promise<TransportResponse> {
    await this.ensureSession();
    const used = this.session;
    const sendCall = () => this.send("POST", path, body, {
      ...this.tokenHeader(),
      ...options.headers,
    }, options);
    let res = await sendCall();
    if (authRejected(res)) {
      res = await this.withLock(async (assertHeld) => {
        const saved = this.savedSession();
        if (saved && saved.savedAt !== used?.savedAt) {
          this.loadSession(saved);
          res = await sendCall();
          if (!authRejected(res)) return res;
        } else if (this.account !== undefined && !saved) {
          // A concurrent logout cleared this session.
          return res;
        }

        assertHeld();
        if (await this.refreshToken()) {
          this.saveSession(assertHeld);
          res = await sendCall();
          if (!authRejected(res)) return res;
        }
        if (!this.signedInHere) {
          await this.signIn(assertHeld);
          res = await sendCall();
        }
        return res;
      });
    }
    if (res.status === 200) await this.saveChangedCookies();
    return res;
  }

  private async ensureSession(): Promise<void> {
    if (this.session) return;
    const saved = this.savedSession();
    if (saved) {
      this.loadSession(saved);
      return;
    }
    await this.withLock(async (assertHeld) => {
      const current = this.savedSession();
      if (current) this.loadSession(current);
      else if (!this.session) await this.signIn(assertHeld);
    });
  }

  private withLock<T>(fn: (assertHeld: () => void) => Promise<T>): Promise<T> {
    return this.account === undefined ? fn(() => {}) : withCredentialLock(fn);
  }

  private savedSession(): SavedSession | null {
    const { account, baseUrl, certFingerprint } = this;
    return getSavedSession({ account, baseUrl, certFingerprint });
  }

  private loadSession(session: SavedSession): void {
    this.session = session;
    this.xsrf = session.xsrf;
    this.cookies.clear();
    for (const [name, value] of session.cookies) this.cookies.set(name, value);
  }

  private saveSession(assertHeld: () => void): void {
    assertHeld();
    if (!this.xsrf || this.cookies.size === 0) return;
    const storedAt = this.account === undefined ? this.session?.savedAt : getCredentialStore().getSession(this.account)?.savedAt;
    const session: SavedSession = {
      baseUrl: this.baseUrl,
      certFingerprint: this.certFingerprint,
      savedAt: Math.max(Date.now(), (storedAt ?? 0) + 1),
      cookies: [...this.cookies],
      xsrf: this.xsrf,
    };
    if (this.account !== undefined) getCredentialStore().setSession(this.account, session);
    this.session = session;
  }

  private async saveChangedCookies(): Promise<void> {
    const session = this.session;
    if (!session || (session.cookies.length === this.cookies.size &&
        session.cookies.every(([name, value]) => this.cookies.get(name) === value))) return;
    await this.withLock(async (assertHeld) => {
      if (this.account === undefined || this.savedSession()?.savedAt === session.savedAt) this.saveSession(assertHeld);
    });
  }

  // ── Typed calls ───────────────────────────────────────────────────────────

  /** Read an admin-page endpoint that does not require a router session. */
  async readOpen<T = Record<string, unknown>>(endpoint: string, body?: unknown): Promise<T> {
    if (!PUBLIC_READS.includes(endpoint)) throw new UsageError("This endpoint requires the router session.");
    const path = endpointPath(endpoint);
    const res = await this.send("POST", path, body, {}, { useCookies: false });
    if (res.status !== 200) throw this.apiError(res, `POST ${path}`);
    return parseJson(res.body) as T;
  }

  /** Model and mode. Needs no sign-in. */
  modelName(): Promise<Record<string, unknown>> {
    return this.readOpen("open/getModelName");
  }

  homePage(): Promise<Record<string, unknown>> {
    return this.call("getHomePageDetails");
  }

  routerDetails(): Promise<Record<string, unknown>> {
    return this.call("getRouterDetails");
  }

  devices(): Promise<{ deviceList?: Record<string, unknown>[] }> {
    return this.call("getDeviceDetails");
  }

  wifi(network: NetworkName): Promise<WifiDetails> {
    return this.call("getWifiDetailsByNetworkType", { networkType: NETWORK_TYPES[network] });
  }

  updateWifi(network: NetworkName, bands: WifiBand[]): Promise<Record<string, unknown>> {
    return this.call("updateWifiDetailsByNetworkType", {
      networkType: NETWORK_TYPES[network],
      wifiInfoList: bands,
    });
  }

  getParameters(names: string[]): Promise<Record<string, unknown>> {
    return this.call("tr181/getParameterValues", { parameters: names, reportFormat: "NameValuePair" });
  }

  setParameters(pairs: Record<string, string>): Promise<Record<string, unknown>> {
    return this.call("tr181/updateParameterValues", { nameValuePairs: pairs });
  }

  // ── Plumbing ──────────────────────────────────────────────────────────────

  private tokenHeader(): Record<string, string> {
    return this.xsrf ? { "x-xsrf-token": this.xsrf } : {};
  }

  private async refreshToken(): Promise<boolean> {
    const res = await this.send("GET", "/CreateXSRFToken", undefined, {}, { label: "get the security token" });
    if (authRejected(res)) return false;
    if (res.status !== 200) throw this.apiError(res, "GET /CreateXSRFToken");
    const token = headerValue(res, "x-xsrf-token");
    if (!token) return false;
    this.xsrf = token;
    return true;
  }

  /** One request with cookies, a time limit and limited retries on 429. */
  private async send(
    method: RequestMethod,
    path: string,
    body: unknown,
    headers: Record<string, string>,
    options: { label?: string; maxAttempts?: number; useCookies?: boolean; binary?: boolean; upload?: Buffer; timeoutMs?: number } = {}
  ): Promise<TransportResponse> {
    const { label, maxAttempts = this.maxRetries, useCookies = true, binary, upload, timeoutMs = this.timeoutMs } = options;
    const url = buildUrl(this.baseUrl, path);
    const operation = label ?? `${method} ${path}`;
    for (let attempt = 1; ; attempt++) {
      const res = await this.transport({
        url,
        method,
        operation,
        timeoutMs,
        ...(binary ? { binary } : {}),
        ...(upload ? { upload } : {}),
        headers: {
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...(useCookies ? this.cookieHeader() : {}),
          ...headers,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      if (useCookies) this.storeCookies(res);
      if (isRetryable(res.status, method) && attempt < maxAttempts) {
        const delayMs = retryDelayMs(res, attempt, this.retryBaseDelayMs);
        if (delayMs > MAX_RETRY_WAIT_MS) return res;
        this.onRetry?.({ attempt, maxRetries: maxAttempts, delayMs, status: res.status, operation });
        await sleep(delayMs);
        continue;
      }
      return res;
    }
  }

  private cookieHeader(): Record<string, string> {
    if (this.cookies.size === 0) return {};
    return { Cookie: [...this.cookies].map(([k, v]) => `${k}=${v}`).join("; ") };
  }

  private storeCookies(res: TransportResponse): void {
    const raw = res.headers["set-cookie"];
    for (const line of Array.isArray(raw) ? raw : raw ? [raw] : []) {
      const [pair] = line.split(";");
      const eq = pair?.indexOf("=") ?? -1;
      if (!pair || eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      if (value === "" || /max-age=0|expires=thu, 01 jan 1970/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }

  private apiError(res: TransportResponse, operation: string, secrets: (string | undefined)[] = []): ApiError {
    let statusText = res.statusText;
    for (const secret of secrets) {
      if (secret) statusText = statusText.replaceAll(secret, "****");
    }
    const safeDetail = extractSafeDetail(parseJson(res.body), this.apiKey ?? undefined, secrets);
    return new ApiError({ status: res.status, statusText, operation, safeDetail });
  }
}

/** `getHomePageDetails`, `/CRSP/getHomePageDetails` and `CRSP/x` all mean the same endpoint. */
export function endpointPath(endpoint: string): string {
  const name = endpoint.trim().replace(/^\/+/, "").replace(/^CRSP\//, "");
  if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.:-]+)*$/.test(name) || name.includes("//") || name.includes("..")) {
    throw new UsageError(
      `"${endpoint}" is not a router endpoint name.`,
      "Use a name such as getHomePageDetails. `vzrouter call --list` shows them all."
    );
  }
  return `/CRSP/${name}`;
}

// Convert the admin page's numeric menu selection to the format the router accepts.
function downloadBody(endpoint: string, body: unknown): unknown {
  if (endpoint !== "downloadLogs" || typeof body !== "number") return body;
  const logTypes = ["system", "security", "advanced", "firewall", "wdhcp", "ldhcp", "wifi", "wdhcp", "backhaul", "migration"];
  const logType = logTypes[body];
  if (!logType) throw new UsageError("Unknown log category. Pass a body with a logType such as wifi or system.");
  return { logType };
}

/** Match btoa in the router's admin page. */
function encodeBackupPassword(password?: string): string | undefined {
  if (!password) return undefined;
  if (/[^\x00-\xff]/.test(password)) {
    throw new UsageError("The router accepts backup passwords made of Latin-1 characters.");
  }
  return Buffer.from(password, "latin1").toString("base64");
}

function authRejected(res: TransportResponse): boolean {
  return res.status === 401 || res.status === 403 || res.status === 419;
}

function headerValue(res: TransportResponse, name: string): string | undefined {
  const v = res.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

function parseJson(text: string): unknown {
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────

/**
 * The full address for a request. It must stay on the signed-in service, because
 * every request carries the API key. A path such as `//other.example/x`, or a full
 * address elsewhere, would otherwise send the key to that host.
 *
 * A path with one leading slash stays under the base URL.
 */
export function buildUrl(
  base: string,
  path: string,
  params?: Record<string, string | number | boolean | undefined>
): string {
  let root: URL;
  let url: URL;
  try {
    root = new URL(base.replace(/\/*$/, "/"));
    url = new URL(/^\/(?![/\\])/.test(path) ? path.slice(1) : path, root);
  } catch {
    throw new UsageError(
      `Cannot build a request address from "${path}" on "${base}".`,
      "Check the base URL. `vzrouter doctor` shows the one in use."
    );
  }
  if (url.origin !== root.origin) {
    throw new UsageError(
      `Refusing to send a request to ${url.host}: requests go only to ${root.host}.`,
      "Pass a path on the router, such as /CRSP/getHomePageDetails."
    );
  }
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
  }
  return url.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Replaying one of these cannot create or change anything. Every router call is a
 * POST, including reads, so a 5xx is retried only for GET (the token request).
 */
const IDEMPOTENT: ReadonlySet<RequestMethod> = new Set<RequestMethod>(["GET"]);

/**
 * 429 is always safe to retry: the request was rejected, so nothing was applied.
 * 5xx is safe only on an idempotent method. A 500 from a POST may have created the
 * record before it failed to answer, so replaying it could create a duplicate.
 */
export function isRetryable(status: number, method: RequestMethod): boolean {
  if (status === 429) return true;
  if (status >= 500 && status < 600) return IDEMPOTENT.has(method);
  return false;
}

/**
 * The longest wait before a retry. A service can ask for an hour. Sleeping that long
 * looks like a hang, so the command stops and reports the refusal instead.
 */
const MAX_RETRY_WAIT_MS = 60_000;

/**
 * Retry-After wins: the server is saying when it will be ready. Otherwise back off
 * exponentially with jitter, so many clients do not retry at the same moment.
 */
function retryDelayMs(
  response: TransportResponse,
  attempt: number,
  baseMs: number,
  capMs = 30_000
): number {
  const header = response.headers["retry-after"];
  const retryAfter = Array.isArray(header) ? header[0] : header;
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, Number.MAX_SAFE_INTEGER - Date.now());
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const backoff = Math.min(baseMs * 2 ** (attempt - 1), capMs);
  return Math.round(backoff * (0.5 + Math.random() * 0.5));
}

/**
 * The service's own reason for a refusal. It is what tells a person which field
 * was wrong, so it is shown whole, with only the key removed. Add your API's
 * error shape here if it uses other names.
 */
export function extractSafeDetail(data: unknown, apiKey?: string, secrets: (string | undefined)[] = []): string {
  if (typeof data === "string" && data.trim() && !data.trimStart().startsWith("<")) {
    return tidy(data, [apiKey, ...secrets]);
  }
  if (!data || typeof data !== "object") return "no response detail";
  const obj = data as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["errorMessage", "errorMsg", "message", "MESSAGE", "error", "msg"]) {
    if (typeof obj[key] === "string" && obj[key]) parts.push(obj[key] as string);
  }
  if (Array.isArray(obj.errors)) {
    for (const item of obj.errors.slice(0, 3)) {
      if (typeof item === "string") parts.push(item);
      else if (item && typeof item === "object") {
        const e = item as Record<string, unknown>;
        const text = [e.title, e.detail ?? e.message].filter((x) => typeof x === "string" && x).join(": ");
        if (text) parts.push(text);
      }
    }
  }
  return parts.length ? tidy(parts.join("; "), [apiKey, ...secrets]) : "no response detail";
}

function tidy(text: string, secrets: (string | undefined)[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret) out = out.replaceAll(secret, "****");
  }
  out = out.replace(/\s+/g, " ").trim();
  return out.length > 300 ? `${out.slice(0, 297)}...` : out;
}
