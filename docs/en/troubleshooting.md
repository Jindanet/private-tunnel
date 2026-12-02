# Troubleshooting

[Overview](../../README.md) · [Thai guide](../th/troubleshooting.md)

| Symptom | Check |
| --- | --- |
| Client key rejected | Use an individual key issued by this server. Check rotation/revocation and device versus desktop type. Update the saved profile and installed boot snapshots. |
| WebSocket 404 / upgrade failed | Use the full administrator hostname and correct control path; confirm Nginx upgrade routing. A public application hostname is not the control endpoint. |
| Certificate or WSS failure | Check hostname, full certificate chain, CA trust, time, DNS and renewal. Remote plaintext is not a workaround. |
| A client stays on the old VPS after a DNS move | Desktop, CLI and Termux check the hostname in the saved server URL every 2–2¼ minutes. Two consecutive DNS answers must omit the connected IP. With Cloudflare proxying, update the client and both gateways so the client can confirm a new origin through the WebSocket path. The replacement needs to accept the same key. Reconnection closes active streams. In an active-active origin pool, two consecutive checks reaching the same other node also count as a move. |
| Public HTTP 502 | Start the actual local service, check the target port/host from the client, and verify the tunnel is connected now. |
| Public HTTP 504 | Check progress and `HTTP_IDLE_TIMEOUT_MS`; inactivity differs from total request duration. |
| Long response ends abruptly | Look for a client disconnect or inactivity. Once response headers were sent, failure closes the response rather than adding gateway error text to its body. |
| Custom name unavailable | Check administrator publishing policy, syntax, a live tunnel and an offline reservation belonging to another key. Rotation retains ownership; issuing a different key does not. |
| TCP works locally but not externally | Preopen the assigned allowed port in all firewalls/NAT, check DNS and test from another network. A declared port range does not prove reachability. |
| TCP port changes | Use the currently assigned `host:port`. Occupied or reserved ports are skipped on reconnect. |
| RDP/SSH disconnects after being left idle | Versions before 1.4.2 cut idle TCP streams after five minutes. Update server and client, reinstall startup runtime copies, and leave `TCP_IDLE_TIMEOUT_MS=0` unless a limit is intentional. This fixes that timeout mechanism; other disconnect causes still need logs. |
| Android stops sharing | Check battery/background permissions and Termux:Boot setup. Reconnect logic cannot restart a killed process by itself. |
| Startup shows stale / missing | Inspect the listed job/log paths, runtime location and OS service status. Reinstall after key or executable changes. Confirm the target service starts too. |
| Startup returns immediately after stopping | Update to 1.4.3+, then reinstall the boot snapshot. Windows Stop waits for the actual worker and blocks task retries until Start or the next boot. Use `startup remove ID` to uninstall. |
| Removing startup says `PrivateTunnel.exe` access denied | Use the new GUI to turn startup off again; the remover handles partial installs. If only unused runtime files remain locked, it reports cleanup pending and removes the startup job. See [startup recovery](startup.md). |
| Desktop cannot save/decrypt key | Restore/unlock the OS keyring, especially Secret Service/KWallet on Linux. Enter the key again if needed; plaintext fallback is intentionally rejected. |
| Changed `.env` but domains/password remain | Existing settings are stored in the database. Use administrator Settings; verify the selected DB/path before any reset. |
| Old binary despite new source | Compare `--version` with the release tag. Download the platform asset again and reinstall any staged boot runtime. A same-version source push skips release publishing. |

## Remote Desktop

For RDP, choose a TCP tunnel to the actual RDP port, normally 3389, and connect to the public TCP address shown by PrivateTunnel. UDP is an optional extra transport; the main RDP connection carries input and graphics over TCP. A TCP-only tunnel should work without a requirement to disable UDP globally. [Microsoft RDP transport specification](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-rdpemt/4d98f550-6b0d-4d5f-89f5-2ac8616246a2).

If local-IP RDP works but the tunnel drops, record the idle duration, whether PrivateTunnel reconnects at the same time, the current assigned port and relevant RDP events. A `0x1104` screenshot alone does not establish whether data transport, session configuration or another RDP component failed. Turning on startup while sharing replaces the interactive worker and interrupts existing sessions once.

For a boot tunnel, check the worker's version in `startup status` or the first `worker version=` line in its `service.log`. New logs include WebSocket close codes and TCP close reasons/byte counts; collect the lines at the disconnect time together with the server's `Tunnel closed` line. These distinguish a lost tunnel from a local TCP reset. The integration suite checks simultaneous binary traffic in both directions, an idle period spanning two heartbeat cycles, and intact traffic afterward; this is transport coverage, not a test of a real Windows RDP session.

In 1.4.5 I fixed a cancellation race reproduced by the Windows transport tests. A cancelled connection could lose its retained receive state while the peer still had data in flight. Both endpoints now advertise `tcpResetAck: true` with v4 negotiation. `tcp:close` cancels queued data, and `tcp:reset-ack` marks the ordered end of that connection's in-flight traffic. A locally cancelled record cannot retire before this acknowledgement. The record and credit limits remain bounded. Old peers keep the previous behavior, so update the server, client and installed boot worker together. Look for `tcp-reset-ack=on` in the worker log. This regression test does not establish that every RDP `0x1104` has the same cause.

Read the log on the machine running **PrivateTunnel client and sharing port 3389**. The computer running the Remote Desktop viewer is a different role. On Windows, this read-only command finds the latest boot worker log:

```powershell
Get-ChildItem "$env:ProgramData\PrivateTunnel\startup" -Recurse -File -Filter service.log -ErrorAction SilentlyContinue | Sort-Object LastWriteTime -Descending | Select-Object -First 1 | ForEach-Object { $_.FullName; Get-Content -LiteralPath $_.FullName -Tail 40 }
```

If several boot jobs exist, check that the file belongs to the affected target. A normal interactive GUI/CLI tunnel does not create this startup log. No output means no matching readable file was found; it does not confirm that the client is running. Never send `profile.json` or access keys.

| Log event | Meaning |
| --- | --- |
| `worker version=...` | Version of the installed worker copy, independent of the open GUI's version. |
| `Tunnel WebSocket closed (code 1006)` | The control/data connection ended without a received WebSocket Close frame. All TCP sessions on that tunnel end. This alone does not identify the server, proxy, network or client as the cause. |
| Client `TCP ID closed: remote reset` | The server sent cancellation for this TCP connection. Match its ID with the server log; it does not by itself prove an RDP protocol defect. |
| Server `[TCP] ... ID closed: ...` | The corresponding visitor-side close, error or configured timeout, with byte counts and duration. |
| `ECONNRESET` | That local TCP socket was reset. Check which endpoint logged it and the corresponding connection ID. |

Record the error time and timezone, then collect the matching lines from both sides. Old abnormal closes from earlier days do not explain a new screenshot. A short-lived negotiation connection may close even while the main RDP session works. [WebSocket close-code definition](https://www.rfc-editor.org/rfc/rfc6455.html#section-7.1.5).

## Device-specific checks

| Symptom | Check |
| --- | --- |
| No setup Wi-Fi | Watch Serial at 115200. Reset normally and press BOOT/FLASH within three seconds afterward; holding GPIO 0 during reset can start the ROM uploader. Adapt the pin for your board. |
| Setup network disappears | The portal expires after five minutes or restarts after saving. Reset to reopen it when no valid settings exist. |
| Waiting for clock | Allow SNTP/DNS or supply a reliable application clock before TLS. |
| TLS fails on ESP8266 | Check the real CA/chain/time and free heap, including the largest free block. The 512-byte protocol does not shrink core TLS buffers. Use a gateway if your sketch cannot fit. |
| 401 on public `/status` | Use username `device` plus the visitor password, or Bearer visitor token. The connection key is not accepted here. |
| 403 / 415 | Cross-origin requests are rejected. Server 1.4.0 required JSON writes; update to 1.4.1+ to forward text/form/binary bodies. A firmware callback may still reject formats itself. |
| Two login screens | Turn off Require visitor password for that device key when the firmware handles its own login. This applies immediately, without changing the board key. |
| 413 / 431 / 503 | Respect the 1024-byte body, 192-byte path, 64-byte content type and one-active-request limits. Retry later for 503. |
| 404 on a registered route | Paths match exactly, including query strings. The sketch's route must prepare a valid response; check response API return values. |
| Device stays offline after a VPS move | Verify the new server loaded the board's original active device key and publish rules. Check `lastError()` and proxy logs for 401/403. Firmware built with 0.1.2 retries after 5–5½ minutes. Versions 0.1.0 and 0.1.1 can stop after rejection and require `begin()` or a board restart once access is restored. |

When reporting a bug, include version/commit, OS or board/core, sanitized settings, status code and the smallest reproducer. Remove keys, visitor passwords, private hostnames and personal request paths. Do not post the key registry or raw EEPROM contents.
