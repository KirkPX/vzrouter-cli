import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const distIndex = path.resolve(import.meta.dirname ?? ".", "../dist/index.js");

const dirs: string[] = [];
function tempDir(prefix = "vzrouter cfg "): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

type Run = { code: number | null; stdout: string; stderr: string };

/** Run the built CLI. stdin is closed unless `input` is given, so nothing can hang on it. */
function run(
  args: string[],
  opts: { env?: Record<string, string>; input?: string; nodeArgs?: string[] } = {}
): Promise<Run> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...(opts.nodeArgs ?? []), distIndex, ...args], {
      env: { ...process.env, ...opts.env },
      stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout!.on("data", (chunk) => (stdout += chunk));
    child.stderr!.on("data", (chunk) => (stderr += chunk));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
    if (opts.input !== undefined) child.stdin!.end(opts.input);
  });
}

describe("built binary smoke test", () => {
  it("--help exits 0 and prints usage", async () => {
    const { code, stdout } = await run(["--help"]);
    expect(code).toBe(0);
    expect(stdout).toContain("vzrouter");
    expect(stdout).toContain("--help");
    expect(stdout).toContain("--version");
    expect(stdout).toContain("login");
    expect(stdout).toContain("logout");
  });

  it("--version matches package.json", async () => {
    const { stdout } = await run(["--version"]);
    const pkg = JSON.parse(readFileSync(path.resolve(path.dirname(distIndex), "../package.json"), "utf-8"));
    expect(stdout.trim()).toBe(pkg.version);
  });

  // A piped run is machine-readable whether or not --json was passed. With no sign-in,
  // doctor checks only this computer and exits 1, because the router check failed.
  it("doctor emits parseable checks when piped, and exits 1 when not signed in", async () => {
    const { code, stdout } = await run(["doctor"]);
    expect(code).toBe(1);
    const parsed = JSON.parse(stdout);
    expect(parsed).toMatchObject({ ok: false, cli: "vzrouter", devices: [] });
    expect(parsed.findings.map((f: { id: string }) => f.id)).toEqual(["router.signin"]);
    const names = parsed.checks.map((c: { name: string }) => c.name);
    expect(names).toContain("Node.js");
    expect(names).toContain("Platform");
    expect(names).toContain("vzrouter on PATH");
  });

  it("doctor --install keeps its verdict out of stdout", async () => {
    const { stdout, stderr } = await run(["doctor", "--install"]);
    expect(() => JSON.parse(stdout)).not.toThrow();
    expect(stderr).toMatch(/Installed\.|Almost there/);
  });

  it("auth shows status when not signed in", async () => {
    const { code, stdout } = await run(["auth"]);
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toMatchObject({ authenticated: false });
  });

  it("login takes no site or key argument", async () => {
    const { stdout } = await run(["login", "--help"]);
    expect(stdout).toContain("--paste");
    expect(stdout).toContain("--force");
    expect(stdout).not.toContain("--api-key");
  });

  it("reports a failure with exit code 1 and the whole message on stderr", async () => {
    // status needs a sign-in, so it refuses before any request.
    const { code, stdout, stderr } = await run(["status"]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr)).toMatchObject({ error: true, message: "Not signed in." });
  });
});

describe("settings file", () => {
  it("config path honors the override", async () => {
    const file = path.join(tempDir(), "config.json");
    const { stdout } = await run(["config", "path"], {
      env: { VZROUTER_CLI_CONFIG_FILE: file },
    });
    expect(JSON.parse(stdout)).toEqual({ path: file });
  });

  it("config show reports a broken settings file and doctor survives it", async () => {
    const file = path.join(tempDir(), "config.json");
    writeFileSync(file, JSON.stringify({ readonly: true }));
    const env = { VZROUTER_CLI_CONFIG_FILE: file };

    const failed = await run(["config", "show"], { env });
    expect(failed.code).toBe(1);
    expect(failed.stderr).toContain("Invalid settings");

    // Doctor still runs and reports. It exits 1 because the settings check failed.
    const doctor = await run(["doctor"], { env });
    expect(doctor.code).toBe(1);
    const check = JSON.parse(doctor.stdout).checks.find((c: { name: string }) => c.name === "Config file");
    expect(check.ok).toBe(false);
    expect(check.fix.join(" ")).toContain("Invalid settings");
  });

  it("reads a settings file at a path with spaces and non-English characters", async () => {
    const dir = path.join(tempDir("vzrouter tést 日本語 "), "Configuración de prueba");
    mkdirSync(dir);
    const file = path.join(dir, "ajustes 設定.json");
    writeFileSync(file, JSON.stringify({ account: "cuenta-ñ", timeoutMs: 1234 }), "utf-8");

    const { code, stdout } = await run(["config", "show"], {
      env: { VZROUTER_CLI_CONFIG_FILE: file },
    });
    expect(code).toBe(0);
    expect(JSON.parse(stdout)).toEqual({
      path: file,
      settings: { account: "cuenta-ñ", timeoutMs: 1234 },
    });
  });
});

describe("closed pipes", () => {
  // console.log swallows a write error by itself, so an ordinary command proves
  // nothing about the listener in src/index.ts. This file loads before the CLI and
  // acts once the command is done, so it reaches the listener the way a direct
  // stream write would (commander, a large result, a progress line).
  function preload(body: string): string {
    const file = path.join(tempDir(), "after-command.mjs");
    writeFileSync(file, `let done = false;
process.on("beforeExit", () => {
  if (done) return;
  done = true;
  ${body}
});
`);
    return pathToFileURL(file).href;
  }

  /** Start the CLI with a reader that closes stdout before the CLI writes anything. */
  function runWithClosedStdout(args: string[], nodeArgs: string[] = []): Promise<Run> {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [...nodeArgs, distIndex, ...args], {
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.destroy();
      let stderr = "";
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, stdout: "", stderr }));
    });
  }

  it.each([[["doctor"]], [["--help"]], [["config", "path"]]])(
    "%j exits 0 with no stack trace when the reader closes early",
    async (args) => {
      const { code, stderr } = await runWithClosedStdout(args);
      expect(stderr).toBe("");
      expect(code).toBe(0);
    }
  );

  it("exits 0 when a direct stream write hits the closed pipe", async () => {
    const hook = preload(`process.stdout.write("more output\\n");`);
    const { code, stderr } = await runWithClosedStdout(["doctor"], ["--import", hook]);
    expect(stderr).toBe("");
    expect(code).toBe(0);
  });

  it.each(["stdout", "stderr"])("exits 0 on an EPIPE from %s", async (stream) => {
    const hook = preload(
      `process.${stream}.emit("error", Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));`
    );
    const { code } = await run(["config", "path"], { nodeArgs: ["--import", hook] });
    expect(code).toBe(0);
  });

  it("does not hide any other stream error", async () => {
    const hook = preload(
      `process.stdout.emit("error", Object.assign(new Error("disk trouble"), { code: "EIO" }));`
    );
    const { code, stderr } = await run(["config", "path"], { nodeArgs: ["--import", hook] });
    expect(code).not.toBe(0);
    expect(stderr).toContain("disk trouble");
  });
});

describe("Ctrl-C at a prompt", () => {
  // Standard input is a pipe here, so this file makes it act as a terminal. The CLI
  // then reads the Ctrl-C byte the way it reads a real key press.
  function fakeTerminal(): string {
    const file = path.join(tempDir(), "fake-terminal.mjs");
    writeFileSync(file, `process.stdin.isTTY = true;
process.stdin.setRawMode = (mode) => {
  process.stderr.write("raw mode: " + mode + "\\n");
  return process.stdin;
};
`);
    return pathToFileURL(file).href;
  }

  it("exits 130 and restores typing", async () => {
    const { code, stdout, stderr } = await run(["login", "--paste"], {
      input: "\x03",
      nodeArgs: ["--import", fakeTerminal()],
    });
    expect(code).toBe(130);
    expect(stdout).toBe("");
    expect(stderr).toContain("Cancelled.");
    expect(stderr).not.toContain("Error:");
    expect(stderr).toContain("raw mode: true");
    expect(stderr.lastIndexOf("raw mode: false")).toBeGreaterThan(stderr.lastIndexOf("raw mode: true"));
  });
});

/**
 * A router on this machine that signs in the way the real one does, over plain http.
 * The CLI allows plain http only to this machine, and reads no certificate there.
 */
async function stubRouter(password: string) {
  const calls: string[] = [];
  let receivedUpload: Buffer | undefined;
  const backupPassword = " café backup ";
  const backupHeader = Buffer.from(backupPassword, "latin1").toString("base64");
  const expected = `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`;
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const send = (status: number, body: unknown, headers: Record<string, string> = {}) => {
        res.writeHead(status, { "Content-Type": "application/json", ...headers });
        res.end(JSON.stringify(body));
      };
      calls.push(req.url ?? "");
      if (req.url === "/CRSP/open/getModelName") return send(200, { modelName: "STUB" });
      if (req.url === "/CRSP/getLogs") {
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url === "/CRSP/exportManualSave") {
        if (req.headers.xauthdocument !== backupHeader) {
          return send(400, { message: req.headers.xauthdocument ?? "Backup password missing" });
        }
        res.writeHead(200, { "Content-Type": "application/octet-stream" });
        res.end(Buffer.from([0x00, 0xff, 0x80, 0x0a]));
        return;
      }
      if (req.url === "/CRSP/importManualSave") {
        if (req.headers.xauthdocument !== backupHeader) return send(400, { message: "Backup password rejected" });
        receivedUpload = Buffer.concat(chunks);
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.url === "/CRSP/debugInformation") {
        res.writeHead(200, { "Content-Type": "application/octet-stream", "Content-Disposition": "attachment; filename=untrusted" });
        res.end(Buffer.from([0x00, 0xff, 0x80, 0x0a]));
        return;
      }
      if (req.url === "/CRSP/open/login") {
        if (req.headers.authorization !== expected) return send(401, {});
        return send(200, {}, { "Set-Cookie": "SESSION=stub; Path=/" });
      }
      if (req.url === "/CreateXSRFToken") return send(200, {}, { "x-xsrf-token": "stub-token" });
      if (req.url === "/CRSP/getRouterDetails") return send(200, { deviceModel: "STUB" });
      return send(200, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    calls,
    get receivedUpload() { return receivedUpload; },
    backupPassword,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("bare command", () => {
  it("signs in when never signed in, then shows help", async () => {
    const router = await stubRouter("test-key-12345");
    const file = path.join(tempDir(), "sub", "credentials.json");
    const env = {
      VZROUTER_CLI_CREDENTIAL_STORE: "file",
      VZROUTER_CLI_CREDENTIALS_FILE: file,
      VZROUTER_BASE_URL: router.url,
    };

    const first = await run([], { env, input: "test-key-12345\n" });
    expect(first.code).toBe(0);
    expect(JSON.parse(first.stdout)).toMatchObject({ loggedIn: true, credentialStore: "file" });
    expect(first.stdout).not.toContain("test-key-12345");

    const second = await run([], { env });
    expect(second.code).toBe(0);
    expect(second.stdout).toContain("Usage: vzrouter");
    await router.close();
  });

  it("fails cleanly when sign-in gets no key", async () => {
    const { code, stdout, stderr } = await run([]);
    expect(code).toBe(1);
    expect(stdout).toBe("");
    expect(JSON.parse(stderr)).toMatchObject({ error: true, message: "Nothing entered." });
  });

  it("shows help when a key comes from the environment", async () => {
    const { code, stdout } = await run([], { env: { VZROUTER_PASSWORD: "env-key" } });
    expect(code).toBe(0);
    expect(stdout).toContain("Usage: vzrouter");
  });
});

describe("read-only endpoints through the built CLI", () => {
  it("runs an open read, log search and binary download against a fake router", async () => {
    const password = "fixture-password";
    const router = await stubRouter(password);
    const out = path.join(tempDir(), "debug file.bin");
    const env = { VZROUTER_BASE_URL: router.url };
    const signed = { env: { ...env, VZROUTER_PASSWORD: password } };
    try {
      const open = await run(["--json", "--read-only", "call", "open/getModelName"], { env });
      expect(open.code, open.stderr).toBe(0);
      expect(JSON.parse(open.stdout)).toEqual({ modelName: "STUB" });
      expect(router.calls).toEqual(["/CRSP/open/getModelName"]);

      const logs = await run([
        "--json", "--read-only", "logs", "wifi",
        "--start", "2026-01-02T03:04:05", "--end", "2026-01-02T09:04:05", "--limit", "42", "--offset", "9",
      ], signed);
      expect(logs.code, logs.stderr).toBe(0);
      expect(JSON.parse(logs.stdout)).toEqual({ logs: "" });

      const download = await run(["--json", "--read-only", "call", "debugInformation", "--out", out], signed);
      expect(download.code, download.stderr).toBe(0);
      expect(JSON.parse(download.stdout)).toEqual({ file: out, bytes: 4 });
      expect(readFileSync(out)).toEqual(Buffer.from([0x00, 0xff, 0x80, 0x0a]));
    } finally {
      await router.close();
    }
  });
});

describe("protected backups through the built CLI", () => {
  it("reads the password from stdin, keeps it out of output and transfers exact bytes", async () => {
    const adminPassword = "fixture-admin";
    const router = await stubRouter(adminPassword);
    const file = path.join(tempDir(), "protected-backup.cfg");
    const input = `${router.backupPassword}\n`;
    const env = { VZROUTER_BASE_URL: router.url, VZROUTER_PASSWORD: adminPassword };
    const expected = Buffer.from([0x00, 0xff, 0x80, 0x0a]);
    try {
      const exportArgs = ["--json", "--read-only", "call", "exportManualSave", "--out", file, "--backup-password"];
      const exported = await run(exportArgs, { env, input });
      expect(exported.code, exported.stderr).toBe(0);
      expect(JSON.parse(exported.stdout)).toEqual({ file, bytes: 4 });
      expect(readFileSync(file)).toEqual(expected);
      if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(exported.stdout + exported.stderr).not.toContain(router.backupPassword.trim());

      const rejectedInput = "fake-rejected-backup";
      const rejected = await run(exportArgs, { env, input: rejectedInput });
      expect(rejected.code).toBe(1);
      expect(rejected.stdout + rejected.stderr).not.toContain(rejectedInput);
      expect(rejected.stdout + rejected.stderr).not.toContain(Buffer.from(rejectedInput).toString("base64"));

      const importArgs = ["--json", "call", "importManualSave", "--upload", file, "--backup-password"];
      const requestCount = router.calls.length;
      const preview = await run([...importArgs, "--dry-run", "--yes"], { env });
      expect(preview.code, preview.stderr).toBe(0);
      expect(JSON.parse(preview.stdout)).toMatchObject({ dryRun: true, changed: false });
      expect(router.calls).toHaveLength(requestCount);

      const imported = await run([...importArgs, "--yes"], { env, input });
      expect(imported.code, imported.stderr).toBe(0);
      expect(JSON.parse(imported.stdout)).toMatchObject({ changed: true });
      expect(router.receivedUpload).toEqual(expected);
    } finally {
      await router.close();
    }
  });
});

describe("saved router session", () => {
  it("shares one sign-in across five processes and recovers from expiry", async () => {
    const credentials = path.join(tempDir(), "credentials.json");
    let signIns = 0;
    let refreshes = 0;
    let signOuts = 0;
    let expired = false;
    let rateLimited = false;
    let rateLimitedAt = 0;
    let lockMode: number | undefined;
    const server = createServer((req, res) => {
      const end = (status: number, body = "{}") => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(body);
      };
      const validCookie = req.headers.cookie === `SESSION=stub-${signIns}`;
      switch (req.url) {
        case "/CRSP/open/getLoginToken":
          return end(200);
        case "/CRSP/open/login":
          signIns++;
          if (rateLimited) {
            rateLimitedAt = Date.now();
            res.setHeader("Retry-After", "30");
            return end(429);
          }
          expired = false;
          const lock = `${credentials}.lock`;
          lockMode = statSync(path.join(lock, readdirSync(lock)[0]!)).mode & 0o777;
          res.setHeader("Set-Cookie", `SESSION=stub-${signIns}; Path=/`);
          // Leave time for a second cold process to reach the lock.
          setTimeout(() => end(200), 150);
          return;
        case "/CreateXSRFToken":
          refreshes++;
          if (!validCookie || expired) return end(419);
          res.setHeader("x-xsrf-token", `token-${refreshes}`);
          return end(200);
      }
      if (!validCookie || expired || req.headers["x-xsrf-token"] !== `token-${refreshes}`) return end(401);
      if (req.url === "/CRSP/logout") {
        signOuts++;
        expired = true;
      }
      return end(200, '{"deviceModel":"STUB"}');
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    const env = {
      VZROUTER_CLI_CREDENTIAL_STORE: "file",
      VZROUTER_CLI_CREDENTIALS_FILE: credentials,
      VZROUTER_BASE_URL: `http://127.0.0.1:${port}`,
      VZROUTER_PASSWORD: "fixture-password",
    };
    const status = async (password = env.VZROUTER_PASSWORD) => {
      const result = await run(["--json", "status"], { env: { ...env, VZROUTER_PASSWORD: password } });
      expect(result.code, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toMatchObject({ model: "STUB" });
    };

    try {
      await Promise.all([status(), status()]);
      for (let i = 0; i < 3; i++) await status("");
      expect({ signIns, refreshes, signOuts }).toEqual({ signIns: 1, refreshes: 1, signOuts: 0 });
      expect(existsSync(`${credentials}.lock`)).toBe(false);
      if (process.platform !== "win32") {
        expect(lockMode).toBe(0o600);
        expect(statSync(credentials).mode & 0o777).toBe(0o600);
      }
      const stored = JSON.parse(readFileSync(credentials, "utf-8"));
      expect(stored).not.toHaveProperty("apiKey:default");
      expect(JSON.parse(stored["session:default"])).toMatchObject({
        savedAt: expect.any(Number),
        cookies: [["SESSION", "stub-1"]],
        xsrf: "token-1",
      });

      expired = true;
      await Promise.all([status(), status()]);
      await status();
      expect({ signIns, refreshes, signOuts }).toEqual({ signIns: 2, refreshes: 3, signOuts: 0 });

      const result = await run(["--json", "logout"], { env });
      expect(result.code, result.stderr).toBe(0);
      expect({ signIns, signOuts }).toEqual({ signIns: 2, signOuts: 1 });
      expect(existsSync(credentials)).toBe(false);

      rateLimited = true;
      const refusals = await Promise.all([run(["--json", "status"], { env }), run(["--json", "status"], { env })]);
      expect(refusals.map(({ code }) => code)).toEqual([1, 1]);
      expect(refusals.map(({ stderr }) => stderr).join(" ")).toMatch(/Try again in \d+ seconds/);
      const cooldown = JSON.parse(readFileSync(credentials, "utf-8"))["signInBackoff:default"];
      expect(Number(cooldown.match(/ (\d+)\/429$/)?.[1])).toBeGreaterThanOrEqual(rateLimitedAt + 30_000);
      expect(signIns).toBe(3);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
