// RouterClient against a fake router. Every test passes a fake transport, so no
// request leaves this process. The fake records each request, so a test can check
// what was sent, in what order, with which headers.

import { describe, expect, it, vi } from "vitest";
import { buildUrl, endpointPath, isRetryable, RouterClient, type ClientOptions } from "../src/client.js";
import { ApiError, ConfigError, LoginError, UsageError } from "../src/errors.js";
import { pinnedTransport, type TransportRequest, type TransportResponse } from "../src/transport.js";

const BASE = "https://router.test";
const PASSWORD = "Sticker-Pass-123";
const BASIC = `Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}`;

type Reply = Partial<TransportResponse> & { json?: unknown };
type Handler = (req: TransportRequest, path: string) => Reply | undefined;

/**
 * A fake router that signs in the way the real one does. `handle` answers the other
 * calls, and may override the sign-in calls by returning a reply for them.
 */
function fakeRouter(handle: Handler = () => undefined) {
  const requests: TransportRequest[] = [];
  let tokens = 0;
  const transport = vi.fn(async (req: TransportRequest): Promise<TransportResponse> => {
    requests.push(req);
    const path = new URL(req.url).pathname;
    const custom = handle(req, path);
    const reply: Reply =
      custom ??
      (path === "/CRSP/open/login"
        ? { headers: { "set-cookie": ["SESSION=abc123; Path=/; HttpOnly", "PREF=en; Path=/"] } }
        : path === "/CreateXSRFToken"
          ? { headers: { "x-xsrf-token": `token-${++tokens}` } }
          : { json: { ok: true } });
    return {
      status: reply.status ?? 200,
      statusText: reply.statusText ?? "",
      headers: reply.headers ?? {},
      body: reply.body ?? (reply.json === undefined ? "" : JSON.stringify(reply.json)),
    };
  });
  const paths = () => requests.map((r) => `${r.method} ${new URL(r.url).pathname}`);
  return { transport, requests, paths };
}

function client(router: ReturnType<typeof fakeRouter>, extra: Partial<ClientOptions> = {}): RouterClient {
  return new RouterClient({ baseUrl: BASE, apiKey: PASSWORD, transport: router.transport, retryBaseDelayMs: 0, ...extra });
}

const SIGN_IN = ["POST /CRSP/open/getLoginToken", "POST /CRSP/open/login", "GET /CreateXSRFToken"];

describe("sign-in", () => {
  it("gets a login token, signs in with Basic auth, then gets the security token", async () => {
    const router = fakeRouter();
    await client(router).login();

    expect(router.paths()).toEqual(SIGN_IN);
    const [token, login] = router.requests;
    expect(token!.body).toBeUndefined();
    expect(login!.headers.Authorization).toBe(BASIC);
    expect(JSON.parse(login!.body!)).toEqual({ keepMeSignIn: false });
    expect(login!.headers["Content-Type"]).toBe("application/json");
  });

  it("sends the security token and the cookies on every later call", async () => {
    const router = fakeRouter();
    const c = client(router);
    await c.login();
    await c.call("getHomePageDetails");
    await c.call("getDeviceDetails");

    for (const req of router.requests.slice(3)) {
      expect(req.headers["x-xsrf-token"]).toBe("token-1");
      expect(req.headers.Cookie).toBe("SESSION=abc123; PREF=en");
    }
    // The password goes only to the login call.
    expect(router.requests.filter((r) => r.headers.Authorization)).toHaveLength(1);
  });

  it("forgets a cookie the router clears", async () => {
    const router = fakeRouter((_req, path) =>
      path === "/CRSP/getHomePageDetails"
        ? { headers: { "set-cookie": "PREF=; Max-Age=0; Path=/" }, json: {} }
        : undefined
    );
    const c = client(router);
    await c.call("getHomePageDetails");
    await c.call("getDeviceDetails");
    expect(router.requests.at(-1)!.headers.Cookie).toBe("SESSION=abc123");
  });

  it("signs in by itself before the first call", async () => {
    const router = fakeRouter();
    await client(router).call("getRouterDetails");
    expect(router.paths()).toEqual([...SIGN_IN, "POST /CRSP/getRouterDetails"]);
  });

  it("refuses a wrong password with a LoginError and a next step", async () => {
    const router = fakeRouter((_req, path) => (path === "/CRSP/open/login" ? { status: 401 } : undefined));
    const error = await client(router).login().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LoginError);
    expect((error as LoginError).hint).toContain("login --force");
    // No token request after a refused password.
    expect(router.paths()).toEqual(SIGN_IN.slice(0, 2));
  });

  it("stops when the router gives no security token", async () => {
    const router = fakeRouter((_req, path) => (path === "/CreateXSRFToken" ? { headers: {} } : undefined));
    await expect(client(router).login()).rejects.toBeInstanceOf(ConfigError);
  });
});

describe("an ended session", () => {
  it.each([401, 403, 419])("refreshes the token once after %i, then retries the call", async (status) => {
    let refused = false;
    const router = fakeRouter((_req, path) => {
      if (path === "/CRSP/getRouterDetails" && !refused) {
        refused = true;
        return { status };
      }
      return undefined;
    });
    const result = await client(router).call("getRouterDetails");

    expect(result).toEqual({ ok: true });
    expect(router.paths()).toEqual([...SIGN_IN, "POST /CRSP/getRouterDetails", "GET /CreateXSRFToken", "POST /CRSP/getRouterDetails"]);
    expect(router.requests.at(-1)!.headers["x-xsrf-token"]).toBe("token-2");
  });

  it("stops if a fresh sign-in and one token refresh are both refused", async () => {
    const router = fakeRouter((_req, path) => (path === "/CRSP/getRouterDetails" ? { status: 401 } : undefined));
    await expect(client(router).routerDetails()).rejects.toMatchObject({ status: 401 });
    expect(router.paths()).toEqual([
      ...SIGN_IN,
      "POST /CRSP/getRouterDetails",
      "GET /CreateXSRFToken",
      "POST /CRSP/getRouterDetails",
    ]);
  });
});

describe("withSession", () => {
  it("leaves the session open after the function returns", async () => {
    const router = fakeRouter();
    const model = await client(router).withSession(async (c) => {
      await c.routerDetails();
      return "done";
    });
    expect(model).toBe("done");
    expect(router.paths()).toEqual([...SIGN_IN, "POST /CRSP/getRouterDetails"]);
  });

  it("leaves the session open after the function throws", async () => {
    const router = fakeRouter();
    const c = client(router);
    await expect(
      c.withSession(async () => {
        throw new Error("boom");
      })
    ).rejects.toThrow("boom");
    await c.routerDetails();
    expect(router.paths()).toEqual([...SIGN_IN, "POST /CRSP/getRouterDetails"]);
  });
});

describe("endpointPath", () => {
  it.each([
    ["getHomePageDetails", "/CRSP/getHomePageDetails"],
    ["/CRSP/getHomePageDetails", "/CRSP/getHomePageDetails"],
    ["CRSP/getHomePageDetails", "/CRSP/getHomePageDetails"],
    ["tr181/getParameterValues", "/CRSP/tr181/getParameterValues"],
  ])("reads %j as %j", (name, path) => {
    expect(endpointPath(name)).toBe(path);
  });

  it.each(["../secret", "a//b", "get?x=1", "https://other.example/x", "get details", "", "a/../b"])(
    "refuses %j",
    (name) => {
      expect(() => endpointPath(name)).toThrow(UsageError);
    }
  );

  it("refuses a bad name before anything is sent", async () => {
    const router = fakeRouter();
    await expect(client(router).call("../open/login")).rejects.toBeInstanceOf(UsageError);
    expect(router.requests).toHaveLength(0);
  });
});

describe("buildUrl keeps requests on the router", () => {
  it("keeps a path under the base URL", () => {
    expect(buildUrl(BASE, "/CRSP/x")).toBe("https://router.test/CRSP/x");
    expect(buildUrl(`${BASE}/`, "/CRSP/x")).toBe("https://router.test/CRSP/x");
  });

  it.each(["//other.example/x", "/\\other.example/x", "https://other.example/x", "http://router.test/x"])(
    "refuses %j",
    (path) => {
      expect(() => buildUrl(BASE, path)).toThrow("requests go only to router.test");
    }
  );
});

describe("retries", () => {
  it("retries a 429 and tells onRetry", async () => {
    let busy = true;
    const router = fakeRouter((_req, path) => {
      if (path === "/CRSP/getRouterDetails" && busy) {
        busy = false;
        return { status: 429, headers: { "retry-after": "0" } };
      }
      return undefined;
    });
    const onRetry = vi.fn();
    await client(router, { onRetry }).call("getRouterDetails");

    expect(onRetry).toHaveBeenCalledOnce();
    expect(onRetry.mock.calls[0]![0]).toMatchObject({ attempt: 1, status: 429, delayMs: 0 });
    expect(router.paths().filter((p) => p === "POST /CRSP/getRouterDetails")).toHaveLength(2);
  });

  it("a Retry-After of an hour stops with the refusal, and does not wait", async () => {
    const router = fakeRouter((_req, path) =>
      path === "/CRSP/getRouterDetails" ? { status: 429, headers: { "retry-after": "3600" } } : undefined
    );
    await expect(client(router).call("getRouterDetails")).rejects.toBeInstanceOf(ApiError);
    expect(router.paths().filter((p) => p === "POST /CRSP/getRouterDetails")).toHaveLength(1);
  });

  it("stops after maxRetries", async () => {
    const router = fakeRouter((_req, path) => (path === "/CRSP/getRouterDetails" ? { status: 429 } : undefined));
    const error = await client(router, { maxRetries: 3 }).call("getRouterDetails").catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(429);
    expect(router.paths().filter((p) => p === "POST /CRSP/getRouterDetails")).toHaveLength(3);
  });

  it.each([500, 502, 503])("does not retry a %i on a router call: it may already have applied", async (status) => {
    const router = fakeRouter((_req, path) => (path === "/CRSP/updateWifiDetailsByNetworkType" ? { status } : undefined));
    const onRetry = vi.fn();
    await expect(client(router, { onRetry }).updateWifi("iot", [])).rejects.toBeInstanceOf(ApiError);
    expect(onRetry).not.toHaveBeenCalled();
    expect(router.paths().filter((p) => p.endsWith("updateWifiDetailsByNetworkType"))).toHaveLength(1);
  });

  it("does not retry other refusals", async () => {
    const router = fakeRouter((_req, path) => (path === "/CRSP/getRouterDetails" ? { status: 400 } : undefined));
    await expect(client(router).call("getRouterDetails")).rejects.toBeInstanceOf(ApiError);
    expect(router.paths().filter((p) => p === "POST /CRSP/getRouterDetails")).toHaveLength(1);
  });

  it("every router call is a POST, so only 429 is retried for them", () => {
    expect(isRetryable(429, "POST")).toBe(true);
    for (const status of [400, 401, 403, 404, 419, 500, 503]) expect(isRetryable(status, "POST"), String(status)).toBe(false);
  });
});

describe("the password stays out of errors", () => {
  it("removes the password when the router repeats it", async () => {
    const router = fakeRouter((_req, path) =>
      path === "/CRSP/getRouterDetails" ? { status: 400, json: { errorMessage: `bad value ${PASSWORD}` } } : undefined
    );
    const error = (await client(router).call("getRouterDetails").catch((e: unknown) => e)) as ApiError;
    expect(error.message).toContain("bad value ****");
    expect(error.message).not.toContain(PASSWORD);
    expect(JSON.stringify(error)).not.toContain(PASSWORD);
  });

  it("names no password, and no Basic credential, when sign-in is refused", async () => {
    const router = fakeRouter((_req, path) =>
      path === "/CRSP/open/login" ? { status: 401, json: { message: `wrong ${PASSWORD}` } } : undefined
    );
    const error = (await client(router).login().catch((e: unknown) => e)) as LoginError;
    for (const text of [error.message, error.hint ?? "", String(error.stack)]) {
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(BASIC.slice(6));
    }
  });

  it("names no password when sign-in fails for another reason", async () => {
    const router = fakeRouter((_req, path) =>
      path === "/CRSP/open/login" ? { status: 500, json: { message: `crash near ${PASSWORD}` } } : undefined
    );
    const error = (await client(router).login().catch((e: unknown) => e)) as ApiError;
    expect(error).toBeInstanceOf(ApiError);
    expect(error.message).not.toContain(PASSWORD);
  });
});

describe("the pinned transport refuses before it connects", () => {
  const req: TransportRequest = { url: "", method: "POST", headers: {}, timeoutMs: 1000, operation: "test" };

  it("refuses plain http to another machine, so the password is never sent in clear", () => {
    expect(() => pinnedTransport("AB")({ ...req, url: "http://192.168.1.1/CRSP/open/login" })).toThrow(
      "Refusing to send the router password over plain http"
    );
  });

  it("refuses https when no certificate is recorded", () => {
    expect(() => pinnedTransport(undefined)({ ...req, url: "https://192.168.1.1/CRSP/open/login" })).toThrow(
      "No router certificate is recorded"
    );
  });
});
