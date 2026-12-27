import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ConfigError, UsageError } from "../../errors.js";
import { createClient } from "../client-helpers.js";
import { reporter } from "../output.js";

const logTypes = ["system", "security", "advanced", "firewall", "wdhcp", "ldhcp", "wifi", "backhaul", "migration"];
const logResponse = z.object({ logs: z.string().optional() });

type LogOptions = {
  json?: boolean;
  account?: string;
  start: string;
  end: string;
  limit: number;
  offset: number;
};

export async function logsCommand(type: string, opts: LogOptions): Promise<void> {
  if (!logTypes.includes(type)) {
    throw new UsageError("Unknown log type.", `Choose one of ${logTypes.join(", ")}.`);
  }
  for (const time of [opts.start, opts.end]) {
    const date = new Date(`${time}Z`);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(time) ||
        !Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== time) {
      throw new UsageError("Use router-local date and time in the form YYYY-MM-DDTHH:mm:ss.");
    }
  }
  if (opts.start > opts.end) throw new UsageError("--start must be before or equal to --end.");

  const data = await createClient(opts).call("getLogs", {
    logType: type,
    limit: opts.limit,
    offset: opts.offset,
    requestId: randomUUID(),
    startDateTime: opts.start,
    endDateTime: opts.end,
  });
  const result = logResponse.safeParse(data);
  if (!result.success) throw new ConfigError("The router returned logs in an unexpected format.");
  const logs = result.data.logs ?? "";
  reporter(opts).result({ logs }, logs || "No log entries in that time range.");
}
