import { execFile } from "node:child_process";
import http from "node:http";
import https from "node:https";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { credentialsFilePath, getCredentialStore } from "../src/auth.js";
import { configDir, settingsFilePath } from "../src/paths.js";

const exec = promisify(execFile);
const distIndex = path.resolve(import.meta.dirname ?? ".", "../dist/index.js");

function expectThrowaway(file: string): void {
  const relative = path.relative(tmpdir(), file);
  expect(relative.startsWith("..") || path.isAbsolute(relative)).toBe(false);
}

// Tests sign in, sign out and save settings. Run against the real home folder, they
// wipe a real sign-in.
describe("tests cannot touch real things", () => {
  it("the home folder and every file path are throwaway", () => {
    expect(homedir()).not.toBe("");
    for (const file of [homedir(), configDir(), settingsFilePath(), credentialsFilePath()]) {
      expectThrowaway(file);
    }
  });

  it("a new process gets the same throwaway home folder", async () => {
    const { stdout } = await exec(process.execPath, ["-p", 'require("node:os").homedir()']);
    expect(stdout.trim()).toBe(homedir());
  });

  it("the built CLI's default settings path is throwaway too", async () => {
    const { stdout } = await exec(process.execPath, [distIndex, "--json", "config", "path"], {
      // With no override, the path comes from the home folder settings.
      env: { ...process.env, VZROUTER_CLI_CONFIG_FILE: "" },
    });
    expectThrowaway(JSON.parse(stdout).path);
  });

  it("keys go to the memory store, not the keychain", () => {
    expect(getCredentialStore().kind).toBe("memory");
  });

  it("a browser cannot open", () => {
    expect(process.env.VZROUTER_CLI_NO_BROWSER).toBe("1");
  });

  it("a call to a real service is refused", async () => {
    await expect(fetch("https://example.com/")).rejects.toThrow("real service");
  });

  it("a TLS connection or an http request to a real machine is refused", () => {
    expect(() => tls.connect({ host: "192.168.1.1", port: 443 })).toThrow("real machine");
    expect(() => tls.connect(443, "192.168.1.1")).toThrow("real machine");
    expect(() => https.request("https://192.168.1.1/CRSP/open/login")).toThrow("real machine");
    expect(() => https.request({ hostname: "example.com", path: "/" })).toThrow("real machine");
    expect(() => http.request(new URL("http://example.com/"))).toThrow("real machine");
  });

  it("the built CLI sends its requests to a closed local port", async () => {
    const failed = await exec(process.execPath, [distIndex, "--json", "status"], {
      env: { ...process.env, VZROUTER_PASSWORD: "test-key" },
    }).catch((e: { code: number; stderr: string }) => e);
    expect((failed as { code: number }).code).toBe(1);
    const { message, hint } = JSON.parse((failed as { stderr: string }).stderr);
    expect(message).toContain("could not reach 127.0.0.1:9");
    expect(hint).toContain("doctor");
  });
});
