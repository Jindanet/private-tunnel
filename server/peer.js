'use strict';

const dgram = require('node:dgram');
const net = require('node:net');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { packetBudget } = require('../shared/datagram');

const PEER_PROTOCOL = 'ptunnel-peer-v1';
const ipv4 = address => address?.replace(/^::ffff:/i, '');

// Authorize both endpoints on the gateway. Only QUIC ciphertext crosses the binary relay.
async function startPeerBroker(services, port, host) {
  const pending = new Map();
  let discovery;
  if (port !== 0) {
    if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 30000 || net.isIPv6(host)) {
      throw new Error('PEER_DISCOVERY_PORT needs an IPv4 listener on an unprivileged UDP port other than 30000.');
    }
    discovery = dgram.createSocket('udp4');
    discovery.on('message', (data, remote) => {
      if (data.length !== 24 || remote.port < 1024) return;
      const peer = pending.get(data.toString('base64'));
      if (!peer || peer.ip !== remote.address || Date.now() < peer.nextProbe) return;
      peer.nextProbe = Date.now() + 1000;
      const challenge = randomBytes(24);
      peer.challenge = challenge.toString('base64');
      peer.candidate = { ip: remote.address, port: remote.port };
      discovery.send(challenge, remote.port, remote.address, () => {});
    });
    discovery.bind({ address:host, port, exclusive:true });
    await once(discovery, 'listening');
    discovery.on('error', error => console.warn('[Peer] UDP discovery unavailable:', error.code));
  }

  function attach(ws, clientIp) {
    let peer, other, service, alive = true;
    const allow = packetBudget();
    const send = (dest, msg) => {
      if (dest.readyState === dest.OPEN) dest.send(JSON.stringify(msg));
    };
    const deadline = setTimeout(() => ws.terminate(), 8000);
    const timer = setInterval(() => {
      if (!alive || ws.readyState !== ws.OPEN) { ws.terminate(); return; }
      alive = false;
      ws.ping();
    }, 15000);
    ws.on('pong', () => { alive = true; });
    ws.on('error', () => ws.terminate());
    ws.once('close', () => {
      clearTimeout(deadline);
      clearInterval(timer);
      if (!peer) return;
      pending.delete(peer.cookie);
      if (service.active.get(peer.role) === peer) service.active.delete(peer.role);
      if (other?.ws.readyState === ws.OPEN) other.ws.close(1012, 'Peer disconnected');
    });
    ws.on('message', (data, binary) => {
      if (ws.readyState !== ws.OPEN) return;
      if (!allow()) return;
      if (binary) {
        if (other?.ws.readyState === ws.OPEN && data.length <= 1452 && other.ws.bufferedAmount < 256 * 1024) {
          other.ws.send(data, { binary:true, compress:false });
        }
        return;
      }
      let msg;
      try { if (data.length <= 4096) msg = JSON.parse(data); } catch {}
      if (!peer) {
        const role = msg?.role;
        service = services.get(msg?.service);
        const id = ws.tunnelPrincipal.id;
        if (!service?.joiner || !((role === 'share' && service.publishers[0] === id) || (role === 'join' && service.joiner === id))
          || typeof msg.cert !== 'string' || !/^[\w+/]{100,2000}={0,2}$/.test(msg.cert)) {
          ws.close(1008, 'Service access denied'); return;
        }
        if (service.active.has(role)) { ws.close(1013, 'Peer slot already connected'); return; }
        clearTimeout(deadline);
        peer = { role, ws, cert:msg.cert, ip:ipv4(clientIp), nextProbe:0,
          cookie:randomBytes(24).toString('base64'), pair:partner => { other = partner; } };
        service.active.set(role, peer);
        const direct = discovery && net.isIPv4(peer.ip);
        if (direct) pending.set(peer.cookie, peer);
        send(ws, { type:'ready', protocol:service.protocol, ...(direct && { port, cookie:peer.cookie }) });
        const partner = service.active.get(role === 'share' ? 'join' : 'share');
        if (partner) {
          peer.pair(partner);
          partner.pair(peer);
          for (const [to, from] of [[peer, partner], [partner, peer]]) {
            send(to.ws, { type:'paired', cert:from.cert });
            if (from.address) send(to.ws, { type:'candidate', ...from.address });
          }
        }
      } else if (msg?.type === 'proof' && peer.challenge && msg.challenge === peer.challenge) {
        // Only advertise an observed UDP address after its challenge comes back over authenticated WSS.
        peer.challenge = null;
        if (peer.address?.port !== peer.candidate.port) {
          peer.address = peer.candidate;
          if (other) send(other.ws, { type:'candidate', ...peer.address });
        }
      }
    });
  }
  return { attach, close: () => discovery?.close() };
}

module.exports = { startPeerBroker, PEER_PROTOCOL };
