// `vzrouter call <endpoint> [--data <json>]` reaches any of the router's API calls, for
// work no other command covers yet (port forwarding, DNS, a restart).
// `vzrouter param get|set` reads and writes the router's raw settings by name.
//
// Only reads identified in the admin page bypass the write checks.

import { BINARY_READS, BODY_READS, EMPTY_READS, ENDPOINTS, FILE_CHANGES, PUBLIC_READS, SCOPED_CHANGES, SESSION_ENDPOINTS } from "../../endpoints.js";
import { link, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { endpointPath } from "../../client.js";
import { ConfigError, fileErrorReason, UsageError } from "../../errors.js";
import { createClient } from "../client-helpers.js";
import { abortOutcome, assertWritable, confirmDestructive, dryRunSummary, printDryRun } from "../guardrails.js";
import { promptSecret } from "../../login/prompt.js";
import { reporter } from "../output.js";
import { readJsonBody } from "../read-file.js";

export { ENDPOINTS } from "../../endpoints.js";

const READ_ENDPOINTS = new Set([...PUBLIC_READS, ...BODY_READS, ...EMPTY_READS, ...BINARY_READS]);

/** Unknown routes must go through the write checks. */
export function isReadEndpoint(endpoint: string): boolean {
  return READ_ENDPOINTS.has(endpointPath(endpoint).slice("/CRSP/".length));
}

function endpointLabel(name: string): string {
  if (SESSION_ENDPOINTS.includes(name)) return "  (use login or logout)";
  if (BINARY_READS.includes(name)) return "  (binary output)";
  if (READ_ENDPOINTS.has(name)) return "";
  return "  (changes the router)";
}

type CallOpts = {
  json?: boolean;
  account?: string;
  data?: string;
  dataFile?: string;
  out?: string;
  upload?: string;
  backupPassword?: boolean;
  list?: boolean;
  yes?: boolean;
  dryRun?: boolean;
  readOnly?: boolean;
};

export async function callCommand(endpoint: string | undefined, opts: CallOpts = {}): Promise<void> {
  const r = reporter(opts);
  if (opts.list || !endpoint) {
    const rows = ENDPOINTS.map((name) => ({ name, changes: !READ_ENDPOINTS.has(name) }));
    r.result(rows, ENDPOINTS.map((name) => name + endpointLabel(name)).join("\n"));
    return;
  }
  const path = endpointPath(endpoint);
  const name = path.slice("/CRSP/".length);
  if (SESSION_ENDPOINTS.includes(name)) {
    const command = name === "logout" ? "logout" : "login";
    throw new UsageError("Use the sign-in or sign-out command for this endpoint.", `Run \`vzrouter ${command}\`.`);
  }
  const isBinary = BINARY_READS.includes(name);
  if (isBinary && !opts.out) {
    throw new UsageError("This endpoint returns a binary file.", "Use --out with a new file path.");
  }
  if (!isBinary && opts.out !== undefined) throw new UsageError("--out is only for endpoints that return a file.");
  const needsFile = FILE_CHANGES.includes(name);
  if (needsFile && !opts.upload) throw new UsageError("This endpoint takes a file. Use --upload <path>.");
  if (!needsFile && opts.upload !== undefined) throw new UsageError("--upload is only for endpoints that take a file.");
  if (needsFile && (opts.data !== undefined || opts.dataFile !== undefined)) {
    throw new UsageError("Use --upload for this endpoint.");
  }
  if (name === "exportManualSave" && (opts.data !== undefined || opts.dataFile !== undefined)) {
    throw new UsageError("A backup export uses an empty request body.");
  }
  if (opts.backupPassword && !["importManualSave", "exportManualSave"].includes(name)) {
    throw new UsageError("--backup-password is only for exporting or importing a backup.");
  }
  if (SCOPED_CHANGES.includes(name)) {
    throw new UsageError("This endpoint needs an identifier in the path.", `Use ${name}/<id>.`);
  }

  if (isBinary && opts.out) {
    const body = await readJsonBody({ data: opts.data, dataFile: opts.dataFile });
    const password = await readBackupPassword(opts);
    const bytes = await createClient(opts).download(name, body, password);
    await saveDownload(opts.out, bytes);
    r.result({ file: opts.out, bytes: bytes.length }, `Saved ${bytes.length} bytes to ${opts.out}.`);
    return;
  }

  if (isReadEndpoint(path)) {
    const body = await readJsonBody({ data: opts.data, dataFile: opts.dataFile });
    const client = createClient(opts);
    const result = PUBLIC_READS.includes(name)
      ? await client.readOpen(name, body)
      : await client.withSession((c) => c.call(path, body));
    r.result(result);
    return;
  }

  if (!opts.dryRun) assertWritable(opts);
  const body = await readJsonBody({ data: opts.data, dataFile: opts.dataFile });
  const summary = `Call ${path}${opts.upload ? " with a file" : body === undefined ? "" : " with a JSON request"}`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r);
    return;
  }
  const confirm = await confirmDestructive(`${summary}. This changes the router. Continue?`, opts);
  if (!confirm.confirmed) {
    r.result(abortOutcome(confirm.reason, `Not called: ${path}`), `Not called: ${path}`);
    if (confirm.reason === "needs-yes") process.exitCode = 1;
    return;
  }
  const upload = opts.upload ? await readUpload(name, opts.upload) : undefined;
  const backupPassword = await readBackupPassword(opts);
  const result = await createClient(opts).change(path, body, { ...upload, backupPassword });
  printDryRun(dryRunSummary(true, `Called ${path}.`), false, r, { response: result });
}

async function readBackupPassword(opts: CallOpts): Promise<string | undefined> {
  if (!opts.backupPassword) return undefined;
  const value = await promptSecret("Backup password: ", { preserveWhitespace: true });
  if (!value) throw new UsageError("No backup password was entered.");
  return value;
}

async function readUpload(
  endpoint: string,
  file: string
): Promise<{ upload: Buffer; headers?: Record<string, string>; timeoutMs: number }> {
  const format = uploadFormat(endpoint, file);
  let upload: Buffer;
  try {
    if (!(await stat(file)).isFile()) throw new UsageError("--upload must name a regular file.");
    upload = await readFile(file);
  } catch (error) {
    if (error instanceof UsageError) throw error;
    throw new UsageError(`--upload cannot read ${file}. ${fileErrorReason(error)}.`);
  }
  if (!upload.length) throw new UsageError("--upload cannot send an empty file.");
  return { upload, ...format };
}

function uploadFormat(endpoint: string, file: string): { headers?: Record<string, string>; timeoutMs: number } {
  if (endpoint === "importManualSave") return { timeoutMs: 90_000 };
  const isContainer = endpoint === "uploadContainerFile";
  const extension = isContainer && file.endsWith(".tar.gz") ? ".tar.gz" : extname(file).slice(1);
  const formats: Record<string, string> = isContainer
    ? { ".tar.gz": "application/x-tar", tar: "application/x-tar", gz: "application/gzip" }
    : {
      gz: "application/gzip", bin: "application/octet-stream", zip: "application/zip",
      tar: "application/x-tar", swu: "application/x-tar",
    };
  if (!Object.hasOwn(formats, extension)) throw new UsageError("The file extension is unsupported for this endpoint.");
  return { headers: { "Content-Type": formats[extension]!, extention: extension }, timeoutMs: 300_000 };
}

async function saveDownload(path: string, bytes: Buffer): Promise<void> {
  let staging: string | undefined;
  try {
    staging = await mkdtemp(join(dirname(path), ".vzrouter-download-"));
    const file = join(staging, "download");
    await writeFile(file, bytes, { mode: 0o600 });
    await link(file, path);
  } catch (error) {
    const reason = (error as NodeJS.ErrnoException).code === "EEXIST"
      ? "That file already exists."
      : `${fileErrorReason(error)}.`;
    throw new ConfigError(`Cannot save the download to ${path}. ${reason}`, "Use a new path in a writable folder.");
  } finally {
    if (staging) await rm(staging, { recursive: true, force: true });
  }
}

type ParamOpts = { json?: boolean; account?: string; yes?: boolean; dryRun?: boolean; readOnly?: boolean };

export async function paramGetCommand(names: string[], opts: ParamOpts = {}): Promise<void> {
  const r = reporter(opts);
  const result = await createClient(opts).withSession((c) => c.getParameters(names));
  r.result(result);
}

export function parsePairs(pairs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of pairs) {
    const eq = p.indexOf("=");
    if (eq < 1) throw new UsageError(`"${p}" is not name=value.`, "Example: Device.WiFi.SSID.1.Enable=true");
    out[p.slice(0, eq)] = p.slice(eq + 1);
  }
  return out;
}

export async function paramSetCommand(pairs: string[], opts: ParamOpts = {}): Promise<void> {
  const r = reporter(opts);
  const values = parsePairs(pairs);
  const summary = `Set ${Object.entries(values).map(([k, v]) => `${k}=${v}`).join(", ")}`;
  if (opts.dryRun) {
    printDryRun(dryRunSummary(true, summary), true, r, { values });
    return;
  }
  assertWritable(opts);
  const confirm = await confirmDestructive(`${summary}. Continue?`, opts);
  if (!confirm.confirmed) {
    r.result(abortOutcome(confirm.reason, `Not set: ${summary}`), `Not set. ${summary}`);
    if (confirm.reason === "needs-yes") process.exitCode = 1;
    return;
  }
  const result = await createClient(opts).withSession((c) => c.setParameters(values));
  printDryRun(dryRunSummary(true, `${summary}.`), false, r, { values, response: result });
}
