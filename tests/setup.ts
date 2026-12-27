// Runs before every test file. It stops the run when a test could reach the real
// home folder or the real keychain, and it refuses network calls to any other
// machine. Do not remove a check to make a test pass: fix vitest.config.ts or the test.

import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";

function isInside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

if (!isInside(tmpdir(), homedir())) {
  throw new Error(
    `Tests must use a throwaway home folder, but the home folder is ${homedir()}. ` +
      "Run them through `npm test`, and keep HOME and USERPROFILE in vitest.config.ts."
  );
}
if (process.env.VZROUTER_CLI_CREDENTIAL_STORE !== "memory") {
  throw new Error("Tests must use the memory credential store. See vitest.config.ts.");
}
if (!process.env.VZROUTER_CLI_NO_BROWSER) {
  throw new Error("Tests must not open a browser. See vitest.config.ts.");
}

// Assigned directly, not with vi.stubGlobal: vi.unstubAllGlobals() in a test would
// restore the real fetch.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const address = input instanceof Request ? input.url : String(input);
  const { hostname } = new URL(address);
  if (hostname !== "127.0.0.1" && hostname !== "localhost") {
    throw new Error(`A test tried to call a real service: ${hostname}. Mock fetch instead.`);
  }
  return realFetch(input, init);
};

// The router speaks node:https, not fetch (see src/transport.ts), so the same guard
// covers the lower-level calls: a TLS connection and an http or https request.
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost"]);

function hostOf(target: unknown, second?: unknown): string {
  if (typeof target === "string" || target instanceof URL) return new URL(String(target)).hostname;
  // tls.connect(port, host, ...)
  if (typeof target === "number") return typeof second === "string" ? second : "localhost";
  const options = (target ?? {}) as { hostname?: unknown; host?: unknown };
  // Node connects to localhost when no host is given.
  return String(options.hostname ?? options.host ?? "localhost");
}

function guard<F>(real: F, what: string): F {
  const call = real as unknown as (...args: unknown[]) => unknown;
  return ((...args: unknown[]) => {
    const host = hostOf(args[0], args[1]);
    if (!LOCAL_HOSTS.has(host)) {
      throw new Error(`A test tried to open ${what} to a real machine: ${host}. Pass a fake transport instead.`);
    }
    return call(...args);
  }) as unknown as F;
}

tls.connect = guard(tls.connect, "a TLS connection");
https.request = guard(https.request, "an https request");
https.get = guard(https.get, "an https request");
http.request = guard(http.request, "an http request");
http.get = guard(http.get, "an http request");
syncBuiltinESMExports();
