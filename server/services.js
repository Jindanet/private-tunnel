'use strict';

const fs = require('node:fs');
const net = require('node:net');
const dgram = require('node:dgram');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { validServiceName } = require('../shared/protocol');
const { MAX_PACKET, sendPacket, receivePacket, packetBudget } = require('../shared/datagram');
const { createTcpVisitorFilter } = require('./tcp-access');

function parseServices(rows) {
  if (!Array.isArray(rows) || rows.length > 128) throw new Error('Expected an array of up to 128 services.');
  const services = new Map(), endpoints = new Set();
  const validKey = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
  for (const row of rows) {
    const { name, protocol, publishers, port, visitors, joiner } = row || {};
    if (!validServiceName(name) || services.has(name) || !['tcp','udp','peer-tcp','peer-udp'].includes(protocol)
      || !Array.isArray(publishers) || !publishers.length || publishers.length > 16 || !publishers.every(validKey)
      || new Set(publishers).size !== publishers.length) throw new Error('Invalid service name, protocol or publisher key IDs.');
    const service = { name, protocol, publishers, active: new Map() };
    if (protocol.startsWith('peer-')) {
      if (publishers.length !== 1 || !validKey(joiner) || publishers.includes(joiner) || port != null || visitors != null) {
        throw new Error('A private peer service needs one publisher, a separate joiner and no public port.');
      }
      service.joiner = joiner;
    } else {
      const endpoint = protocol + ':' + port;
      if (!Number.isInteger(port) || port < 1024 || port === 30000 || port > 65535 || endpoints.has(endpoint)
        || typeof visitors !== 'string' || !visitors.trim() || joiner != null) throw new Error('Use a unique nonprivileged service port and explicit visitor IPs/CIDRs.');
      if (protocol === 'udp' && /\/0\s*(?:,|$)/.test(visitors)) throw new Error('Use specific trusted networks for UDP visitors.');
      endpoints.add(endpoint);
      service.port = port;
      service.allow = createTcpVisitorFilter(visitors);
    }
    services.set(name, service);
  }
  return services;
}

function preferred(service) {
  for (const id of service.publishers) {
    const tunnel = service.active.get(id);
    if (tunnel?.ready && tunnel.ws.readyState === tunnel.ws.OPEN && tunnel.ws.tunnelMissedPongs < 2
      && !(tunnel.tcpConnections?.size >= 128)) return tunnel;
  }
}

function udpListener(service, host) {
  const socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
  const byVisitor = new Map(), byId = new Map();
  const receive = packetBudget(), send = packetBudget();
  function forget(flow) {
    clearTimeout(flow.timer);
    byVisitor.delete(flow.key);
    byId.delete(flow.id);
  }
  socket.on('message', (data, remote) => {
    if (data.length > MAX_PACKET || !receive() || !service.allow(remote.address)) return;
    const key = remote.address + ':' + remote.port;
    let flow = byVisitor.get(key);
    if (!flow) {
      const tunnel = preferred(service);
      if (!tunnel || byId.size >= 128) return;
      flow = { key, id: randomUUID(), remote, tunnel, credit: 0 };
      flow.timer = setTimeout(() => forget(flow), 30000);
      flow.timer.unref();
      byVisitor.set(key, flow);
      byId.set(flow.id, flow);
      tunnel.stats.connections++;
    }
    flow.timer.refresh();
    if (sendPacket(flow.tunnel.ws, flow.id, data)) {
      flow.tunnel.stats.bytesIn += data.length;
      // Bound reflection even when a sender spoofs an allowed source address.
      flow.credit = Math.min(64 * 1024, flow.credit + 3 * (data.length + 28));
    }
  });
  service.reply = (tunnel, data) => {
    if (!send() || socket.getSendQueueSize() >= 256 * 1024) return;
    receivePacket(data, (id, packet) => {
      const flow = byId.get(id);
      if (!flow || flow.tunnel !== tunnel || flow.credit < packet.length + 28) return;
      flow.credit -= packet.length + 28;
      socket.send(packet, flow.remote.port, flow.remote.address, () => {});
      tunnel.stats.bytesOut += packet.length;
    });
  };
  service.release = tunnel => {
    for (const flow of byId.values()) if (flow.tunnel === tunnel) forget(flow);
  };
  return socket;
}

async function startServices(file, manager) {
  const services = parseServices(JSON.parse(fs.readFileSync(file, 'utf8')));
  const host = manager.runtimeConfig.tcpBindHost;
  const listeners = [];
  const close = () => {
    for (const socket of listeners) {
      manager.tcpBindings.delete(socket);
      try { socket.close(); } catch {}
    }
  };
  try {
    for (const service of services.values()) {
      if (!service.port) continue;
      const tcp = service.protocol === 'tcp';
      if (tcp && (!manager.tcpPortRanges.some(([a,b]) => a <= service.port && service.port <= b)
        || manager.accessKeyStore.getTcpPortOwner(service.port))) throw new Error('Fixed TCP services require an unreserved TCP_ALLOWED_PORTS port.');
      const socket = tcp ? net.createServer({ allowHalfOpen:true }, client => {
        const tunnel = preferred(service);
        if (!tunnel || !service.allow(client.remoteAddress)) { client.destroy(); return; }
        manager._acceptTcpVisitor(tunnel, client);
      }) : udpListener(service, host);
      listeners.push(socket);
      if (tcp) {
        manager.tcpBindings.set(socket, { port:service.port, keyId:null });
        socket.listen({ host, port:service.port, exclusive:true });
      } else socket.bind({ address:host, port:service.port, exclusive:true });
      await once(socket, 'listening');
      socket.on('error', error => console.error('[Service]', service.name, error.code));
    }
    manager.services = services;
    manager.serviceTcpPorts = new Set([...services.values()].filter(s => s.protocol === 'tcp').map(s => s.port));
    return close;
  } catch (error) { close(); throw error; }
}

module.exports = { parseServices, startServices };
