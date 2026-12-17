'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const dns = require('node:dns').promises;
const http = require('node:http');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const { watchServerRoute, createRouteCache, lookupWithCache, isPublicPeer, createRegionRoute } = require('../client/server-route');
const TunnelClient = require('../client/tunnel-client');
const { WebSocketServer } = require('ws');
const { MSG } = require('../shared/protocol');

test('region selection favors the less loaded gateway and rejects an invalid load hint', async t => {
  const url = new URL('wss://connect.example.test/_private-tunnel/auto');
  const addresses = ['192.0.2.1', '192.0.2.2'];
  t.mock.method(require('node:dns'), 'lookup', (_host, _options, cb) => cb(null, addresses.map(address => ({ address, family:4 }))));
  let load = '90';
  t.mock.method(require('node:https'), 'request', (options, receive) => ({
    on() {},
    end() {
      options.lookup(null, null, (_error, ip) => receive({
        resume() {}, statusCode:204, headers: { 'x-ptunnel-region':'apps.example.test',
          'x-ptunnel-load':ip === addresses[0] ? load : '10' },
      }));
    },
  }));
  const choose = () => new Promise((resolve, reject) => createRegionRoute(url).lookup(url.hostname, {},
    (error, address) => error ? reject(error) : resolve(address)));
  assert.equal(await choose(), addresses[1]);
  load = '-50';
  assert.equal(await choose(), addresses[1]);
  load = undefined;
  assert.equal(await choose(), addresses[0]);
});

test('only public peers can receive an automated TCP check', () => {
  for (const ip of ['127.0.0.1','::1','::ffff:127.0.0.1','10.5.0.1','192.168.1.5','172.22.0.2',
    '100.80.0.42','169.254.169.254','fe80::1','fc00::2','192.0.2.1','2001:db8::42','not-an-ip']) {
    assert.equal(isPublicPeer(ip), false, ip);
  }
  assert.ok(isPublicPeer('1.1.1.1'));
  assert.ok(isPublicPeer('2606:4700:4700::1111'));
});

test('only DNS failures can use the last known WSS peer, within five minutes and on the same origin', async (t) => {
  const fs = require('node:fs');
  const path = require('node:path');
  const file = path.join(require('node:os').tmpdir(), 'ptunnel-' + randomUUID() + '.route');
  t.after(() => fs.rmSync(file, { force: true }));
  const url = new URL('wss://gateway.example.test:8443/custom?private=never-save');
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const cache = createRouteCache(url, file);
  assert.equal(cache.address(), undefined);
  assert.equal(createRouteCache(new URL('ws://localhost:8443')), undefined);
  assert.equal(createRouteCache(new URL('wss://[::1]')), undefined);
  cache.remember('192.0.2.12');
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /custom|never-save/);
  assert.equal(createRouteCache(new URL('wss://other.example.test:8443'), file).address(), undefined);
  assert.equal(createRouteCache(new URL('wss://gateway.example.test'), file).address(), undefined);
  const resumed = createRouteCache(url, file);
  let fallback = 0, code;
  t.mock.method(require('node:dns'), 'lookup', (_host, _options, done) => {
    if (code) done(Object.assign(new Error(code), { code }));
    else done(null, '192.0.2.13', 4);
  });
  const lookup = (options = {}) => new Promise((resolve, reject) => {
    lookupWithCache(resumed, () => fallback++)(url.hostname, options,
      (error, ...args) => error ? reject(error) : resolve(args));
  });
  assert.deepEqual(await lookup(), ['192.0.2.13', 4]);
  code = 'EACCES';
  await assert.rejects(lookup(), { code });
  code = 'ENOTFOUND';
  await assert.rejects(lookup({ family: 6 }), { code });
  assert.deepEqual(await lookup(), ['192.0.2.12', 4]);
  now += 299999;
  code = 'EAI_AGAIN';
  assert.deepEqual(await lookup({ all: true }), [[{ address: '192.0.2.12', family: 4 }]]);
  now++;
  await assert.rejects(lookup(), { code });
  assert.equal(fallback, 2);
  fs.writeFileSync(file, '{broken');
  assert.equal(createRouteCache(url, file).address(), undefined);
  cache.clear();
  assert.ok(!fs.existsSync(file));
});

function routeClock(t) {
  const nativeTimeout = global.setTimeout;
  let advance;
  t.mock.method(global, 'setTimeout', (callback, delay, ...args) => {
    const timer = nativeTimeout(callback, delay, ...args);
    if (delay >= 120000 && delay < 135000) {
      advance = () => { clearTimeout(timer); advance = null; return callback(); };
    }
    return timer;
  });
  return () => { assert.ok(advance); return advance(); };
}

test('a delayed DNS answer cannot start a second connection after the lookup deadline', (t) => {
  let timedOut, reply;
  const results = [];
  t.mock.method(global, 'setTimeout', callback => { timedOut = callback; });
  t.mock.method(require('node:dns'), 'lookup', (_host, _options, done) => { reply = done; });
  const cache = createRouteCache(new URL('wss://gateway.example.test'));
  cache.remember('192.0.2.1');
  lookupWithCache(cache, () => {})('gateway.example.test', {}, (...args) => results.push(args));
  timedOut();
  reply(null, '192.0.2.2', 4);
  assert.deepEqual(results, [[null, '192.0.2.1', 4]]);
});

test('direct DNS checks require two consecutive misses and preserve a listed peer in any address order', async (t) => {
  const tick = routeClock(t);
  const old = { address: '192.0.2.1', family: 4 };
  const next = { address: '192.0.2.2', family: 4 };
  let answers = [next, old];
  t.mock.method(dns, 'lookup', async (host, options) => {
    assert.equal(host, 'gateway.example.test');
    assert.equal(options.all, true);
    if (!answers) throw new Error('temporary DNS failure');
    return answers;
  });
  const changes = [];
  const stop = watchServerRoute(new URL('wss://gateway.example.test/ws'),
    { headers: {}, socket: { remoteAddress: '::ffff:192.0.2.1' } }, null, (message) => changes.push(message));
  t.after(stop);
  await tick();
  for (answers of [[next], null, [next], [], [next], [old, next], [next]]) await tick();
  assert.deepEqual(changes, []);
  await tick();
  assert.match(changes[0], /no longer in DNS/);
});

test('stopping during a DNS check prevents late reconnection and literal IPs need no monitor', async (t) => {
  const tick = routeClock(t);
  let complete;
  t.mock.method(dns, 'lookup', () => new Promise((resolve) => { complete = resolve; }));
  const response = { headers: {}, socket: { remoteAddress: '::1' } };
  assert.equal(watchServerRoute(new URL('ws://[::1]/ws'), response, null, assert.fail), undefined);
  const stop = watchServerRoute(new URL('ws://localhost/ws'), response, null, assert.fail);
  const pending = tick();
  stop();
  complete([{ family: 4, address: '127.0.0.1' }]);
  await pending;
  assert.throws(tick, /assert/iu);
});

test('fresh Cloudflare probes must reach the same other authenticated origin twice', async (t) => {
  const tick = routeClock(t);
  const original = randomUUID();
  const replacement = randomUUID();
  let served = original;
  const probes = [];
  const server = http.createServer((req, res) => {
    probes.push({ url: req.url, auth: req.headers.authorization, probe: req.headers['x-ptunnel-route-check'] });
    res.writeHead(served ? 204 : 401, served ? { 'X-PTunnel-Origin': served } : {});
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const changes = [];
  const stop = watchServerRoute(new URL('ws://localhost:' + server.address().port + '/custom/ws'),
    { socket: { remoteAddress: '127.0.0.1' }, headers: { 'cf-ray': 'edge', 'x-ptunnel-origin': original } },
    'test-key', (reason) => changes.push(reason));
  t.after(stop);
  for (served of [original, replacement, null, replacement, original, replacement, randomUUID(), replacement]) await tick();
  assert.deepEqual(changes, []);
  await tick();
  assert.match(changes[0], /Cloudflare/);
  assert.equal(new Set(probes.map((probe) => probe.url)).size, probes.length);
  assert.ok(probes.every((probe) => probe.auth === 'Bearer test-key' && probe.probe === '1' && probe.url.startsWith('/custom/ws?pt_route_check=')));
});

test('a healthy tunnel reconnects to the replacement origin while its public hostname stays the same', {timeout: 8000}, async (t) => {
  const tick = routeClock(t);
  const first = randomUUID();
  const replacement = randomUUID();
  let routedTo = first;
  const server = http.createServer((req, res) => {
    res.writeHead(204, { 'X-PTunnel-Origin': routedTo });
    res.end();
  });
  const wss = new WebSocketServer({ server });
  wss.on('headers', (headers) => headers.push('CF-Ray: local-test', 'X-PTunnel-Origin: ' + routedTo));
  wss.on('connection', (ws) => {
    const origin = routedTo;
    ws.once('message', () => ws.send(JSON.stringify({ type: MSG.TUNNEL_ASSIGNED, tunnelType: 'http', url: 'https://' + origin + '.example.test' })));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { EventEmitter } = require('node:events');
  const events = new EventEmitter();
  const client = new TunnelClient({ serverUrl: 'ws://localhost:' + server.address().port, localPort: 3000,
    onConnected: (info) => events.emit('online', info.url), onDisconnected: (info) => events.emit('offline', info.message) });
  t.after(async () => {
    client.disconnect();
    for (const ws of wss.clients) ws.terminate();
    await new Promise((resolve) => wss.close(resolve));
    await new Promise((resolve) => server.close(resolve));
  });
  const online = once(events, 'online');
  client.connect();
  assert.deepEqual(await online, ['https://' + first + '.example.test']);
  routedTo = replacement;
  await tick();
  assert.equal(client.connected, true);
  const offline = once(events, 'offline');
  const migrated = once(events, 'online');
  await tick();
  assert.match((await offline)[0], /different tunnel server/);
  assert.deepEqual(await migrated, ['https://' + replacement + '.example.test']);
});
