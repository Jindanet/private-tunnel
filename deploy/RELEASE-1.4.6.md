# PrivateTunnel 1.4.6

### Moving to a new VPS

Desktop, CLI and Termux clients now check for a change in the server IP or Cloudflare origin. Two consecutive checks must agree before the client reconnects. Update both the server and the clients for Cloudflare origin detection. Reinstall boot jobs to update their saved client copies.

Before changing DNS, verify the new VPS has loaded the original active device keys from `DATA_DIR/client-keys.json`, accepts the same publish domains and serves a TLS chain the devices trust.

### ESP32 and ESP8266

Import `PrivateTunnelDevice-v1.4.6-arduino.zip` in Arduino IDE to use library **0.1.2**. Build and upload your sketch to update a board. After HTTP 401/403 the library waits 5–5½ minutes before authenticating again. It also renews an idle connection through its hostname after 15–15½ minutes by default, so devices can follow an origin change while the old VPS is still online. Each renewal briefly interrupts availability. Set `config.routeRefreshMinutes` before `begin()` to adjust the interval or set it to 0 to disable periodic renewal.

### TCP ports and administrator actions

New keys default to dynamic allocation. Administrators can reserve a count or choose exact port numbers from the configured pool. A reservation stays with the key while its client is offline. The dashboard now requires typed confirmation before rotating or revoking a key, releasing reserved ports or applying other disruptive changes.

The standalone client was rebuilt with `ws` 8.23.1. The release includes the source, Arduino library, unsigned Windows desktop app, native CLI binaries and SHA-256 checksums.
