# Named services • CLI preview

[ภาษาไทย](../th/services.md) · [Server setup](server.md) · [Regional routing](regions.md)

For everyday HTTP and TCP, keep using the existing commands. Named services are optional. Use the updated server and CLI from this checkout. The server needs Node.js only. Neither side needs Tailscale.

## Start on one gateway

1. In Admin Settings issue a Desktop / CLI key per participant. Use different keys for the two private roles. For a fixed public TCP port, select Dynamic for each publisher's TCP policy.
2. In the gateway checkout run `npm run service:add`. Pick a name, protocol and key numbers. For standby publishers enter multiple numbers in preferred order. The assistant writes only IDs and policy to the service file.
3. Add the printed `SERVICES_FILE` line to `.env` once. Restart the gateway during maintenance after changing the file. Existing tunnels reconnect. The assistant leaves firewall, DNS and existing environment settings alone.
4. Use `ptunnel init` on each participating client to save the gateway and its own key. Use the **same** `wss://admin.example.com/_private-tunnel/ws` URL. Named services require a single primary gateway. The regional `/auto` route and shared or device keys are unsupported.

## Private pair

Select `peer-tcp` for SSH or `peer-udp` for datagrams. Keep the optional `ptunnel-peer` executable beside a packaged CLI, with `.exe` on Windows. For a source checkout use Go 1.26+ and run `npm run build:peer` in the project root on each client. This puts the helper in `dist/` for `node ptunnel.js` and `npm link`. No Go installation is required to run a prebuilt pair.

```sh
# Machine with the SSH service
ptunnel share office 22
# Other machine
ptunnel join office 2222
ssh -p 2222 user@127.0.0.1
```

Each service admits one publisher and one joiner. The helper uses IPv4 loopback for both the target and the local listener. Other local processes can reach that listener. Keep application authentication enabled. No public application port opens on the gateway. Both clients need to stay running.

The gateway authenticates the keys and exchanges ephemeral certificates over WSS. The peers pin the exchanged certificates and use mutually authenticated QUIC. The relay forwards encrypted packets. The gateway is trusted for identity exchange. A compromised gateway could substitute certificates.

Relay works over WSS alone. To try a direct path, give the gateway a dedicated UDP port such as `PEER_DISCOVERY_PORT=41641`. Allow that single UDP port on the firewall and NAT at the same IPv4 address used for WSS. The peers exchange verified network addresses, revealing their IPs to each other. NAT or a proxy may prevent this. Set `0` or omit the setting for relay only.

If direct probes stop returning, packets switch to the relay after about 2–3 seconds. A healthy direct path can resume. A TCP stream can survive this change while the QUIC session and gateway authorization stay alive. Losing WSS, the gateway or either helper ends the session. Clients retry temporary failures. Applications must reconnect after session loss. Peer mode does not use the CLI's saved fallback IP or boot jobs.

## Fixed ports

```sh
ptunnel tcp 8080 --service docs
ptunnel udp 25565 --service game
```

Publishers run the same service name with their own key and local port. Visitors use the configured publish hostname and service port. The gateway chooses the first available publisher for each new TCP connection or UDP flow. Existing TCP streams stay on their original publisher and close if it dies. Publisher availability follows the tunnel connection and heartbeat. A local application can still fail independently. The fixed address depends on the gateway and DNS staying available.

Preopen only the required **protocol and port** in the host, cloud firewall and NAT. DNS must lead to the listener. `TCP_BIND_HOST` selects the binding interface for TCP, UDP and discovery. TCP also requires a free port in `TCP_ALLOWED_PORTS` and obeys `TCP_VISITOR_ALLOWLIST`. Named services exclude 30000. Check from a permitted external network. A successful local bind cannot verify external access.

Public services require explicit visitor IPs or CIDRs. The gateway can read forwarded payloads. Use application encryption and authentication. IP filtering alone cannot authenticate visitors or rule out forged UDP sources. Restrict UDP to trusted networks. UDP payload limits are 1400 bytes on the public WSS tunnel and 1100 bytes on private QUIC. Each supports 128 flows with 30 seconds of idle time. Oversized and excess packets are dropped. Public UDP caps reply traffic at three times received traffic per flow, including an estimated header cost. WSS can delay subsequent datagrams during packet loss.

## Advanced configuration

`SERVICES_FILE` points to a JSON array. Use the UUIDs of the Desktop / CLI keys. Never paste the full tokens into this file. The example uses placeholder IDs and a documentation-only visitor network.

```json
[
  { "name": "office", "protocol": "peer-tcp", "publishers": ["11111111-1111-4111-8111-111111111111"], "joiner": "22222222-2222-4222-8222-222222222222" },
  { "name": "game", "protocol": "udp", "port": 31002, "visitors": "192.0.2.0/24", "publishers": ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"] }
]
```

To remove a service, delete its entry and restart during maintenance. To revoke a key immediately use Admin Settings. Service rules apply to that service only. Ordinary tunnel permissions still apply separately.
