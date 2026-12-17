# Command-line client

[Overview](../../README.md) · [Thai guide](../th/cli.md)

The standalone `ptunnel.js` needs only Node.js **22.12+**. Native CLI downloads expose the same commands; replace `node ptunnel.js` with the downloaded executable or `ptunnel` / `ptn` if installed on PATH.

`ptunnel` and `ptn` are two names for the same bundled client and saved profile. Install both from the checkout with `npm link --ignore-scripts`, then use either name from any folder:

```bash
ptn http 80
ptunnel http 80
ptn 80
ptn tcp 3389
ptn
```

Running either name without arguments opens the most recently saved tunnel, or first-time setup when no target is saved. After updating a previously linked checkout, run the link command once more to register the new `ptn` name. A native executable may also be named `ptunnel` or `ptn` (`.exe` on Windows); it uses the same CLI profile.

Interactive terminals at least 60 columns wide and 12 rows tall show the live dashboard: status, forwarding address, connection count and recent requests. Narrow Termux screens, redirected output and `--plain` use line-by-line logs. Public addresses remain complete in both modes. Ctrl+C stops sharing and restores the terminal cursor.

![Terminal dashboard with an example address](../images/terminal-dashboard.png)

The preview uses example requests and is captured from the CLI renderer on GitHub Actions. A more compact terminal keeps the same layout:

![Compact terminal dashboard with an example address](../images/terminal-compact.png)

On Windows CMD, the source folder includes `ptunnel.cmd` and `ptn.cmd`, so both names run through Node.js there without linking first. Without `ptunnel.cmd`, CMD can find the local `ptunnel.js` before the npm-linked command and invoke Windows Script Host. You can always use `node ptunnel.js http 80`, or explicitly call either `.cmd` launcher. This project is not a Python module.

```bash
node ptunnel.js
node ptunnel.js setup
node ptunnel.js http 3000
node ptunnel.js tcp 22
node ptunnel.js http 192.168.1.50:80
node ptunnel.js http localhost:3000 --domain apps.example.com
node ptunnel.js http 3000 --domain apps.example.com --subdomain my-app
node ptunnel.js http 3000 --domain demo.example.net --root
node ptunnel.js status
node ptunnel.js reset
node ptunnel.js --help
node ptunnel.js --version
```

With no arguments, the wizard sets up a new profile or resumes the last tunnel. `setup` changes saved configuration; afterward run the client to connect. `status` hides the key. `reset` clears the saved connection/target after installed boot jobs have been removed.

Targets can be a port, `host:port`, or a supported local HTTP URL. Bracket IPv6 addresses, for example `[::1]:3000`. The target must be reachable from the client machine. HTTP forwards plain HTTP locally; raw TCP preserves the service's bytes. There is no UDP or application-WebSocket passthrough.

`--domain` chooses an administrator-enabled publish domain. For HTTP, `--subdomain my-app` requests a custom name under that domain, such as `my-app.apps.example.com`. `--root` requests its exact hostname, which must explicitly allow root publishing. With neither flag, the server assigns a subdomain. Names are reserved to the authenticated key owner and stable tunnel profile, not just an arbitrary client-supplied ID. Changing a target can produce a different profile and address.

For unattended initial configuration:

```bash
node ptunnel.js init --server admin.example.com --token YOUR_ACCESS_KEY
```

Use interactive setup when avoiding a secret in shell history/process arguments. A hostname becomes `wss://<host>/_private-tunnel/ws`; use a full URL if the administrator changed the path. Plain `ws://` is accepted only for exact localhost/loopback development targets. Remote connections require WSS.

| Command / option | Purpose |
| --- | --- |
| `http <target>`, `tcp <target>` | Save the latest tunnel and start it |
| `--plain` | Line-oriented output suited to basic terminals |
| `--startup` | Install that target as a boot job using saved connection settings |
| `--startup --dry-run` | Preview the boot installation |
| `startup install [--dry-run]` | Install the most recently saved target |
| `startup status` | List installed jobs and their IDs |
| `startup start ID` / `stop ID` | Start now or stop until the next boot |
| `startup remove ID` / `remove all` | Remove persistent startup configuration |

The CLI keeps a plaintext access key in `~/.ptunnel`, with mode `0600` on Unix. `PTUNNEL_CONFIG_PATH` can select another profile file. Protect the file and its backups. The desktop stores its own profile and uses the OS keyring instead; it can read a legacy CLI profile without rewriting that source file.

Network loss triggers bounded retries with backoff and jitter. An interrupted request or TCP connection does not resume. Authentication rejection requires updating the key. Ctrl+C stops an interactive client; removing the boot job is necessary to prevent an installed service from starting again.

## Automatic connection checks

Run `ptunnel tcp 62019` or `ptunnel http 3000` as usual. The CLI, desktop and boot worker open a short, empty TCP connection to the local target before publishing or reconnecting. If it fails, the client waits two seconds between attempts. Start the app to continue, or stop sharing to cancel. Applications may log this empty connection. This check only tests whether the port accepts connections.

After a direct WSS tunnel is assigned, the client remembers the verified server address for five minutes in a private `.route` file beside its profile (in the worker state directory for boot jobs). If DNS fails or takes over two seconds, the client can reuse that address with the original hostname and full TLS checks. Only a successful direct connection using DNS or a matching DNS refresh renews the cache. It contains no access key. Cloudflare-proxied connections and explicit fallback settings skip the automatic cache.

For TCP, updated clients and gateways can test the actual listener from the client's network before forwarding traffic. This requires a direct public WSS peer, matching control and TCP hostnames, the same client source IP, and an assigned port in 30001–40000. The test sends no application data, takes at most 2.5 seconds at the gateway, and does not count as a visitor.

- **Reachable** means one TCP handshake reached that gateway from this network at setup. Other networks may have different access.
- **Failed** means the test could not be confirmed. Check the port, visitor policy, firewall, NAT and routing. The tunnel stays available.
- **Not checked** means the test was unavailable, for example on an older gateway or a private route. Verify from a separate network.

Reinstall existing boot jobs to pick up the updated client. A running tunnel cannot restore an interrupted TCP session or keep serving during a full gateway outage.

## Optional backup route to the same server

The CLI can reach a WSS hostname through a second IP, such as its [Tailscale address](https://tailscale.com/docs/reference/connection-types). Both machines need a working route. Allow the client to reach only the control port through the private network. The backup listener must enforce the same access rules and serve a trusted certificate for the original hostname on the same port and path. Keep the admin dashboard and unrelated TCP ports restricted.

After setup, replace the example IP with the server's actual address.

```bash
ptunnel init --fallback-ip 100.80.0.42
ptunnel tcp 62019
```

The client tries DNS first. A network failure, gateway timeout or stalled setup can trigger the alternate IP. Setup has a 15-second deadline. The hostname, TLS verification and access key stay the same. Certificate errors and HTTP 401, 403 or 429 never trigger a switch. A working backup connection stays up until it disconnects, then the client tries DNS again. Use `ptunnel status` to see the configured IP and `ptunnel init --fallback-ip off` to clear it. Reinstall existing boot jobs to refresh their copies. Changing the server URL requires entering a key again and clears the old backup IP.

This protects the client-to-gateway route. Visitors still need a reachable gateway and local app. Reserve a fixed TCP port for your key before using `--public-port`. An updated gateway can identify a previous listener for the same key and profile so a reconnect can wait for it to close. A full gateway outage requires a second gateway and public traffic failover.
