#!/usr/bin/env node
import { createRequire } from "node:module";
import { Command } from "commander";
import { parseCount, parseId } from "./cli/parse.js";

const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

// Exit cleanly when the reader closes the pipe early (`vzrouter doctor | head -1`).
// Without this, the next write raises an uncaught EPIPE, and the CLI dies with a
// stack trace and a non-zero exit. Any other stream error still propagates.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") process.exit(0);
    throw err;
  });
}

const program = new Command();

// Commander's own errors (a missing option, an unknown command) follow the output
// contract too: one JSON object on stderr when the output is JSON. This is set
// before any subcommand is added, because each subcommand copies it when created.
program.configureOutput({
  outputError: (text, write) => {
    const json = process.argv.includes("--json") || !process.stdout.isTTY;
    if (!json) return write(text);
    const message = text.replace(/^error: /, "").trim();
    write(JSON.stringify({ error: true, message, hint: "Run the command with --help to see its options." }) + "\n");
  },
});

// --json is declared once, here on the root. Commander still accepts it after a
// subcommand (`vzrouter status --json`), and each action merges
// `program.opts()` so the value reaches the handler. Declaring it again on a
// subcommand would bind each copy to its own command, and the handler would read
// whichever object is empty.
program
  .name("vzrouter")
  .description("Administer a Verizon home router (Fios and 5G Home) from the terminal")
  .version(version)
  .option("--json", "emit machine-readable JSON")
  .option("--read-only", "refuse any command that would change remote data")
  .option("--verbose", "emit diagnostic details");

// Running `vzrouter` bare should do the obvious thing: sign you in if you
// never have, and otherwise show what you can do.
program.action(async () => {
  const { isConfigured, loginCommand } = await import("./cli/commands/login.js");
  if (isConfigured()) {
    program.help();
    return;
  }
  const { reporter } = await import("./cli/output.js");
  reporter(program.opts()).note("Welcome to vzrouter. Let's connect to your router.\n");
  await loginCommand(program.opts());
});

program
  .command("login")
  .description("Sign in: check the router admin password and save it")
  .option("--paste", "Type the password in the terminal instead of a browser")
  .option("--force", "Sign in again, even if already signed in")
  .option("--account <name>", "Named router (default: default)")
  .action(async (opts) => {
    const { loginCommand } = await import("./cli/commands/login.js");
    await loginCommand({ ...program.opts(), ...opts });
  });

program
  .command("logout")
  .description("Sign out and remove the saved router session and password")
  .option("--account <name>", "Named router (default: default)")
  .action(async (opts) => {
    const { logoutCommand } = await import("./cli/commands/login.js");
    await logoutCommand({ ...program.opts(), ...opts });
  });

program
  .command("doctor")
  .description("Check this computer, the router's Wi-Fi networks and its devices; --repair fixes what it can")
  .option("--install", "Check this computer only, with an install verdict (used by `npm run setup`)")
  .option("--repair", "Put a renamed or switched-off network back as the settings expect (never the main network)")
  .option("--dry-run", "With --repair: show the fixes without making them")
  .option("-y, --yes", "With --repair: make the fixes without asking")
  .option("--device <id>", "Show only this device (name, MAC address or IP address)")
  .action(async (opts) => {
    const { doctorCommand } = await import("./cli/commands/doctor.js");
    await doctorCommand({ ...program.opts(), ...opts });
  });

const configCmd = program
  .command("config")
  .description("Inspect and change the settings file");

configCmd
  .command("path")
  .description("Print where the settings file lives")
  .action(async (opts) => {
    const { configPath } = await import("./cli/commands/config.js");
    await configPath({ ...program.opts(), ...opts });
  });

configCmd
  .command("show")
  .description("Validate the settings file and print it")
  .action(async (opts) => {
    const { configShow } = await import("./cli/commands/config.js");
    await configShow({ ...program.opts(), ...opts });
  });

configCmd
  .command("set <name> <value>")
  .description("Set one setting, for example `config set readOnly true`")
  .action(async (name: string, value: string, opts) => {
    const { configSet } = await import("./cli/commands/config.js");
    await configSet(name, value, { ...program.opts(), ...opts });
  });

configCmd
  .command("unset <name>")
  .description("Remove one setting")
  .action(async (name: string, opts) => {
    const { configUnset } = await import("./cli/commands/config.js");
    await configUnset(name, { ...program.opts(), ...opts });
  });

program
  .command("auth")
  .description("Manage the saved router password from a script")
  .option("--status", "Show current auth status (default)")
  .option("--login", "Save a router password")
  .option("--logout", "Sign out and remove the saved router session and password")
  .option("--api-key <password>", "Router password to save; - reads it from standard input")
  .option("--account <name>", "Named router (default: default)")
  .action(async (opts) => {
    const { authCommand } = await import("./cli/commands/auth.js");
    await authCommand({ ...program.opts(), ...opts });
  });

program
  .command("status")
  .description("Show whether the router is up, its Wi-Fi networks and how many devices are online")
  .option("--account <name>", "Named router (default: default)")
  .action(async (opts) => {
    const { statusCommand } = await import("./cli/commands/status.js");
    await statusCommand({ ...program.opts(), ...opts });
  });

program
  .command("devices")
  .description("List the devices the router knows: address, network, signal, last active")
  .option("--online", "Only devices connected now")
  .option("--search <text>", "Only devices whose name, address, MAC or network contains this")
  .option("--account <name>", "Named router (default: default)")
  .action(async (opts) => {
    const { devicesCommand } = await import("./cli/commands/devices.js");
    await devicesCommand({ ...program.opts(), ...opts });
  });

const wifiCmd = program
  .command("wifi")
  .description("List or change the Wi-Fi networks (primary, guest, iot)")
  .argument("[network]", "primary, guest or iot (default: all)")
  .option("--show-password", "Include each network's password")
  .option("--account <name>", "Named router (default: default)")
  .action(async (network: string | undefined, opts) => {
    const { wifiListCommand } = await import("./cli/commands/wifi.js");
    await wifiListCommand(network, { ...program.opts(), ...opts });
  });

wifiCmd
  .command("set <network>")
  .description("Change a Wi-Fi network's name, password or on/off state")
  .option("--name <name>", "New network name (1 to 32 characters)")
  .option("--enable", "Switch the network on")
  .option("--disable", "Switch the network off")
  .option("--new-password", "Ask for a new Wi-Fi password at the terminal")
  .option("--password-stdin", "Read the new Wi-Fi password from standard input")
  .option("--band <band>", "Change one band only: 2.4, 5 or 6")
  .option("--dry-run", "Show the change without making it")
  .option("--yes", "Apply without asking")
  .option("--account <name>", "Named router (default: default)")
  .action(async (network: string, opts) => {
    const { wifiSetCommand } = await import("./cli/commands/wifi.js");
    await wifiSetCommand(network, { ...program.opts(), ...opts });
  });

const ipv6Cmd = program
  .command("ipv6")
  .description("Show whether IPv6 is on, or switch it on or off")
  .option("--account <name>", "Named router (default: default)")
  .action(async (opts) => {
    const { ipv6StatusCommand } = await import("./cli/commands/ipv6.js");
    await ipv6StatusCommand({ ...program.opts(), ...opts });
  });

for (const state of ["on", "off"] as const) {
  ipv6Cmd
    .command(state)
    .description(`Switch IPv6 ${state} for the whole network`)
    .option("--dry-run", "Show the change without making it")
    .option("--yes", "Apply without asking")
    .option("--account <name>", "Named router (default: default)")
    .action(async (opts, cmd: Command) => {
      const { ipv6SetCommand } = await import("./cli/commands/ipv6.js");
      await ipv6SetCommand(state === "on", { ...program.opts(), ...cmd.optsWithGlobals(), ...opts });
    });
}

program
  .command("logs <type>")
  .description("Read router logs for a date and time range")
  .requiredOption("--start <time>", "Start in router-local time (YYYY-MM-DDTHH:mm:ss)")
  .requiredOption("--end <time>", "End in router-local time (YYYY-MM-DDTHH:mm:ss)")
  .option("--limit <count>", "Maximum number of entries", parseId, 100)
  .option("--offset <count>", "Number of entries to skip", parseCount, 0)
  .option("--account <name>", "Named router (default: default)")
  .action(async (type: string, opts) => {
    const { logsCommand } = await import("./cli/commands/logs.js");
    await logsCommand(type, { ...program.opts(), ...opts });
  });

program
  .command("call [endpoint]")
  .description("Call any router API endpoint by name; --list shows them")
  .option("--list", "List every endpoint, marking the ones that change the router")
  .option("--data <json>", "JSON body: inline, @<path> or - for standard input")
  .option("--data-file <path>", "Read the JSON body from a file")
  .option("--out <path>", "Save a file download to a new path")
  .option("--upload <path>", "Send a backup, firmware or container file")
  .option("--backup-password", "Read the backup password from the terminal or standard input")
  .option("--dry-run", "Show the call without making it (endpoints that change the router)")
  .option("--yes", "Make a call that changes the router without asking")
  .option("--account <name>", "Named router (default: default)")
  .action(async (endpoint: string | undefined, opts) => {
    const { callCommand } = await import("./cli/commands/call.js");
    await callCommand(endpoint, { ...program.opts(), ...opts });
  });

const paramCmd = program
  .command("param")
  .description("Read or write the router's raw settings by name (Device.WiFi.SSID.1.SSID …)");

paramCmd
  .command("get <names...>")
  .description("Read one or more raw settings")
  .option("--account <name>", "Named router (default: default)")
  .action(async (names: string[], opts) => {
    const { paramGetCommand } = await import("./cli/commands/call.js");
    await paramGetCommand(names, { ...program.opts(), ...opts });
  });

paramCmd
  .command("set <pairs...>")
  .description("Write raw settings, as name=value")
  .option("--dry-run", "Show the change without making it")
  .option("--yes", "Apply without asking")
  .option("--account <name>", "Named router (default: default)")
  .action(async (pairs: string[], opts) => {
    const { paramSetCommand } = await import("./cli/commands/call.js");
    await paramSetCommand(pairs, { ...program.opts(), ...opts });
  });

program
  .command("trust")
  .description("Check the router's certificate, and record it after a reset or replacement")
  .option("--dry-run", "Show the certificate without recording it")
  .option("--yes", "Record it without asking")
  .option("--account <name>", "Named router (default: default)")
  .action(async (opts) => {
    const { trustCommand } = await import("./cli/commands/trust.js");
    await trustCommand({ ...program.opts(), ...opts });
  });

program.parseAsync(process.argv).catch(async (error: unknown) => {
  const { resolveFormat } = await import("./cli/output.js");
  const { InterruptedError, safeErrorMessage } = await import("./errors.js");

  // Ctrl-C at a prompt: a person is at the terminal and knows why it stopped.
  if (error instanceof InterruptedError) {
    console.error(error.message);
    process.exitCode = 130;
    return;
  }

  const raw = error instanceof Error ? error.message : String(error);
  const message = safeErrorMessage(raw);
  // Login and config failures carry a next step. Printing the cause without it
  // leaves the user guessing.
  const rawHint = (error as { hint?: unknown })?.hint;
  const hint = typeof rawHint === "string" && rawHint ? rawHint : undefined;

  // --verbose adds the stack. In json it goes INSIDE the envelope, not as a
  // second stderr write, so stderr stays parseable as one object.
  const verbose = Boolean(program.opts().verbose);
  const stack = verbose && error instanceof Error ? error.stack : undefined;

  if (resolveFormat(program.opts()) === "json") {
    console.error(
      JSON.stringify({
        error: true,
        message,
        ...(hint ? { hint } : {}),
        ...(stack ? { stack: safeErrorMessage(stack) } : {}),
      })
    );
  } else {
    console.error(`Error: ${message}`);
    if (hint) console.error(hint);
    if (stack) console.error(safeErrorMessage(stack));
  }

  // exitCode, not process.exit: exit() can cut off output still buffered for a pipe.
  process.exitCode = 1;
});
