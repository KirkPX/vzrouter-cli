import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RouterClient } from "../src/client.js";
import { createClient } from "../src/cli/client-helpers.js";
import { ipv6Payload, ipv6SetCommand, ipv6StatusCommand, type Ipv6Config } from "../src/cli/commands/ipv6.js";

vi.mock("../src/cli/client-helpers.js", () => ({ createClient: vi.fn() }));

const base = {
  ipv6Enable: true, wanIpv6Protocol: 1, lanIpv6Protocol: 0, lanAdvertiseLifetime: 30, lanSubnetId: "00",
  lanAddressLifetime: 60, lanClientAddrStart: "::1000", lanClientAddrEnd: "::2000", lanPrefix: "2001:db8::/64",
};
let config: Record<string, unknown>;
let keeps: boolean;
let sent: { path: string; body: unknown }[];
let stdout: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  config = { ...base };
  keeps = true;
  sent = [];
  stdout = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.mocked(createClient).mockImplementation(() => new RouterClient({
    baseUrl: "https://router.test",
    apiKey: "fake-password",
    transport: async (req) => {
      const path = new URL(req.url).pathname;
      const reply = { status: 200, statusText: "", headers: {} as Record<string, string>, body: "{}" };
      if (path === "/CRSP/open/login") reply.headers["set-cookie"] = "SESSION=fake; Path=/";
      if (path === "/CreateXSRFToken") reply.headers["x-xsrf-token"] = "fake-token";
      if (path === "/CRSP/getIpv6Configuration") reply.body = JSON.stringify(config);
      if (path === "/CRSP/updateLanIpv6Config") {
        const body = JSON.parse(String(req.body));
        sent.push({ path, body });
        if (keeps) config = { ...config, ipv6Enable: body.ipv6Enable };
      }
      return reply;
    },
  }));
});

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

const result = () => JSON.parse(String(stdout.mock.calls.at(-1)?.[0]));

describe("ipv6", () => {
  it("reports the current state without changing it", async () => {
    await ipv6StatusCommand({ json: true, readOnly: true });
    expect(result()).toEqual({ on: true, wan: "DHCPv6", lan: "stateless", prefix: "2001:db8::/64" });
    expect(sent).toEqual([]);
  });

  it.each([true, false])("switches to %s with the current settings the router requires", async (enable) => {
    config.ipv6Enable = !enable;
    await ipv6SetCommand(enable, { json: true, yes: true });
    expect(sent.map((s) => s.body)).toEqual([
      { wanIpv6Protocol: 1, lanIpv6Protocol: 0, lanAdvertiseLifetime: 30, lanSubnetId: "00", ipv6Enable: enable },
    ]);
    expect(result()).toMatchObject({ ok: true, dryRun: false, changed: true });
  });

  it("changes nothing when it is already in that state", async () => {
    await ipv6SetCommand(true, { json: true, yes: true });
    expect(sent).toEqual([]);
    expect(result()).toMatchObject({ ok: true, changed: false });
  });

  it("refuses in read-only mode, previews with --dry-run, and needs --yes in a script", async () => {
    await expect(ipv6SetCommand(false, { json: true, yes: true, readOnly: true })).rejects.toThrow("Read-only");
    await ipv6SetCommand(false, { json: true, dryRun: true, readOnly: true });
    expect(result()).toMatchObject({ dryRun: true, changed: false });
    await ipv6SetCommand(false, { json: true });
    expect(result()).toMatchObject({ ok: false, aborted: true, changed: false });
    expect(process.exitCode).toBe(1);
    expect(sent).toEqual([]);
  });

  it("fails when the router accepts the change but does not keep it", async () => {
    keeps = false;
    await expect(ipv6SetCommand(false, { json: true, yes: true })).rejects.toThrow("still reports IPv6 on");
  });

  it("stops before a change when the reply has an unexpected shape", async () => {
    config = { ...base, wanIpv6Protocol: 9 };
    await expect(ipv6SetCommand(false, { json: true, yes: true })).rejects.toThrow("wanIpv6Protocol");
    expect(sent).toEqual([]);
  });

  it("sends the extra fields each address mode needs", () => {
    const cfg = (o: object) => ({ ...base, ...o }) as Ipv6Config;
    expect(ipv6Payload(cfg({ lanIpv6Protocol: 1 }), false)).toMatchObject({
      lanSubnetId: "00", lanAddressLifetime: 60, lanClientAddrStart: "1000", lanClientAddrEnd: "2000",
    });
    expect(ipv6Payload(cfg({ wanIpv6Protocol: 3 }), false)).toMatchObject({ lanPrefix: "2001:db8::/64", lanPrefixLength: "" });
    expect(ipv6Payload(cfg({ wanIpv6Protocol: 0 }), false)).not.toHaveProperty("lanSubnetId");
    expect(() => ipv6Payload(cfg({ lanSubnetId: undefined }), false)).toThrow("lanSubnetId");
  });
});
