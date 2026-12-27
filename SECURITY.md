# Security policy

Report a vulnerability privately through
[GitHub's security advisory form](https://github.com/KirkPX/vzrouter-cli/security/advisories/new).
Do not open a public issue. Only the latest release is supported.

## How the CLI handles the router password

- `vzrouter login` checks the password against the router, then saves it to the OS
  keychain.
- Where the keychain is closed, such as over SSH on macOS, the password goes to a
  credentials file in the settings folder. On macOS and Linux only you can read
  that file (mode 600, in a folder with mode 700). On Windows it relies on your
  profile folder's permissions.
- `VZROUTER_PASSWORD` takes the password from the environment and stores nothing.
- The settings file never holds the password.
- Error messages and logs never show the password. If the router repeats it in a
  reply, the CLI replaces it with `****`.
- The sign-in page listens on `127.0.0.1` only, and accepts a password only with a
  one-time value that it issues itself.
- A new Wi-Fi password is typed at the terminal or piped in. It is never a command
  argument, where it would land in shell history. `vzrouter wifi` hides Wi-Fi
  passwords unless you pass `--show-password`.

## How the CLI knows it is talking to your router

The router's certificate is not signed by a public authority, so the usual checks
cannot vouch for it. Switching those checks off would let any machine on the network
pose as the router and collect the admin password.

So the CLI pins the certificate instead:

- `vzrouter login` reads the router's certificate and records its SHA-256 fingerprint
  in the settings file. The fingerprint is public. It is not a secret.
- Every later connection compares the router's certificate with that fingerprint
  **before a single byte of the request is sent**. If they differ, the CLI stops and
  sends nothing.
- A router that was reset or replaced gets a new certificate. `vzrouter trust` shows
  the new one, and records it only after you confirm.
- The CLI refuses to send the password over plain http, except to a test router on
  this computer (`127.0.0.1` or `localhost`).

The code is in `src/transport.ts`.

## What the CLI changes on the router

Only the commands that change something can change the router: `wifi set`,
`param set`, `doctor --repair` and `call` to an endpoint that is not a read. Each one
is refused in read-only mode, can be previewed with `--dry-run`, and asks first unless
you pass `--yes`.

`doctor --repair` never changes the main Wi-Fi network. It changes only the guest or
IoT network, and only back to the name or on/off state your settings expect.

The CLI saves the router session cookies and security token in the same store as
the password. Run `vzrouter logout` to end the router session and clear the saved credentials.
