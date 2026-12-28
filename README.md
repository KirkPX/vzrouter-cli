# vzrouter-cli

[![CI](https://github.com/KirkPX/vzrouter-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/KirkPX/vzrouter-cli/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

Administer a Verizon home router (Fios and 5G Home) from the terminal.

```bash
vzrouter status                       # is the router up?
vzrouter devices                      # what is connected, and to which network
vzrouter doctor                       # find and explain problems
vzrouter ipv6 off --dry-run           # preview a change, send nothing
```

Unofficial: this project is not affiliated with Verizon.

See whether the router is up, which devices are on which Wi-Fi network, and change a
network's name, password or on/off state. `vzrouter doctor` checks the router and puts
a renamed or switched-off guest or IoT network back the way you expect it.

Runs on macOS, Windows and Linux. The tests run on all three, but nobody has tried it on a real
Windows computer yet. Output is readable at a terminal and JSON in a pipe.
Every change can be previewed or blocked. Your router password stays in the OS keychain.

The CLI talks to the router's own admin API, the one its web page uses. It works only
from a computer on the router's network.

## Install

You need **Node.js 22.18, 24.11 or newer**.

```bash
npm install -g https://github.com/KirkPX/vzrouter-cli/releases/latest/download/vzrouter-cli.tgz
vzrouter login
```

To update, run the same install line again. `vzrouter doctor` checks the install and prints the fix
for anything wrong.

On Windows, install Node with `winget install OpenJS.NodeJS.LTS`, then use a **new** PowerShell
window, because an open window keeps the old PATH. You need no compiler.

### Install from source

To read or change the code, clone it. This also needs Git (`winget install Git.Git` on Windows).

```bash
cd ~
git clone https://github.com/KirkPX/vzrouter-cli.git
cd vzrouter-cli
npm run setup
```

To update it, run `git pull` and `npm run setup` in that folder.

## Sign in

You need the router's admin password. It is printed on the router's sticker, often as
the "network settings password". It is not your Wi-Fi password.

```bash
vzrouter login            # opens a local page in your browser
vzrouter login --paste    # type it at the terminal: SSH, a server, no browser
vzrouter logout           # end the router session and remove its saved credentials
```

`login` does three things:

1. It reads the router's certificate and shows its fingerprint. It records it the
   first time, so the CLI can later tell your router from an impostor. See
   [Your router's certificate](#your-routers-certificate).
2. It signs in to the router with the password, to prove it works.
3. It saves the password and session in the OS keychain, or in the private credentials file if the keychain is unavailable.

Running `vzrouter` with no arguments signs you in if you never have, and shows help
otherwise.

For scripts and agents, where no keychain exists, set the password in the environment:

```bash
export VZROUTER_PASSWORD='<router admin password>'
```

```powershell
$env:VZROUTER_PASSWORD = "<router admin password>"
```

The CLI reuses the saved session across commands. If the router rejects it, the CLI
tries to renew its security token before it signs in again.

## Configure

Highest wins:

1. Command flags (for example `--account`)
2. Environment variables (`VZROUTER_PASSWORD`, `VZROUTER_BASE_URL`, `VZROUTER_ACCOUNT`)
3. The settings file, and the keychain for the password
4. Built-in defaults (router address `https://192.168.1.1`)

```bash
vzrouter config path    # where the settings file lives
vzrouter config show    # check the file and print it
vzrouter config set readOnly true    # change one setting
vzrouter config unset readOnly       # remove it
```

### Tell doctor what your networks should look like

`doctor` compares each Wi-Fi network with what you expect. Set the name, and whether
it should be on, for the `primary`, `guest` or `iot` network:

```bash
vzrouter config set expect.iot.name "MyHome IoT"
vzrouter config set expect.iot.enabled true
vzrouter config set expect.guest.name "MyHome Guest"
vzrouter config set expect.primary.name "MyHome"
```

A network with no expectation is only listed, never judged.

See [docs/configuration.md](docs/configuration.md) and [examples/config.json](examples/config.json).

## First command

```bash
vzrouter status              # human-readable in a terminal
vzrouter status --json       # machine-readable
vzrouter status > status.json  # JSON when sent to a file or another program, with no flag
```

## Commands

| Command | What it does |
|---|---|
| `vzrouter status` | Whether the router is up, its model and software, how long it has been up, its Wi-Fi networks, and how many devices are online. |
| `vzrouter devices` | Every device the router knows: name, address, MAC, network, band, signal and when it was last active. `--online` shows only connected devices; `--search <text>` filters. |
| `vzrouter wifi [network]` | The three Wi-Fi networks (`primary`, `guest`, `iot`), band by band. Passwords are hidden unless you pass `--show-password`. |
| `vzrouter wifi set <network>` | Change a network's name (`--name`), password (`--new-password`, or `--password-stdin` in a script) or state (`--enable`, `--disable`). `--band 2.4` changes one band only. |
| `vzrouter ipv6` | Whether IPv6 is on, and how the router gets its address. |
| `vzrouter ipv6 on`, `vzrouter ipv6 off` | Switch IPv6 for the whole network, then read it back. Your other IPv6 settings stay the same. Asks first; `--dry-run` previews it. |
| `vzrouter doctor` | Check this computer, then the router. See [Doctor](#doctor). |
| `vzrouter logs <type> --start <time> --end <time>` | Read router logs for a date and time range. |
| `vzrouter call <endpoint>` | Call a router endpoint by name. `--list` shows the endpoints. Use `--data-file` for a JSON request or `--out` for a file download. |
| `vzrouter param get <names...>` | Read the router's raw settings by name, such as `Device.WiFi.SSID.1.SSID`. |
| `vzrouter param set <name=value...>` | Write raw settings. |
| `vzrouter trust` | Show the router's certificate, and record a new one after a reset or replacement. |
| `vzrouter config …` | Inspect and change the settings file. |
| `vzrouter login`, `logout`, `auth` | Sign in, sign out or manage the saved password. |

A new Wi-Fi password is never taken as an argument, because it would land in your shell
history. You type it, or pipe it in:

```bash
vzrouter wifi set guest --new-password
printf '%s' "$NEW_GUEST_PASSWORD" | vzrouter wifi set guest --password-stdin --yes
```

See [API coverage](docs/coverage.md) for the endpoints, request fields and test results.

### Read logs and download files

```bash
vzrouter --read-only logs wifi --start 2026-01-02T08:00:00 --end 2026-01-02T10:00:00
vzrouter --read-only call getNetworkConnections/4
vzrouter --read-only call downloadLogs --data 6 --out wifi-logs.bin
```

Use the router's local clock for log dates. Use `--limit` and `--offset` to
read part of a log. A download saves the router's bytes to a new private file.

### Preview a change

Use the request fields for your router model and firmware. Use a JSON file
for a change that takes a request body. These commands use the same request
file. The first shows the target without contacting the router. The second
sends the request after you choose to apply it.

```bash
vzrouter call updateUpnpConfig --data-file upnp-request.json --dry-run
vzrouter call updateUpnpConfig --data-file upnp-request.json --yes
```

For firmware, a container or a backup import, pass `--upload <file>`. The
coverage report shows which commands also need an identifier in the path.

### Export a password-protected backup

```bash
vzrouter --read-only call exportManualSave --out router-backup.cfg --backup-password
```

Enter the backup password when prompted. For scripts, pipe it into the same
command. The CLI sends it to the router and saves the resulting file with
private permissions. The operation has passed fake-router tests.

## Doctor

```bash
vzrouter doctor                     # check, and change nothing
vzrouter doctor --device "Desk Lamp"  # one device only: name, MAC or IP address
vzrouter doctor --repair --dry-run  # show the fixes it would make
vzrouter doctor --repair            # make them, asking first
vzrouter doctor --repair --yes      # make them without asking
vzrouter doctor --install           # this computer only, no network
```

`doctor` checks this computer first: Node.js, the `vzrouter` command, the settings
file, the credential store, the password and the recorded certificate. Then it connects to the router with the saved session if available and reports:

- **A restart less than a day ago** (a warning). A restart can bring Wi-Fi back with
  changed settings, and devices that went offline then may not have rejoined.
- **A renamed network** (a failure). Devices set up on "MyHome IoT" cannot find a
  network now called something else.
- **A switched-off network** you expect to be on (a failure).
- **WPA3 on the main network's 2.4 GHz band**, on its own or mixed with WPA2 (a
  warning). Many older smart plugs and bulbs cannot join such a network. Keep them on
  the IoT network.
- **A device with a weak signal** (a warning).

`doctor --repair` fixes only a renamed or switched-off **guest or IoT** network. It
sends back every band of that network as it is now, with only the one field changed,
then waits for the router to restart its Wi-Fi and checks again. It reports what was
fixed, not just what it tried.

It **never changes the main network.** A change there reaches every phone and laptop
in the house, so doctor reports it and you decide.

With `--json`, or in a pipe, `--repair` changes nothing unless you also pass `--yes`.
Each fix it skipped says `needs --yes`. Read-only mode refuses `--repair`, except with
`--dry-run`.

Doctor exits 0 when nothing fails, and 1 when something still fails after repairs.
Its JSON lists `checks`, `devices` and `findings`. Each finding has a stable `id`
(such as `router.network-renamed`), a `status` of `ok`, `warn` or `fail`, and a `fix`
that says who can make it: the CLI or a person.

## Your router's certificate

The router's web page uses a certificate that no public authority signed, so browsers
warn about it. The CLI does not switch certificate checks off. Instead, `vzrouter login`
records the certificate's SHA-256 fingerprint the first time. Every later connection
compares the router's certificate with that fingerprint **before it sends anything**,
and stops if they differ.

A real router can get a new certificate after a factory reset or some updates. When
that happens, commands stop with "The router's certificate changed". Check you are on
your own network, then run:

```bash
vzrouter trust --dry-run   # show the new certificate
vzrouter trust             # record it, after asking
```

## Output

Every command prints **human-readable** output in a terminal and **JSON** when the output
is piped or redirected, or when you pass `--json`. A command that fails leaves stdout
empty and prints the reason on stderr.

## Safety

Commands that change the router (`wifi set`, `param set`, `doctor --repair`, and a
`call` to any endpoint that is not a read):

- refuse to run in read-only mode (`--read-only`, `VZROUTER_READ_ONLY=1`, or `"readOnly": true` in the settings file)
- ask for confirmation, or take `--yes` to skip the question
- never ask in `--json` or non-interactive mode: pass `--yes`
- support `--dry-run` to preview without changing anything

A change to a Wi-Fi network's name or password knocks every device on it offline until
you set them up again.

`vzrouter trust` changes only the settings file on this computer. It still asks before
it records a new certificate.

## Troubleshooting

```bash
vzrouter doctor            # this computer, the router, its networks and devices
npm run doctor             # from source: the same check, when the command is not found
```

- **"Not signed in"**: run `vzrouter login`, or set `VZROUTER_PASSWORD`.
- **"could not reach 192.168.1.1"**: this computer is not on the router's network, or a
  VPN is in the way.
- **"The router refused the admin password"**: check the password on the sticker. It is
  case-sensitive. The router counts failed tries and may lock sign-in for a while.
- **"already has the most admin sessions it allows"**: sign out of the router's web page
  in your browser, or wait about 15 minutes.
- **"The router's certificate changed"**: see [Your router's certificate](#your-routers-certificate).
- **"Invalid settings"**: the settings file has a typo or an unknown key. The message names it.
- **`vzrouter on PATH: shadowed`**: another program of the same name comes first on your PATH.
- **"running scripts is disabled on this system"** (PowerShell): the execution policy blocks npm's `.ps1` launcher. Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

## Uninstall

```bash
vzrouter logout            # ends the router session and removes its saved credentials
npm uninstall -g vzrouter-cli
```

If you installed from source, delete the `~/vzrouter-cli` folder too. The settings file stays.
`vzrouter config path` shows where it is, before you uninstall.

## Develop

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE). To report a security problem, see [SECURITY.md](SECURITY.md).
