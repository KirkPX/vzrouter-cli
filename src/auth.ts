import { configDir } from "./paths.js";
import { ConfigError, fileErrorReason } from "./errors.js";
import { z } from "zod";
import { setTimeout as sleep } from "node:timers/promises";
import { createRequire } from "node:module";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  unlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

const SERVICE = "vzrouter-cli";
const require = createRequire(import.meta.url);

export type StoreKind = "keyring" | "file" | "memory";

const sessionSchema = z.object({
  baseUrl: z.string(),
  certFingerprint: z.string().optional(),
  savedAt: z.number().int().positive(),
  cookies: z.array(z.tuple([
    z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/),
    z.string().regex(/^[\x20-\x7e]+$/),
  ])).min(1),
  xsrf: z.string().regex(/^[\x21-\x7e]+$/),
});

export type SavedSession = z.infer<typeof sessionSchema>;

function parseSession(value: string | null): SavedSession | null {
  if (!value) return null;
  try {
    const result = sessionSchema.safeParse(JSON.parse(value));
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}

export interface KeyStore {
  getSecret(entry: string): string | null;
  setSecret(entry: string, value: string): StoreKind | void;
  deleteSecret(entry: string): void;
}

export abstract class CredentialStore implements KeyStore {
  abstract readonly kind: StoreKind;
  abstract readonly persistent: boolean;
  abstract getSecret(entry: string): string | null;
  abstract setSecret(entry: string, value: string): StoreKind | void;
  abstract deleteSecret(entry: string): void;

  getApiKey(account: string): string | null {
    return this.getSecret(`apiKey:${account}`);
  }

  setApiKey(account: string, apiKey: string): StoreKind | void {
    return this.setSecret(`apiKey:${account}`, apiKey);
  }

  deleteApiKey(account: string): void {
    this.deleteSecret(`apiKey:${account}`);
  }

  getSession(account: string): SavedSession | null {
    return parseSession(this.getSecret(`session:${account}`));
  }

  setSession(account: string, session: SavedSession): void {
    const result = sessionSchema.safeParse(session);
    if (!result.success) throw new ConfigError("The router gave session credentials in an unexpected format.");
    this.setSecret(`session:${account}`, JSON.stringify(result.data));
  }

  deleteSession(account: string): void {
    this.deleteSecret(`session:${account}`);
  }
}

class KeyringCredentialStore implements KeyStore {
  private Entry: typeof import("@napi-rs/keyring").Entry;

  constructor() {
    this.Entry = require("@napi-rs/keyring").Entry;
  }

  private entry(account: string) {
    return new this.Entry(SERVICE, account);
  }

  getSecret(account: string): string | null {
    return this.entry(account).getPassword();
  }

  setSecret(account: string, apiKey: string): void {
    this.entry(account).setPassword(apiKey);
  }

  deleteSecret(account: string): void {
    this.entry(account).deletePassword();
  }
}

export function credentialsFilePath(): string {
  return (
    process.env.VZROUTER_CLI_CREDENTIALS_FILE ||
    join(configDir(), "credentials.json")
  );
}

/**
 * A private file for the key, readable only by its owner.
 *
 * The keychain is closed to SSH sessions on macOS: reads come back empty and
 * writes fail with "User interaction is not allowed". Linux servers often have
 * no keychain service at all. Without this file, those sessions could not sign in.
 *
 * On Windows the mode bits below have no effect. There the file relies on the
 * permissions of the user's profile folder, and Credential Manager is normally
 * available, so the file is rarely used.
 */
export class FileCredentialStore extends CredentialStore {
  readonly kind = "file" as const;
  readonly persistent = true;

  get path(): string {
    return credentialsFilePath();
  }

  exists(): boolean {
    return existsSync(this.path);
  }

  /**
   * A read for a lookup treats a damaged file as empty. A read before a write
   * is strict: writing over a damaged file would drop the keys for other accounts.
   */
  private read(strict = false): Record<string, string> {
    if (!this.exists()) return {};
    try {
      const data = JSON.parse(readFileSync(this.path, "utf-8"));
      if (data && typeof data === "object" && !Array.isArray(data)) return data;
    } catch (error) {
      if (strict && !(error instanceof SyntaxError)) {
        throw new ConfigError(`Cannot read the credentials file: ${fileErrorReason(error)}.`, `Credentials file: ${this.path}`);
      }
    }
    if (!strict) return {};
    throw new ConfigError(
      "The credentials file is damaged, so the CLI will not write over the keys in it.",
      `Move or delete ${this.path}, then run \`vzrouter login\`.`
    );
  }

  private write(data: Record<string, string>): void {
    const dir = dirname(this.path);
    const tmp = `${this.path}.${process.pid}.tmp`;
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      // Saving settings can create this CLI's folder first, with the default mode.
      // Tighten that folder only. A folder someone named through the environment
      // variable is theirs, and may hold other files.
      if (dir === configDir()) chmodSync(dir, 0o700);
      writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
      chmodSync(tmp, 0o600);
      renameSync(tmp, this.path);
    } catch (error) {
      rmSync(tmp, { force: true });
      throw new ConfigError(
        `Cannot save the credentials file: ${fileErrorReason(error)}.`,
        `Credentials file: ${this.path}. Check you can write to that folder, or set VZROUTER_PASSWORD instead.`
      );
    }
  }

  getSecret(account: string): string | null {
    const val = this.read()[account];
    return typeof val === "string" && val.length > 0 ? val : null;
  }

  setSecret(account: string, apiKey: string): "file" {
    this.write({ ...this.read(true), [account]: apiKey });
    return "file";
  }

  deleteSecret(account: string): void {
    const data = this.read(true);
    delete data[account];
    if (Object.keys(data).length === 0) rmSync(this.path, { force: true });
    else this.write(data);
  }
}

/**
 * The keychain first, the private file when the keychain cannot be used.
 *
 * A write goes to the keychain and is read back, because a blocked keychain
 * can accept a write silently and then return nothing. When that fails, the
 * key goes to the file. When a file already exists, it is updated too, so a
 * new key saved from the desktop does not leave SSH sessions on the old one.
 */
export class KeyringWithFileFallback extends CredentialStore {
  readonly kind = "keyring" as const;
  readonly persistent = true;

  constructor(
    private readonly keyring: KeyStore,
    private readonly file: FileCredentialStore
  ) {
    super();
  }

  getSecret(account: string): string | null {
    let fromKeyring: string | null = null;
    try {
      fromKeyring = this.keyring.getSecret(account);
    } catch {
      fromKeyring = null;
    }
    if (!account.startsWith("session:")) return fromKeyring ?? this.file.getSecret(account);
    const fromFile = this.file.getSecret(account);
    if ((parseSession(fromFile)?.savedAt ?? 0) > (parseSession(fromKeyring)?.savedAt ?? 0)) {
      // A session renewed while the keychain was closed is newer than its keychain copy.
      return fromFile;
    }
    return fromKeyring ?? fromFile;
  }

  setSecret(account: string, apiKey: string): "keyring" | "file" {
    let inKeyring = false;
    try {
      this.keyring.setSecret(account, apiKey);
      inKeyring = this.keyring.getSecret(account) === apiKey;
    } catch {
      inKeyring = false;
    }
    if (!inKeyring || this.file.exists()) this.file.setSecret(account, apiKey);
    return inKeyring ? "keyring" : "file";
  }

  deleteSecret(account: string): void {
    try {
      this.keyring.deleteSecret(account);
    } catch {
      // A blocked keychain cannot be cleared from here. The file still can be.
    }
    if (this.file.getSecret(account) !== null) this.file.deleteSecret(account);
  }
}

class MemoryCredentialStore extends CredentialStore {
  readonly kind = "memory" as const;
  readonly persistent = false;
  private store = new Map<string, string>();

  getSecret(account: string): string | null {
    return this.store.get(account) ?? null;
  }

  setSecret(account: string, apiKey: string): void {
    this.store.set(account, apiKey);
  }

  deleteSecret(account: string): void {
    this.store.delete(account);
  }
}

let cachedStore: CredentialStore | null = null;

export function getCredentialStore(): CredentialStore {
  if (cachedStore) return cachedStore;

  if (process.env.VZROUTER_CLI_CREDENTIAL_STORE === "memory") {
    cachedStore = new MemoryCredentialStore();
    return cachedStore;
  }

  if (process.env.VZROUTER_CLI_CREDENTIAL_STORE === "file") {
    cachedStore = new FileCredentialStore();
    return cachedStore;
  }

  try {
    require.resolve("@napi-rs/keyring");
    const keyring = new KeyringCredentialStore();
    keyring.getSecret("__cli_probe__"); // a real keychain read, to confirm it works
    cachedStore = new KeyringWithFileFallback(keyring, new FileCredentialStore());
  } catch {
    cachedStore = new FileCredentialStore();
  }

  return cachedStore;
}

export function getCredentialStoreInfo(): { kind: StoreKind; persistent: boolean } {
  const store = getCredentialStore();
  return { kind: store.kind, persistent: store.persistent };
}

/** A plain name for where a key went, for messages to the user. */
export function storeLabel(kind: StoreKind): string {
  if (kind === "file") return `private credentials file (${credentialsFilePath()})`;
  if (kind !== "keyring") return "session (not saved)";
  if (process.platform === "darwin") return "macOS Keychain";
  if (process.platform === "win32") return "Windows Credential Manager";
  return "OS keyring";
}

/** Test seam: drop the cached store so a test can resolve it again. */
export function resetCredentialStore(): void {
  cachedStore = null;
}

/** Only use a session for the router and certificate that issued it. */
export function getSavedSession(target: {
  account?: string;
  baseUrl: string;
  certFingerprint?: string;
}): SavedSession | null {
  if (target.account === undefined) return null;
  const session = getCredentialStore().getSession(target.account);
  const baseUrl = target.baseUrl.replace(/\/+$/, "");
  return session?.baseUrl === baseUrl && session.certFingerprint === target.certFingerprint ? session : null;
}

const LOCK_MAX_AGE_MS = 60_000;
const lockOwnerSchema = z.object({ pid: z.number().int().positive(), startedAt: z.number().finite() });

function errorCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

function readLockOwner(file: string): z.infer<typeof lockOwnerSchema> | null {
  const raw = readFileSync(file, "utf-8").trim();
  const data = /^\d+$/.test(raw) ? { pid: Number(raw), startedAt: statSync(file).mtimeMs } : JSON.parse(raw);
  const result = lockOwnerSchema.safeParse(data);
  return result.success ? result.data : null;
}

function processIsGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return errorCode(error) === "ESRCH";
  }
}

function removeEmptyDirectory(path: string): void {
  try {
    rmdirSync(path);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "ENOTEMPTY", "EEXIST"].includes(errorCode(error) ?? "")) throw error;
  }
}

function removeOwner(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EISDIR", "EPERM"].includes(errorCode(error) ?? "")) throw error;
  }
}

function removeStaleLock(path: string): void {
  try {
    const directory = statSync(path).isDirectory();
    const files = directory ? readdirSync(path) : [];
    if (directory && files.length === 0) {
      removeEmptyDirectory(path);
      return;
    }

    const file = directory ? join(path, files[0]!) : path;
    let owner: z.infer<typeof lockOwnerSchema> | null;
    try {
      owner = readLockOwner(file);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      owner = null;
    }
    const age = Date.now() - (owner?.startedAt ?? statSync(file).mtimeMs);
    if (age < LOCK_MAX_AGE_MS && (!owner || !processIsGone(owner.pid))) return;
    removeOwner(file);
    if (directory) removeEmptyDirectory(path);
  } catch (error) {
    if (!["ENOENT", "ENOTDIR", "EISDIR"].includes(errorCode(error) ?? "")) throw error;
  }
}

/** Publish a complete lock in one rename. Each holder has a unique mode-600 file. */
export async function withCredentialLock<T>(fn: (assertHeld: () => void) => Promise<T> | T): Promise<T> {
  const path = `${credentialsFilePath()}.lock`;
  const deadline = Date.now() + 120_000;
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const staging = mkdtempSync(`${path}-`);
  const ownerName = basename(staging);
  const ownerFile = join(path, ownerName);
  const release = () => {
    removeOwner(ownerFile);
    removeEmptyDirectory(path);
  };

  try {
    for (;;) {
      removeStaleLock(path);
      if (!existsSync(path)) {
        const stagedOwner = join(staging, ownerName);
        writeFileSync(stagedOwner, JSON.stringify({ pid: process.pid, startedAt: Date.now() }), { mode: 0o600 });
        if (process.platform !== "win32") chmodSync(stagedOwner, 0o600);
        try {
          renameSync(staging, path);
          break;
        } catch (error) {
          if (!["EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR", "EPERM"].includes(errorCode(error) ?? "")) throw error;
        }
      }
      if (Date.now() >= deadline) {
        throw new ConfigError("Another command holds the router credentials lock.", "Try again once it finishes.");
      }
      await sleep(75);
    }

    process.once("exit", release);
    try {
      return await fn(() => {
        if (!existsSync(ownerFile)) {
          throw new ConfigError("Another command took over the router credentials lock.", "Run the command again.");
        }
      });
    } finally {
      process.removeListener("exit", release);
      release();
    }
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

export function requireApiKey(apiKey: string | null | undefined): asserts apiKey is string {
  if (!apiKey || apiKey.length === 0) {
    throw new ConfigError("Not signed in.", "Run `vzrouter login` to save the router admin password, or set VZROUTER_PASSWORD.");
  }
}
