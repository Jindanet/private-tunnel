'use strict';

const dns = require('node:dns');
const fs = require('node:fs');
const net = require('node:net');
const http = require('node:http');
const https = require('node:https');
const { randomUUID } = require('node:crypto');
const { readJson, writePrivate } = require('./startup');

const ORIGIN_HEADER = 'x-ptunnel-origin';
const ROUTE_TTL = 5 * 60 * 1000;
const excluded = new net.BlockList();
for (const [network, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3]]) excluded.addSubnet(network, bits);
excluded.addSubnet('2001:db8::', 32, 'ipv6');

function isPublicPeer(ip) {
  if (net.isIPv4(ip)) return !excluded.check(ip);
  return net.isIPv6(ip) && /^[23]/.test(ip) && !excluded.check(ip, 'ipv6');
}

// Keep the dial address separate from credentials. A cached reconnect never renews itself.
function createRouteCache(url, filename) {
  if (url.protocol !== 'wss:' || net.isIP(url.hostname.replace(/^\[|\]$/g, ''))) return;
  let last;
  if (filename) {
    try { last = readJson(filename); } catch { /* A cache miss must not stop a tunnel. */ }
  }
  return {
    remember(address) {
      if (!net.isIP(address) || address.includes('%')) return;
      last = { origin: url.origin, address, savedAt: Date.now() };
      if (filename) {
        try { writePrivate(filename, JSON.stringify(last)); } catch { /* Read-only profile, use memory. */ }
      }
    },
    clear() {
      last = null;
      if (filename) {
        try { fs.unlinkSync(filename); } catch { /* Cache is optional. */ }
      }
    },
    address() {
      if (last?.origin !== url.origin || typeof last.address !== 'string' || !net.isIP(last.address)
        || last.address.includes('%') || !Number.isSafeInteger(last.savedAt)) return;
      const age = Date.now() - last.savedAt;
      if (age >= 0 && age < ROUTE_TTL) return last.address;
    },
  };
}

function lookupWithCache(cache, onFallback) {
  return (hostname, options, done) => {
    // A stalled OS resolver can outlast the WSS handshake deadline.
    const deadline = setTimeout(() => finish(Object.assign(new Error('DNS lookup timed out'), { code: 'ETIMEDOUT' })), 2000);
    let settled = false;
    function finish(error, result, family) {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      if (!error || !['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT'].includes(error.code)) return done(error, result, family);
      const address = cache.address();
      if (!address) return done(error);
      const version = net.isIP(address);
      if (options.family && options.family !== version) return done(error);
      onFallback();
      if (options.all) done(null, [{ address, family: version }]);
      else done(null, address, version);
    }
    dns.lookup(hostname, options, finish);
  };
}
const originId = (value) => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value) ? value : null;

// Race only addresses from the user's own WSS hostname. No credentials, redirects
// or publisher-supplied dial addresses. The winning address still needs valid TLS on upgrade.
function createRegionRoute(url, { cache, publishDomain, avoid, tunnelType, publicPort, blocked } = {}) {
  if (url.protocol !== 'wss:' || url.pathname !== '/_private-tunnel/auto') return;
  const controller = new AbortController();
  const route = { lookup, stop: () => controller.abort() };
  function probe({ address, family }) {
    const started = performance.now();
    return new Promise((resolve, reject) => {
      const req = https.request({
        hostname: url.hostname, port: url.port || 443, path: url.pathname, method: 'HEAD',
        headers: tunnelType === 'tcp' ? { 'X-PTunnel-TCP': publicPort || 'any' } : {},
        family, lookup: (_host, _opts, cb) => process.nextTick(cb, null, address, family),
        agent: false, rejectUnauthorized: true, signal: controller.signal,
      }, res => {
        res.resume();
        const name = res.headers['x-ptunnel-region'];
        if (res.statusCode !== 204 || res.headers['cf-ray'] || typeof name !== 'string'
          || name.length > 253 || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(name)
          || (publishDomain && name !== publishDomain)) return reject(res.statusCode);
        const priority = Number(res.headers['x-ptunnel-priority'] || 0);
        const load = Number(res.headers['x-ptunnel-load'] || 0);
        if (![0,1,2].includes(priority) || !Number.isInteger(load) || load < 0 || load > 100) return reject(503);
        const result = { address, family, name, ms: Math.round(performance.now() - started) };
        // Give preferred tiers a head start, without waiting on a dead machine.
        const delay = priority * 400 + load * 2.5 + (address === avoid?.address ? 1200 : 0);
        if (!delay) return resolve(result);
        const timer = setTimeout(resolve, delay, result);
        controller.signal.addEventListener('abort', () => { clearTimeout(timer); reject(503); }, { once: true });
      });
      req.on('error', reject);
      req.end();
    });
  }
  function lookup(hostname, options, done) {
    const resolve = lookupWithCache(cache || { address: () => undefined }, () => { route.cached = true; });
    resolve(hostname, { ...options, all: true }, async (error, answers) => {
      if (error || controller.signal.aborted) return done(error || new Error('Region lookup cancelled.'));
      const entries = [...new Map(answers.map(peer => [peer.address, peer])).values()]
        .filter(peer => !(blocked?.get(peer.address) > Date.now())).slice(0, 6);
      const timer = setTimeout(route.stop, 3500);
      try {
        route.selected = await Promise.any(entries.map(probe));
      } catch (err) {
        const limited = err.errors?.includes(429);
        const reason = tunnelType === 'tcp' ? 'No matching TCP region is ready. Check DNS, TLS, firewall and REGION_TCP_ALLOWED_PORTS.'
          : 'No matching region is ready. Check DNS, TLS and the publish domain.';
        return done(Object.assign(new Error(limited ? 'Regional checks rate limited.' : reason),
          { code: limited ? 'ERATELIMIT' : 'EHOSTUNREACH' }));
      } finally {
        clearTimeout(timer);
        route.stop();
      }
      const { address, family } = route.selected;
      if (options.all) done(null, [{ address, family }]);
      else done(null, address, family);
    });
  }
  return route;
}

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
function watchServerRoute(url, response, token, onChange, onConfirmed) {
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
        const answers = await dns.promises.lookup(hostname, { all: true });
        if (answers.some(({ address: ip, family }) => address.check(ip, family === 6 ? 'ipv6' : 'ipv4'))) {
          if (!controller.signal.aborted) onConfirmed?.(peer);
        } else if (answers.length) change = 'dns';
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

module.exports = { watchServerRoute, createRouteCache, lookupWithCache, isPublicPeer, createRegionRoute };
