# Configuration

Most people need little configuration: `vzrouter login` stores the router password
and records the router's certificate. The settings file is for behavior you want every
time, and for what `vzrouter doctor` should expect of each Wi-Fi network.

## Where it lives

Run `vzrouter config path` to see it.

| Platform | Location |
|---|---|
| macOS, Linux | `$XDG_CONFIG_HOME/vzrouter-cli/config.json`, or `~/.config/vzrouter-cli/config.json` |
| Windows | `%APPDATA%\vzrouter-cli\config.json` |

`VZROUTER_CLI_CONFIG_FILE` points the CLI at another file. Use it to keep one
file per environment, or to commit a shared file to a team's own repo.

## Precedence

Highest first: command flags, environment variables, the settings file (and the
keychain for the password), defaults.

## Settings

See [examples/config.json](../examples/config.json) for a full file.

| Key | Type | Default | What it does |
|---|---|---|---|
| `baseUrl` | URL | `https://192.168.1.1` | The router's address. |
| `account` | string | `default` | Which saved router password to use, when you manage more than one router. |
| `readOnly` | boolean | `false` | Refuse every command that changes the router. |
| `timeoutMs` | integer, up to 600000 | `30000` | How long to wait for each request. |
| `certFingerprint` | SHA-256 fingerprint | none | The router's certificate. `vzrouter login` records it, and `vzrouter trust` replaces it. It is public, not a secret. |
| `expect.<network>.name` | string | none | The name `doctor` expects for the `primary`, `guest` or `iot` network. |
| `expect.<network>.enabled` | boolean | none | `true` if `doctor` should expect that network to be on. |

The file never holds the router password.

### What doctor expects

`expect` tells `vzrouter doctor` what each Wi-Fi network should look like. For
example:

```json
{
  "expect": {
    "primary": { "name": "MyHome" },
    "guest": { "name": "MyHome Guest" },
    "iot": { "name": "MyHome IoT", "enabled": true }
  }
}
```

With this file, `doctor` reports a failure when the IoT network is called anything
other than "MyHome IoT", or is switched off. `doctor --repair` puts the guest and IoT
networks back. It never changes the main (`primary`) network: it reports the
difference, and you decide.

A network with no `expect` entry is listed but not judged.

Change a setting with a command, so you never edit or copy the file by hand:

```bash
vzrouter config set readOnly true
vzrouter config set expect.iot.name "MyHome IoT"
vzrouter config set expect.iot.enabled true
vzrouter config unset readOnly
```

## Validation

`vzrouter config show` checks the file and prints it. Every command that reads the
file checks it first, and stops with the reason if it is wrong. It stops on an
unknown key too: if `readonly` were ignored as a typo, commands would write when you
meant to block them. `vzrouter doctor` reports a bad file without stopping.

A missing file is fine. It means no settings.

## Read-only mode

The `--read-only` flag always turns it on. `VZROUTER_READ_ONLY` beats the settings
file in both directions, so `VZROUTER_READ_ONLY=0` lets one run write when the file
says `"readOnly": true`.

## Where the password is stored

`vzrouter login` tries the OS keychain first, and reads the password back to confirm it
was saved. When the keychain is closed, the password goes to `credentials.json` in the
same folder as the settings file. Only you can read that file on macOS and Linux. When
that file already exists and a new password goes to the keychain, the file is updated
too, so sessions that cannot reach the keychain do not keep using the old password.

| Variable | What it does |
|---|---|
| `VZROUTER_PASSWORD` | Use this password and store nothing. |
| `VZROUTER_CLI_CREDENTIALS_FILE` | Keep the credentials file somewhere else. |
| `VZROUTER_CLI_CREDENTIAL_STORE` | `file` always uses the file. `memory` keeps the password for one process only. |
