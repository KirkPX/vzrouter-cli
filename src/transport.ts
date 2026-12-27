// How bytes reach the router. Kept apart from client.ts because the router is not a
// normal web service: it presents a certificate that no public authority signed, so
// Node's `fetch` refuses it. Turning certificate checks off would let any machine on
// the network pose as the router and collect the admin password.
//
// Instead the CLI pins the router's certificate. At sign-in it records the
// certificate's SHA-256 fingerprint. Every later connection compares the router's
// certificate with that fingerprint BEFORE a single byte of the request is sent, and
// stops if they differ. See SECURITY.md.

import http from "node:http";
import https from "node:https";
import type { Duplex } from "node:stream";
import tls from "node:tls";
import { ConfigError, NetworkError, TimeoutError } from "./errors.js";

export type TransportRequest = {
  url: string;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body?: string;
  upload?: Buffer;
  timeoutMs: number;
  operation: string;
  binary?: boolean;
};

export type TransportResponse = {
  status: number;
  statusText: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  bytes?: Buffer;
};

export type Transport = (req: TransportRequest) => Promise<TransportResponse>;

export type CertificateInfo = {
  fingerprint256: string;
  issuer: string;
  subject: string;
  validTo: string;
};

/** Hosts where plain http is allowed: only this machine, for a local test router. */
function isLoopback(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]";
}

/** A plain-http address on this machine: a local test router, which has no certificate. */
export function isLocalHttp(baseUrl: string): boolean {
  try {
    const url = new URL(baseUrl);
    return url.protocol === "http:" && isLoopback(url.hostname);
  } catch {
    return false;
  }
}

/** Read the certificate a router presents, without sending anything. */
export function readCertificate(baseUrl: string, timeoutMs = 10_000): Promise<CertificateInfo> {
  const url = new URL(baseUrl);
  const host = url.hostname;
  const port = Number(url.port || 443);
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host, port, rejectUnauthorized: false, servername: tlsServername(host) });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new TimeoutError({ operation: `read the certificate of ${url.host}`, timeoutMs }));
    }, timeoutMs);
    socket.once("secureConnect", () => {
      clearTimeout(timer);
      const cert = socket.getPeerCertificate();
      socket.end();
      resolve({
        fingerprint256: cert.fingerprint256,
        issuer: describeName(cert.issuer),
        subject: describeName(cert.subject),
        validTo: cert.valid_to,
      });
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      reject(new NetworkError({ operation: `read the certificate of ${url.host}`, host: url.host, cause: error }));
    });
  });
}

function describeName(name: tls.Certificate | undefined): string {
  if (!name) return "";
  return [name.O, name.OU, name.CN].filter((x) => typeof x === "string" && x).join(", ");
}

/** An IP address is not a valid TLS server name; send none for one. */
function tlsServername(host: string): string | undefined {
  return /^[\d.]+$/.test(host) || host.includes(":") ? undefined : host;
}

/**
 * A connection agent that hands a socket to the request only after the router's
 * certificate matches the pinned fingerprint. Until then nothing is written.
 */
class PinnedAgent extends https.Agent {
  constructor(private readonly fingerprint: string) {
    super({ keepAlive: false });
  }

  override createConnection(
    options: https.RequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void
  ): Duplex | null | undefined {
    const host = String(options.host ?? "");
    const socket = tls.connect({
      host,
      port: Number(options.port ?? 443),
      rejectUnauthorized: false,
      servername: tlsServername(host),
    });
    socket.once("secureConnect", () => {
      const seen = socket.getPeerCertificate().fingerprint256;
      if (seen === this.fingerprint) {
        callback?.(null, socket);
        return;
      }
      socket.destroy();
      callback?.(
        new ConfigError(
          `The router's certificate changed, so nothing was sent to it. Expected ${short(this.fingerprint)}, got ${short(seen)}.`,
          "If the router was replaced, reset or updated, run `vzrouter trust` to check and record the new certificate."
        ),
        socket
      );
    });
    socket.once("error", (error) => callback?.(error, socket));
    return undefined;
  }
}

function short(fingerprint: string): string {
  return fingerprint ? `${fingerprint.slice(0, 23)}…` : "(none)";
}

/** The transport every command uses: pinned https, or plain http on this machine only. */
export function pinnedTransport(fingerprint: string | undefined): Transport {
  return (req) => {
    const url = new URL(req.url);
    if (url.protocol === "http:" && !isLoopback(url.hostname)) {
      throw new ConfigError(
        `Refusing to send the router password over plain http to ${url.host}.`,
        "Use the router's https address, such as https://192.168.1.1."
      );
    }
    if (url.protocol === "https:" && !fingerprint) {
      throw new ConfigError(
        "No router certificate is recorded yet, so the CLI cannot tell the real router from an impostor.",
        "Run `vzrouter login`. It records the certificate when you sign in."
      );
    }
    const agent = url.protocol === "https:" ? new PinnedAgent(fingerprint!) : undefined;
    return send(url, req, agent);
  };
}

function send(url: URL, req: TransportRequest, agent: https.Agent | undefined): Promise<TransportResponse> {
  const lib = url.protocol === "https:" ? https : http;
  const body = req.upload ?? req.body ?? (req.method === "POST" ? "" : undefined);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      request.destroy();
      reject(new TimeoutError({ operation: req.operation, timeoutMs: req.timeoutMs }));
    }, req.timeoutMs);
    const request = lib.request(
      url,
      {
        method: req.method,
        headers: {
          ...req.headers,
          ...(body !== undefined ? { "Content-Length": String(Buffer.byteLength(body)) } : {}),
        },
        ...(agent ? { agent, rejectUnauthorized: false } : {}),
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          clearTimeout(timer);
          const content = Buffer.concat(chunks);
          const binary = req.binary && res.statusCode === 200;
          resolve({
            status: res.statusCode ?? 0,
            statusText: res.statusMessage ?? "",
            headers: res.headers,
            body: binary ? "" : content.toString("utf-8"),
            ...(binary ? { bytes: content } : {}),
          });
        });
        res.on("error", (error) => {
          clearTimeout(timer);
          reject(new NetworkError({ operation: req.operation, host: url.host, cause: error }));
        });
      }
    );
    request.on("error", (error) => {
      clearTimeout(timer);
      if (error instanceof ConfigError) reject(error);
      else reject(new NetworkError({ operation: req.operation, host: url.host, cause: error }));
    });
    if (body !== undefined) request.write(body);
    request.end();
  });
}
