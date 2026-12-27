163 of 163 covered, 74 proven live

# Verizon router API coverage

Each row lists one POST endpoint under `/CRSP/` from the router admin page code
(`static/js/main.d3841b25.js`, software 4.1.x). Two parental control endpoints use
a rule ID in the path. Each path with an ID counts as one row. The sign-in
sequence also uses `GET /CreateXSRFToken`, which sits outside `/CRSP/`.

A covered row has a command and a passing test against a fake router. For reads
through `call`, the tests check the route, the request body where used, the
session headers, and the result. The live column records only requests verified
with `vzrouter`. Open reads use the recorded router certificate and can run
without a router session. Other router models can offer different settings.

The live read sweep tried all 78 read routes on a CHR30A-R. It got a usable
response on 71. Seven returned HTTP 404. The recorded live total also includes
the two sign-in requests proved in the earlier status check. A file download
counts when the router returned a non-empty file. An empty log and an idle
speed test count when the router returned their documented response.

For a change, add `--dry-run` to preview it. Add `--yes` to send it after
approval. The tests check that read-only mode, a dry run and a missing
confirmation each stop before contact with the router. They also check the
request and reply when confirmation is given. For routes that take JSON,
use the firmware's request fields. An identifier in angle brackets is part of
the request path. The network connection route uses 4 for LAN, 6 for coax and
7 for the internet connection.

| Endpoint | API use | Command | Tested with fakes | Proven live | Request or waiting batch |
|---|---|---|---|---|---|
| `/CRSP/addRoutingTable` | Change | `call addRoutingTable --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/checkForUpdates` | Change | `call checkForUpdates` | Yes | No | Firmware and restore |
| `/CRSP/clearBackhaulLogs` | Change | `call clearBackhaulLogs` | Yes | No | Router administration and logs |
| `/CRSP/clearInactiveDevice` | Change | `call clearInactiveDevice[/<mac>]` | Yes | No | Wi-Fi and local devices |
| `/CRSP/clearLogs` | Change | `call clearLogs --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/createAccessControlRules` | Change | `call createAccessControlRules --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createIpv6Pinhole` | Change | `call createIpv6Pinhole --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createNetWorkObjectRules` | Change | `call createNetWorkObjectRules --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createParentalControlRule` | Change | `call createParentalControlRule --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createPortforwardingRule` | Change | `call createPortforwardingRule --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createPortMappingRule` | Change | `call createPortMappingRule --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createPortTriggeringRule` | Change | `call createPortTriggeringRule --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createSchedulerRules` | Change | `call createSchedulerRules --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/createStaticConnection` | Change | `call createStaticConnection --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/createStaticNatRules` | Change | `call createStaticNatRules --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/debugInformation` | File read | `call debugInformation --out <file>` | Yes | Yes | Empty body. The router can take up to 90 seconds to make the download. |
| `/CRSP/deleteAccessControlRules` | Change | `call deleteAccessControlRules/<id>` | Yes | No | Access and firewall |
| `/CRSP/deleteAutoBackupFiles` | Change | `call deleteAutoBackupFiles` | Yes | No | Firmware and restore |
| `/CRSP/deleteDynamicDnsEntry` | Change | `call deleteDynamicDnsEntry --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/deleteIpv6Pinhole` | Change | `call deleteIpv6Pinhole/<id>` | Yes | No | Access and firewall |
| `/CRSP/deleteNetWorkObjectRules` | Change | `call deleteNetWorkObjectRules/<id>` | Yes | No | Access and firewall |
| `/CRSP/deleteParentalControlRule/<id>` | Change | `call deleteParentalControlRule/<id>` | Yes | No | Access and firewall |
| `/CRSP/deletePortforwardingRule` | Change | `call deletePortforwardingRule/<id>` | Yes | No | Access and firewall |
| `/CRSP/deletePortMappingRule` | Change | `call deletePortMappingRule/<id>` | Yes | No | Access and firewall |
| `/CRSP/deletePortTriggeringRule` | Change | `call deletePortTriggeringRule/<id>` | Yes | No | Access and firewall |
| `/CRSP/deleteSchedulerRules` | Change | `call deleteSchedulerRules/<id>` | Yes | No | Access and firewall |
| `/CRSP/deleteStaticNatRules` | Change | `call deleteStaticNatRules --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/downloadBackhaulLogs` | File read | `call downloadBackhaulLogs --data-file <file> --out <file>` | Yes | Yes | Use `{"deviceType":0}` for Fios or `{"deviceType":1}` for Wi-Fi backhaul. |
| `/CRSP/downloadLogs` | File read | `call downloadLogs --data 6 --out <file>` | Yes | Yes | Use `{"logType":"wifi"}` or the Wi-Fi menu number `6`. The CLI sends the log type as an object. |
| `/CRSP/exportManualSave` | File read | `call exportManualSave --out <file> [--backup-password]` | Yes | Yes | Default export proven live. Protected export reads a password from the terminal or standard input and passed fake tests. |
| `/CRSP/get5gSlicedDevices` | Read | `call get5gSlicedDevices` | Yes | No | HTTP 404 on this Fios router. Needs a model with 5G slicing. |
| `/CRSP/getAccessControlRules` | Read | `call getAccessControlRules` | Yes | Yes | Empty body. |
| `/CRSP/getActiveDeviceCount` | Read | `call getActiveDeviceCount` | Yes | Yes | Empty body. |
| `/CRSP/getARPTable` | Read | `call getARPTable` | Yes | Yes | Empty body. |
| `/CRSP/getAutoRefreshStatus` | Read | `call getAutoRefreshStatus` | Yes | Yes | Empty body. |
| `/CRSP/getBackhaulLogs` | Read | `call getBackhaulLogs --data-file <file>` | Yes | Yes | Fios accepted `{"deviceType":0}` and returned HTTP 204 for an empty log. |
| `/CRSP/getBandwidthData` | Read | `call getBandwidthData` | Yes | Yes | Empty body. |
| `/CRSP/getBroadbandIpStatus` | Read | `call getBroadbandIpStatus --data-file <file>` | Yes | Yes | Empty body or `{ip}`. |
| `/CRSP/getCellularPingCount` | Read | `call getCellularPingCount` | Yes | No | HTTP 404 on this Fios router. Needs a cellular gateway. |
| `/CRSP/getCellularSignalData` | Read | `call getCellularSignalData` | Yes | No | HTTP 404 on this Fios router. Needs a cellular gateway. |
| `/CRSP/getChannelAnalysisData` | Read | `call getChannelAnalysisData` | Yes | Yes | Empty body. |
| `/CRSP/getChannelChanges` | Read | `call getChannelChanges` | Yes | Yes | Empty body. |
| `/CRSP/getCOAXStats` | Read | `call getCOAXStats` | Yes | Yes | Empty body. |
| `/CRSP/getCwmpSettings` | Read | `call getCwmpSettings` | Yes | Yes | Empty body. |
| `/CRSP/getDateAndTime` | Read | `call getDateAndTime` | Yes | Yes | Empty body. |
| `/CRSP/getDeviceDetails` | Read | `devices`, `doctor`, `call getDeviceDetails` | Yes | Yes | Device list and connection state. |
| `/CRSP/getDeviceRole` | Read | `call getDeviceRole` | Yes | Yes | Empty body. |
| `/CRSP/getDMZConfig` | Read | `call getDMZConfig` | Yes | Yes | Empty body. |
| `/CRSP/getDNSServer` | Read | `call getDNSServer` | Yes | Yes | Empty body. |
| `/CRSP/getDynamicDNS` | Read | `call getDynamicDNS` | Yes | Yes | Empty body. |
| `/CRSP/getExtenderPairStatus` | Read | `call getExtenderPairStatus` | Yes | No | HTTP 404 on this Fios router. Needs a topology and firmware that offer extender pairing. |
| `/CRSP/getExtenderStatus` | Read | `call getExtenderStatus` | Yes | No | HTTP 404 on this Fios router. The admin page uses this route on an extender. |
| `/CRSP/getFirewallLogFilters` | Read | `call getFirewallLogFilters` | Yes | Yes | Empty body. |
| `/CRSP/getFirmwareUpgradeStatus` | Read | `call getFirmwareUpgradeStatus --data-file <file>` | Yes | Yes | `{kind}`. The admin page uses 0 when it checks the router firmware upgrade. |
| `/CRSP/getHNPBanner` | Read | `call getHNPBanner` | Yes | Yes | Empty body. |
| `/CRSP/getHomePageDetails` | Read | `status`, `call getHomePageDetails` | Yes | Yes | Router status, Wi-Fi summary and devices. |
| `/CRSP/getIpv6AddressPrefixStatus` | Read | `call getIpv6AddressPrefixStatus` | Yes | Yes | Empty body. |
| `/CRSP/getIpv6Configuration` | Read | `ipv6`, `call getIpv6Configuration` | Yes | Yes | Empty body. |
| `/CRSP/getIpv6ConnectionList` | Read | `call getIpv6ConnectionList` | Yes | Yes | Empty body. |
| `/CRSP/getIPv6Pinhole` | Read | `call getIPv6Pinhole` | Yes | Yes | Empty body. |
| `/CRSP/getLogs` | Read | `logs <type> --start <time> --end <time>`, `call getLogs --data-file <file>` | Yes | Yes | `logType`, `limit`, `offset`, string `requestId`, `startDateTime`, `endDateTime`. HTTP 204 means no entries. |
| `/CRSP/getNDPTable` | Read | `call getNDPTable` | Yes | Yes | Empty body. |
| `/CRSP/getNetworkConnections` | Read | `call getNetworkConnections` | Yes | Yes | Empty body. |
| `/CRSP/getNetworkConnections/4` | Read | `call getNetworkConnections/4` | Yes | Yes | Reads the LAN connection. |
| `/CRSP/getNetworkObjectRules` | Read | `call getNetworkObjectRules` | Yes | Yes | Empty body. |
| `/CRSP/getNodeSpeedTestHistory` | Read | `call getNodeSpeedTestHistory` | Yes | Yes | Empty body. |
| `/CRSP/getNodeSpeedTestResult` | Read | `call getNodeSpeedTestResult` | Yes | Yes | HTTP 405 means the test has not started. A router failure appears as an error. |
| `/CRSP/getParentalControlRule` | Read | `call getParentalControlRule` | Yes | Yes | Empty body. |
| `/CRSP/getPortConfig` | Read | `call getPortConfig` | Yes | Yes | Empty body. |
| `/CRSP/getPortforwardingRule` | Read | `call getPortforwardingRule` | Yes | Yes | Empty body. |
| `/CRSP/getPortMappingRule` | Read | `call getPortMappingRule` | Yes | Yes | Empty body. |
| `/CRSP/getPortTriggeringRule` | Read | `call getPortTriggeringRule` | Yes | Yes | Empty body. |
| `/CRSP/getQSWLaunchHistory` | Read | `call getQSWLaunchHistory` | Yes | Yes | Empty body. |
| `/CRSP/getRadioSettings` | Read | `call getRadioSettings` | Yes | Yes | Empty body. |
| `/CRSP/getRouterDetails` | Read | `status`, `doctor`, `call getRouterDetails` | Yes | Yes | Model, firmware, uptime and link state. |
| `/CRSP/getRoutingTable` | Read | `call getRoutingTable` | Yes | Yes | Empty body. |
| `/CRSP/getSaveRestoreInfo` | Read | `call getSaveRestoreInfo` | Yes | Yes | Empty body. |
| `/CRSP/getScanSettings` | Read | `call getScanSettings` | Yes | Yes | Empty body. |
| `/CRSP/getSchedulerRules` | Read | `call getSchedulerRules` | Yes | Yes | Empty body. |
| `/CRSP/getSecurityGeneral` | Read | `call getSecurityGeneral` | Yes | Yes | Empty body. |
| `/CRSP/getSpeedTestMode` | Read | `call getSpeedTestMode` | Yes | Yes | Empty body. |
| `/CRSP/getSSHStatus` | Read | `call getSSHStatus` | Yes | Yes | Empty body. |
| `/CRSP/getStaticNatRules` | Read | `call getStaticNatRules` | Yes | Yes | Empty body. |
| `/CRSP/getSystemSettings` | Read | `call getSystemSettings` | Yes | Yes | Empty body. |
| `/CRSP/getUpdateCheckStatus` | Read | `call getUpdateCheckStatus` | Yes | No | HTTP 404 on this firmware. The update-check action remains in the firmware batch. |
| `/CRSP/getUpnpConfig` | Read | `call getUpnpConfig` | Yes | Yes | Empty body. |
| `/CRSP/getVendorClassTable` | Read | `call getVendorClassTable --data-file <file>` | Yes | Yes | Empty body or `{isConnList}` with optional `filterGuestDevices` or `isIpv4AddressDistribution`. |
| `/CRSP/getVerizonDevices` | Read | `call getVerizonDevices` | Yes | Yes | Empty body. |
| `/CRSP/getWarnPromptStatus` | Read | `call getWarnPromptStatus` | Yes | Yes | Empty body. |
| `/CRSP/getWifiDetailsByNetworkType` | Read | `wifi <network>`, `doctor`, `call getWifiDetailsByNetworkType --data-file <file>` | Yes | Yes | `{networkType}` · 0 primary, 1 guest, 2 IoT. |
| `/CRSP/getWifiStatus` | Read | `call getWifiStatus` | Yes | No | HTTP 404 on this firmware. `getWifiDetailsByNetworkType` returned Wi-Fi details live. |
| `/CRSP/getWpsSettings` | Read | `call getWpsSettings` | Yes | Yes | Empty body. |
| `/CRSP/importManualSave` | Change | `call importManualSave --upload <file> [--backup-password]` | Yes | No | Firmware and restore |
| `/CRSP/logout` | Session | `logout` | Yes | No | Ends and clears the saved session. |
| `/CRSP/open/getCurrentProfileMode` | Open read | `call open/getCurrentProfileMode` | Yes | Yes | Empty body. |
| `/CRSP/open/getLoginMetadata` | Open read | `call open/getLoginMetadata` | Yes | Yes | Empty body. |
| `/CRSP/open/getLoginToken` | Session | `login` (automatic) | Yes | Yes | Starts the admin sign-in sequence. |
| `/CRSP/open/getModelName` | Open read | `call open/getModelName` | Yes | Yes | Empty body. |
| `/CRSP/open/isDeviceAlive` | Open read | `call open/isDeviceAlive` | Yes | Yes | Empty body. |
| `/CRSP/open/login` | Session | `login` (automatic) | Yes | Yes | Saves the router session. |
| `/CRSP/performChannelScan` | Change | `call performChannelScan` | Yes | No | Wi-Fi and local devices |
| `/CRSP/pollDateAndTimeSettings` | Read | `call pollDateAndTimeSettings --data-file <file>` | Yes | Yes | Checks the submitted `timeZone` and `isAutoOn` values. The admin page can also send `time` and `ntpServerList`. |
| `/CRSP/pollRadioSettings` | Read | `call pollRadioSettings --data-file <file>` | Yes | Yes | `{settingsUpdateList}` with each radio's `alias` and `enabled` values. |
| `/CRSP/pollScanStatus` | Read | `call pollScanStatus` | Yes | Yes | Empty body. |
| `/CRSP/pollUpnpConfig` | Read | `call pollUpnpConfig --data-file <file>` | Yes | Yes | `{enabled, autoCleanEnabled}`. |
| `/CRSP/pollWifiDetails` | Read | `call pollWifiDetails --data-file <file>` | Yes | Yes | `{networkType, wifiInfoList}` with each radio's `radioAlias` and `radioEnabled` values. |
| `/CRSP/releaseOrRenewIpv6DhcpLease` | Change | `call releaseOrRenewIpv6DhcpLease --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/restoreAutoSave` | Change | `call restoreAutoSave --data-file <file>` | Yes | No | Firmware and restore |
| `/CRSP/restoreManualSave` | Change | `call restoreManualSave --data-file <file>` | Yes | No | Firmware and restore |
| `/CRSP/saveLogs` | Change | `call saveLogs --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/sessionAuthValid` | Read | `call sessionAuthValid` | Yes | Yes | Checks the current session. |
| `/CRSP/set5gSlicedDevices` | Change | `call set5gSlicedDevices --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/setCwmpSettings` | Change | `call setCwmpSettings --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/setDeviceRole` | Change | `call setDeviceRole --data-file <file>` | Yes | No | Wi-Fi and local devices |
| `/CRSP/setSSHStatus` | Change | `call setSSHStatus --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/showMigrationLogs` | Read | `call showMigrationLogs` | Yes | Yes | Empty body. |
| `/CRSP/startIPPing` | Change | `call startIPPing --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/startNodeSpeedTest` | Change | `call startNodeSpeedTest --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/tr181/deleteTR181object` | Change | `call tr181/deleteTR181object --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/tr181/getParameterValues` | Read | `param get <name>`, `call tr181/getParameterValues --data-file <file>` | Yes | Yes | `{parameters, reportFormat: "NameValuePair"}`. |
| `/CRSP/tr181/updateParameterValues` | Change | `param set <name=value>`, `call tr181/updateParameterValues --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/updateAccessControlRules` | Change | `call updateAccessControlRules --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateAutoSave` | Change | `call updateAutoSave --data-file <file>` | Yes | No | Firmware and restore |
| `/CRSP/updateCellularPingCount` | Change | `call updateCellularPingCount --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateCwmpStatus` | Change | `call updateCwmpStatus --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/updateDateAndTime` | Change | `call updateDateAndTime --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/updateDeviceDetails` | Change | `call updateDeviceDetails/<id> --data-file <file>` | Yes | No | Wi-Fi and local devices |
| `/CRSP/updateDMZConfig` | Change | `call updateDMZConfig --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateDNSServer` | Change | `call updateDNSServer --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateDynamicDNS` | Change | `call updateDynamicDNS --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateFirewallLogFilters` | Change | `call updateFirewallLogFilters --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateIpv6Configuration` | Change | `call updateIpv6Configuration --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateIPv6Pinhole` | Change | `call updateIPv6Pinhole/<id> --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateLanIpv6Config` | Change | `ipv6 on`, `ipv6 off`, `call updateLanIpv6Config --data-file <file>` | Yes | Yes | Internet, addressing and routing |
| `/CRSP/updateManualSave` | Change | `call updateManualSave --data-file <file>` | Yes | No | Firmware and restore |
| `/CRSP/updateNetworkConnections` | Change | `call updateNetworkConnections/<connection> --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateNetworkConnections/4` | Change | `call updateNetworkConnections/4 --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateNetWorkObjectRules` | Change | `call updateNetWorkObjectRules/<id> --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateParentalControlRule/<id>` | Change | `call updateParentalControlRule/<id> --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updatePassword` | Change | `call updatePassword --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/updatePortforwardingRule` | Change | `call updatePortforwardingRule/<id> --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updatePortMappingRule` | Change | `call updatePortMappingRule/<id> --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updatePortServices` | Change | `call updatePortServices --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updatePortTriggeringRule` | Change | `call updatePortTriggeringRule/<id> --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateQSWStatus` | Change | `call updateQSWStatus --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/updateRadioSettings` | Change | `call updateRadioSettings --data-file <file>` | Yes | No | Wi-Fi and local devices |
| `/CRSP/updateRouterDetails` | Change | `call updateRouterDetails --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/updateRoutingTable` | Change | `call updateRoutingTable/<id> --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateScanSettings` | Change | `call updateScanSettings --data-file <file>` | Yes | No | Wi-Fi and local devices |
| `/CRSP/updateSchedulerRules` | Change | `call updateSchedulerRules/<id> --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateSecurityGeneral` | Change | `call updateSecurityGeneral --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateStaticConnection` | Change | `call updateStaticConnection/<id> --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateStaticNatRules` | Change | `call updateStaticNatRules --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateSystemSettings` | Change | `call updateSystemSettings --data-file <file>` | Yes | No | Router administration and logs |
| `/CRSP/updateUpnpConfig` | Change | `call updateUpnpConfig --data-file <file>` | Yes | No | Access and firewall |
| `/CRSP/updateWanIpv6Config` | Change | `call updateWanIpv6Config --data-file <file>` | Yes | No | Internet, addressing and routing |
| `/CRSP/updateWifiDetailsByNetworkType` | Change | `wifi set <network>`, `doctor --repair`, `call updateWifiDetailsByNetworkType --data-file <file>` | Yes | No | Wi-Fi and local devices |
| `/CRSP/updateWpsSettings` | Change | `call updateWpsSettings --data-file <file>` | Yes | No | Wi-Fi and local devices |
| `/CRSP/upgradeFirmware` | Change | `call upgradeFirmware --upload <file>` | Yes | No | Firmware and restore |
| `/CRSP/upgradeFirmwareWithFota` | Change | `call upgradeFirmwareWithFota --upload <file>` | Yes | No | Firmware and restore |
| `/CRSP/upgradeFirmwareWithUrl` | Change | `call upgradeFirmwareWithUrl --data-file <file>` | Yes | No | Firmware and restore |
| `/CRSP/upgradeModemFirmware` | Change | `call upgradeModemFirmware --upload <file>` | Yes | No | Firmware and restore |
| `/CRSP/uploadContainerFile` | Change | `call uploadContainerFile --upload <file>` | Yes | No | Firmware and restore |

## Waiting for Kirk

Each change row names one of these five batches. All have passed fake tests.
Say yes to a batch to review the exact requests for live proof. Say no to keep
that batch waiting. Signing out also has fake proof. Live sign-out would end
the current admin session.

| Batch | Yes-or-no decision |
|---|---|
| Wi-Fi and local devices | Review changes to network names, radios, device details, Wi-Fi pairing and channel scans? These can disconnect devices or interrupt Wi-Fi. |
| Access and firewall | Review changes to firewall and parental rules, schedules, port forwarding and automatic port access? These change what can reach devices and when. |
| Internet, addressing and routing | Review changes to DNS, addresses and routes, and active connection tests? These can interrupt the internet connection or use its bandwidth. |
| Firmware and restore | Review update checks, upgrades, imports and restores? An upgrade or restore can restart the router or replace its settings. |
| Router administration and logs | Review changes to the admin password, management access, clock, logs and raw settings? These can change who can administer the router or remove records used for diagnosis. |
