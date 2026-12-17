'use strict';

const dgram = require('node:dgram');
const { isIPv6 } = require('node:net');
const { sendPacket, receivePacket, packetBudget } = require('../shared/datagram');

function localDatagrams(ws, host, port) {
  const flows = new Map();
  const receive = packetBudget(), send = packetBudget();
  ws.once('close', () => {
    for (const flow of flows.values()) flow.close();
  });
  function forward(id, packet) {
    let flow = flows.get(id);
    if (!flow) {
      if (flows.size >= 128) return;
      const socket = dgram.createSocket(isIPv6(host) ? 'udp6' : 'udp4');
      const close = () => {
        if (!flows.delete(id)) return;
        clearTimeout(flow.timer);
        try { socket.close(); } catch {}
      };
      flow = { socket, close, timer: setTimeout(close, 30000), pending: [] };
      flow.timer.unref();
      flows.set(id, flow);
      socket.on('error', close);
      socket.on('message', data => {
        if (flows.get(id) === flow && send()) sendPacket(ws, id, data);
      });
      socket.connect(port, host === 'localhost' ? '127.0.0.1' : host, () => {
        if (flows.get(id) !== flow) return;
        for (const data of flow.pending) socket.send(data);
        flow.pending = null;
      });
    }
    flow.timer.refresh();
    if (flow.pending) {
      if (flow.pending.length < 8) flow.pending.push(packet);
    } else if (flow.socket.getSendQueueSize() < 64 * 1024) flow.socket.send(packet);
  }
  return data => { if (receive()) receivePacket(data, forward); };
}

module.exports = { localDatagrams };
