'use strict';

// A flow ID is opaque. No peer-supplied host or port is ever used as a reply destination.
const { uuidToBytes, bytesToUuid } = require('./protocol');
const MAX_PACKET = 1400;

function sendPacket(ws, id, data) {
  if (ws.readyState !== ws.OPEN || data.length > MAX_PACKET || ws.bufferedAmount > 256 * 1024) return false;
  try {
    ws.send(Buffer.concat([uuidToBytes(id), data]), { compress: false }, err => { if (err) ws.terminate(); });
    return true;
  } catch { return false; }
}

function receivePacket(data, receive) {
  if (Buffer.isBuffer(data) && data.length >= 16 && data.length <= MAX_PACKET + 16) {
    receive(bytesToUuid(data.subarray(0, 16)), data.subarray(16));
  }
}

function packetBudget() {
  let tokens = 256, last = performance.now();
  return () => {
    const now = performance.now();
    tokens = Math.min(256, tokens + (now - last) * 2);
    last = now;
    if (tokens < 1) return false;
    tokens--;
    return true;
  };
}

module.exports = { sendPacket, receivePacket, packetBudget, MAX_PACKET };
