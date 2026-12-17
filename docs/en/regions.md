# Optional regional gateways

[Standalone setup](server.md) · [ภาษาไทย](../th/regions.md)

**Pilot scope.** CLI and Desktop can reconnect through another gateway. Visitors may need a new public hostname or port. Active TCP streams close on disconnect. Keep existing fixed-name services on their original route. Each gateway keeps its own mapping database and logs.

## Setup

1. Give each server its own admin and publish names, for example `admin-a.example.com`, `a.example.com` and `*.a.example.com`. Use a separate connection hostname like `connect.example.com`, with a valid certificate for that name on every gateway. Add direct DNS-only A/AAAA answers for ready gateways only. Keep the existing admin and wildcard DNS records on their original machines.
2. Install Tailscale only on the trusted servers. On the primary, use [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) with an unused port, for example `tailscale serve --bg --https=8443 http://127.0.0.1:8083`. [Limit access](https://tailscale.com/docs/reference/syntax/grants) to the intended peers. Keep the loopback listener private and avoid Funnel. A trusted HTTPS reverse proxy on another private network also works.
3. After `npm ci --omit=dev`, run `npm run setup -- --primary` on a fresh primary. Enter the shared hostname and private HTTPS origin from Serve, e.g. `https://control.example.ts.net:8443`. Existing installations should back up data, set `REGION_HOST` and `REGION_SYNC_URL` in the existing environment and schedule a restart. Check certificate paths in `data/nginx.example.conf` or the dashboard template. Test with `nginx -t` before reloading. Start the service with `npm run server` or a supervisor.
4. Under **Settings → Regional servers → Add server**, enter a unique publish domain. Copy the secret shown once. On a fresh secondary run `npm run setup -- --join` and paste the code at the hidden prompt. Match the primary's `TCP_BIND_HOST` and `TCP_VISITOR_ALLOWLIST`. Use separate storage and SQLite files, per-client keys, transport v4 and `AUTO_FIREWALL=false`. Check TLS, firewalls and sync status before adding its IP to shared DNS. To retire a node, withdraw its IP, stop it, revoke its code and remove private network access.
5. Update clients. Enter `wss://connect.example.com/_private-tunnel/auto` and a desktop key in `ptunnel init` or Desktop. Reinstall boot profiles with the new settings. Run `ptunnel tcp 62019` or `ptunnel http 3000` as usual. Devices and older clients keep the original endpoint.

## Local tuning

The client races credential-free HTTPS checks on up to six DNS addresses and verifies the original TLS name on upgrade. The displayed time measures HTTPS readiness. `--domain` pins selection to a gateway's default publish name. Automatic routing handles fallback and cannot be combined with `--fallback-ip`.

| Setting | Default | Effect |
| --- | --- | --- |
| `REGION_TCP_ALLOWED_PORTS` | `off` | List preopened local ports such as `30001,31000-31020`. Must be within `TCP_ALLOWED_PORTS` and 30001–40000. |
| `REGION_PRIORITY` | `0` | 0, 1 and 2 add 0, 400 and 800 ms to the selection time. |
| `REGION_MIN_FREE_MIB` | `1024` | Sample local data and SQLite volumes every 15 seconds. Pause new regional admissions for low, unreadable or stale capacity over 45 seconds. |
| `REGION_MAX_TUNNELS` | `200` | Pause regional admissions at this many local WebSockets, from 1 to 200. Clients add 25 ms per full 10% of capacity in use to the probe time when choosing a gateway. |
| `REGION_SYNC_PORT` | `8083` | Primary loopback listener for Serve. |
| `REGION_MAX_STALE_SECONDS` | `300` | Secondary grace period since last good sync, from 15 to 3600 seconds. |

Check host and cloud firewalls, NAT and visitor restrictions separately. TCP requires a direct public WSS peer. The client tests the allocated port on that peer before going online. On failure it skips that IP for 30 seconds and retries. Test the published name from an actual visitor network too. Any key reserving a port outside the regional range, including 30000, is limited to the primary's original endpoint.

Secondaries refresh desktop verifiers and reservations every five seconds, in memory only. Revocation can lag until the next sync or grace expiry during an outage. Expiry or denied sync credentials clear keys and disconnect sessions. Restarted secondaries need a fresh sync. Trust each gateway with the same care as the primary since it handles live bearer credentials. Regional sync does not replicate databases or transfer live connections.
