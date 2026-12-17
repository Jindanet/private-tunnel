'use strict';

const dns = require('node:dns').promises;
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const { randomUUID } = require('node:crypto');

const ORIGIN_HEADER = 'x-ptunnel-origin';
const originId = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ? value : null;

function probeOrigin(serverUrl, token, signal) {
  const url = new URL(serverUrl);
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.searchParams.set('pt_route_check', randomUUID());
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, {
      method: 'GET', agent: false, rejectUnauthorized: true, signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]),
      headers: { 'x-ptunnel-route-check': '1', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    }, (res) => {
      resolve(res.statusCode === 204 ? originId(res.headers[ORIGIN_HEADER]) : null);
      res.destroy();
    });
    req.on('error', reject);
    req.end();
  });
}

// Compare the address actually used for the upgrade with the whole DNS answer.
// Behind Cloudflare a fresh authenticated request identifies the origin instead.
function watchServerRoute(url, response, token, onChange) {
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const peer = response.socket.remoteAddress;
  const proxied = Boolean(response.headers['cf-ray']);
  const connectedOrigin = originId(response.headers[ORIGIN_HEADER]);
  if (net.isIP(hostname) || !net.isIP(peer) || (proxied && !connectedOrigin)) return;

  const address = new net.BlockList();
  address.addAddress(peer, net.isIP(peer) === 6 ? 'ipv6' : 'ipv4');
  const controller = new AbortController();
  let previousChange = null;
  let timer;

  function schedule() {
    timer = setTimeout(check, 120000 + Math.floor(Math.random() * 15000));
    timer.unref?.();
  }
  async function check() {
    let change = null;
    try {
      if (proxied) {
        const origin = await probeOrigin(url, token, controller.signal);
        if (origin && origin !== connectedOrigin) change = origin;
      } else {
        const answers = await dns.lookup(hostname, { all: true });
        if (answers.length && !answers.some(({ address: ip, family }) => address.check(ip, family === 6 ? 'ipv6' : 'ipv4'))) {
          change = 'dns';
        }
      }
    } catch {
      // An inconclusive lookup or failed probe breaks the confirmation streak.
    }
    if (controller.signal.aborted) return;
    if (change && change === previousChange) {
      onChange(proxied ? 'Cloudflare now routes new connections to a different tunnel server.' : 'The connected server IP is no longer in DNS.');
      return;
    }
    previousChange = change;
    schedule();
  }
  schedule();
  return () => { clearTimeout(timer); controller.abort(); };
}

module.exports = { watchServerRoute };
