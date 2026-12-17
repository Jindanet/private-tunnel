'use strict';

const http = require('node:http');
const https = require('node:https');
const { statfs } = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const { createAccessKeyStore } = require('./access-keys');
const { createAttemptLimiter, isLoopback } = require('./security');
const { parseTcpAllowedPorts } = require('./tcp-ports');

function domain(value) {
  if (typeof value !== 'string' || value.length > 253 || !value.includes('.') || /^\d+(\.\d+)+$/.test(value)
    || !value.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new Error('Enter a domain name without a wildcard, port or path.');
  }
  return value;
}

function regionConfig(env) {
  if (!env.REGION_HOST && !env.REGION_JOIN && !env.REGION_SYNC_URL) return null;
  if (env.REGION_JOIN && (env.REGION_HOST || env.REGION_SYNC_URL)) throw new Error('Use REGION_JOIN only on a secondary server.');
  const [host, origin, name, token, ...extra] = env.REGION_JOIN
    ? env.REGION_JOIN.split('|') : [env.REGION_HOST, env.REGION_SYNC_URL];
  if (env.REGION_JOIN) {
    if (extra.length || !/^ptk_[a-f0-9-]{36}_[\w-]{43}$/.test(token)) throw new Error('Invalid REGION_JOIN. Copy the entire code from the primary dashboard.');
    domain(name);
  }
  if (!URL.canParse(origin) || !origin.startsWith('https://') || new URL(origin).origin !== origin) {
    throw new Error('Use a private HTTPS origin for region sync, e.g. https://control.example.ts.net');
  }
  const port = Number(env.REGION_SYNC_PORT || 8083);
  const ttl = Number(env.REGION_MAX_STALE_SECONDS || 300);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid REGION_SYNC_PORT.');
  if (!Number.isInteger(ttl) || ttl < 15 || ttl > 3600) throw new Error('REGION_MAX_STALE_SECONDS must be 15–3600.');
  if (env.ALLOW_SHARED_TUNNEL_TOKEN === 'true' || env.REQUIRE_DATA_TRANSPORT_V4 === 'false') {
    throw new Error('Regions require per-client keys and data transport v4.');
  }
  if (env.AUTO_FIREWALL === 'true') throw new Error('Configure regional firewalls manually and set AUTO_FIREWALL=false.');
  const ports = env.REGION_TCP_ALLOWED_PORTS || 'off';
  const ranges = ports === 'off' ? [] : parseTcpAllowedPorts(ports);
  if (ranges.some(([lo, hi]) => lo < 30001 || hi > 40000)) throw new Error('Regional TCP checks support only 30001-40000.');
  const local = parseTcpAllowedPorts(env.TCP_ALLOWED_PORTS);
  if (!ranges.every(([lo, hi]) => local.some(([a, b]) => a <= lo && b >= hi))) {
    throw new Error('REGION_TCP_ALLOWED_PORTS must be a subset of TCP_ALLOWED_PORTS.');
  }
  const priority = Number(env.REGION_PRIORITY || 0);
  const minFree = Number(env.REGION_MIN_FREE_MIB || 1024);
  const limit = Number(env.REGION_MAX_TUNNELS || 200);
  if (![0, 1, 2].includes(priority)) throw new Error('REGION_PRIORITY must be 0, 1 or 2.');
  if (!Number.isSafeInteger(minFree) || minFree < 1) throw new Error('REGION_MIN_FREE_MIB must be a positive integer.');
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw new Error('REGION_MAX_TUNNELS must be 1–200.');
  return { host: domain(host), origin, name, token, port, ttl, ranges, priority, minFree, limit };
}

// Keep filesystem I/O off the handshake path. A stalled disk cannot keep advertising stale capacity.
function regionStorage(config, env, stat = statfs) {
  const data = path.resolve(env.DATA_DIR || path.join(__dirname, '..', 'data'));
  const sqlite = env.SQLITE_PATH || env.DB_PATH;
  const dirs = new Set([data]);
  if (sqlite && env.DB_PROVIDER !== 'mysql') dirs.add(path.dirname(path.resolve(sqlite)));
  let checkedAt = -Infinity, availableMiB, polling = false;
  async function check() {
    if (polling) return;
    polling = true;
    try {
      const stats = await Promise.all([...dirs].map(directory => stat(directory)));
      availableMiB = Math.min(...stats.map(s => Math.floor(s.bavail * s.bsize / 1048576)));
      checkedAt = performance.now();
    } catch {
      availableMiB = null;
    } finally { polling = false; }
  }
  return {
    check,
    ready: () => availableMiB >= config.minFree && performance.now() - checkedAt < 45000,
    status: () => ({ availableMiB, minFreeMiB: config.minFree, priority: config.priority, limit: config.limit,
      tcp: config.ranges.map(([a,b]) => a === b ? String(a) : a + '-' + b).join(', ') || 'off' }),
  };
}

function checkRegionalDomains(settings, config) {
  if (!config) return;
  const publish = domain(settings.publishDomains.find(entry => entry.allowSubdomain)?.domain || settings.publishDomains[0]?.domain);
  if (!settings.primaryDomain || config.host === settings.primaryDomain || settings.publishDomains.some(entry =>
    entry.domain === config.host || (entry.allowSubdomain && config.host.endsWith('.' + entry.domain)))
    || (config.name && config.name !== publish)) {
    throw new Error('Use a separate region hostname and the registered publish domain for this server.');
  }
}

function tcpPolicy(runtime) {
  const bind = runtime.tcpBindHost;
  return JSON.stringify([runtime.tcpVisitorAllowlist || '', isLoopback(bind) ? 'loopback' : bind || '']);
}

// Peer reports are informational. Never use a self-report to authorize a connection.
function reportedCapacity(header) {
  if (!header || header.length > 4096) return;
  try {
    const { accepting, availableMiB, minFreeMiB, tcp, priority, limit } = JSON.parse(header);
    if (typeof accepting !== 'boolean' || ![0,1,2].includes(priority) || !Number.isSafeInteger(limit)
      || (availableMiB !== null && !Number.isSafeInteger(availableMiB)) || !Number.isSafeInteger(minFreeMiB)
      || typeof tcp !== 'string' || !/^(?:off|[\d ,\-]+)$/.test(tcp)) return;
    return { accepting, availableMiB, minFreeMiB, tcp, priority, limit };
  } catch { return; }
}

// The registry listener is separate from every public HTTP and WebSocket route.
function createPublisher(config, runtime, keyOptions) {
  const peers = createAccessKeyStore({ filePath: path.join(keyOptions.dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'regions.json') });
  const seen = new Map();
  const limiter = createAttemptLimiter({ max: 120 });
  const localOnly = new Set();
  let etag, snapshot;
  const keys = createAccessKeyStore({ ...keyOptions, onRegistryChange(registry) {
    etag = '"' + randomUUID() + '"';
    localOnly.clear();
    for (const key of registry.keys) {
      if (!key.tcpPorts?.some(port => port < 30001 || port > 40000)) continue;
      // Keep mixed reservations occupied, but never share the verifier of a local-only key.
      localOnly.add(key.id);
      key.revokedAt = key.createdAt;
      key.tokenHash = '0'.repeat(64);
      key.name = 'Local reservation';
    }
    snapshot = JSON.stringify({ host: config.host, policy: tcpPolicy(runtime), registry });
  } });
  const server = http.createServer((req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (req.method !== 'GET' || req.url !== '/v1/keys') { res.writeHead(404).end(); return; }
    const peer = peers.authenticate(/^Bearer (.+)$/.exec(req.headers.authorization)?.[1]);
    if (!peer || peer.name !== req.headers['x-ptunnel-region']) {
      res.writeHead(limiter.take('invalid') ? 403 : 429).end(); return;
    }
    if (runtime.tunnelAuthenticationDisabled) { res.writeHead(503).end(); return; }
    seen.set(peer.id, { lastSync: new Date().toISOString(), capacity: reportedCapacity(req.headers['x-ptunnel-capacity']) });
    res.setHeader('ETag', etag);
    if (req.headers['if-none-match'] === etag) { res.writeHead(304).end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(snapshot);
  });
  return {
    keys, server,
    localOnly,
    start() { server.listen(config.port, '127.0.0.1'); },
    ready: () => !runtime.tunnelAuthenticationDisabled,
    status: () => ({ role: 'primary', peers: peers.list().filter(key => !key.revokedAt)
      .map(({ id, name }) => {
        const report = seen.get(id);
        return { id, name, lastSync: report?.lastSync || null,
          capacity: report && Date.now() - Date.parse(report.lastSync) <= 20000 ? report.capacity : undefined };
      }) }),
    async issue(name) {
      try { domain(name); } catch (error) { throw Object.assign(error, { code: 'EACCESSKEYINPUT' }); }
      if ([config.host, runtime.primaryDomain, ...runtime.publishDomains.map(entry => entry.domain)].includes(name)
        || peers.list().some(key => !key.revokedAt && key.name === name)) {
        throw Object.assign(new Error('This domain is already in use.'), { code: 'EACCESSKEYINPUT' });
      }
      const { token } = await peers.issue(name);
      return [config.host, config.origin, name, token].join('|');
    },
    revoke: id => peers.revoke(id),
  };
}

function pullRegistry(config, etag, signal, capacity) {
  return new Promise((resolve, reject) => {
    // Never follow redirects or forward the join token to a URL supplied by a response.
    const req = https.get(config.origin + '/v1/keys', {
      signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]), rejectUnauthorized: true,
      headers: { Authorization: 'Bearer ' + config.token, 'X-PTunnel-Region': config.name,
        ...(capacity && { 'X-PTunnel-Capacity': JSON.stringify(capacity) }), ...(etag && { 'If-None-Match': etag }) },
    }, async res => {
      try {
        if (res.statusCode !== 200) {
          res.destroy();
          resolve({ status: res.statusCode });
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of res) {
          size += chunk.length;
          if (size > 16 * 1024 * 1024) throw new Error('Region registry too large.');
          chunks.push(chunk);
        }
        resolve({ status: 200, etag: res.headers.etag, data: JSON.parse(Buffer.concat(chunks).toString()) });
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
  });
}

function createReplica(config, runtime, onChange, pull = pullRegistry) {
  const keys = createAccessKeyStore({ replica: true });
  const controller = new AbortController();
  let etag, lastSync, until = 0, deadline, timer, current, capacity, lastMiss = -Infinity;
  function expire() {
    clearTimeout(deadline);
    etag = undefined;
    until = 0;
    keys.replace({ version: 1, keys: [] });
    onChange(null);
  }
  async function sync() {
    const previous = etag;
    try {
      const result = await pull(config, previous, controller.signal, capacity?.());
      if (controller.signal.aborted) return;
      if (result.status === 401 || result.status === 403) { expire(); return; }
      if (result.status === 200) {
        const { host, policy, registry } = result.data;
        if (host !== config.host || policy !== tcpPolicy(runtime)) {
          expire();
          console.error('[Regions] Match REGION_HOST, TCP_BIND_HOST and TCP_VISITOR_ALLOWLIST to the primary.');
          return;
        }
        const invalid = keys.replace(registry);
        etag = result.etag;
        onChange(invalid);
      } else if (result.status !== 304 || !previous || previous !== etag) {
        throw new Error('Registry unavailable');
      }
      lastSync = new Date().toISOString();
      until = performance.now() + config.ttl * 1000;
      clearTimeout(deadline);
      deadline = setTimeout(expire, config.ttl * 1000);
      deadline.unref();
    } catch {
      if (!controller.signal.aborted) console.warn('[Regions] Sync failed. Check the private HTTPS route and region code.');
    }
  }
  function refresh() {
    if (!current && !controller.signal.aborted) current = sync().finally(() => { current = null; });
    return current;
  }
  const ready = () => !runtime.tunnelAuthenticationDisabled && performance.now() < until;
  return {
    keys, ready,
    status: () => ({ role: 'replica', lastSync, ready: ready() }),
    start(getCapacity) {
      capacity = getCapacity;
      timer = setInterval(refresh, 5000);
      timer.unref();
      return refresh();
    },
    // A newly issued key may arrive just before the next scheduled refresh.
    refreshOnMiss() {
      if (current || performance.now() - lastMiss < 1000) return current;
      lastMiss = performance.now();
      return refresh();
    },
    stop() { controller.abort(); clearInterval(timer); clearTimeout(deadline); },
  };
}

module.exports = { domain, regionConfig, checkRegionalDomains, createPublisher, createReplica, regionStorage };
