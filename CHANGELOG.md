# Changelog

## 0.1.3

- Update the library that keeps your sign-in in the system keychain.

## 0.1.2

- Install and update with one line, with no Git and no build. See the README.
- Error messages hide sign-in tokens and keys, as well as a password inside an address.
- `vzrouter auth --login --api-key -` reads the password from standard input, so it stays out of shell history.

## 0.1.1

- A service that asks for a wait of more than a minute no longer makes the command sit silent. It stops
  and says the service is limiting requests.
- The README opens with real commands.

## 0.1.0

First release.

- `vzrouter login` signs in through the browser and stores the key in the OS keychain.
- `vzrouter doctor` checks the install, the settings file and the credential store.
- A settings file sets the base URL, the account, read-only mode and the request timeout.
- `vzrouter ipv6` shows whether IPv6 is on, and `vzrouter ipv6 on` or `off` switches it.
