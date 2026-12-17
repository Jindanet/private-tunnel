'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { MSG, FRAME_TCP_DATA, encodeDataFrame } = require('../shared/protocol');

function timers() {
  const intervals = new Set();
  const timeouts = new Set();
  const make = (collection, callback, delay) => {
    const handle = { callback, delay, unref() { return this; } };
    collection.add(handle);
    return handle;
  };
  return {
    intervals, timeouts,
    setInterval: (callback, delay) => make(intervals, callback, delay),
    clearInterval: (handle) => intervals.delete(handle),
    setTimeout: (callback, delay) => make(timeouts, callback, delay),
    clearTimeout: (handle) => timeouts.delete(handle),
    tick() { for (const handle of [...intervals]) handle.callback(); },
    fire(handle) { if (timeouts.delete(handle)) handle.callback(); },
  };
}

class Socket extends EventEmitter {
  static CONNECTING = 0;
  static OPEN = 1;
  constructor(url, options) {
    super();
    this.url = url;
    this.options = options;
    this.OPEN = Socket.OPEN;
    this.readyState = Socket.CONNECTING;
    this.bufferedAmount = 0;
    this.sent = [];
    this.terminations = 0;
  }
  open() { this.readyState = this.OPEN; this.emit('open'); }
  send(payload) { this.sent.push(JSON.parse(payload)); }
  control(message) { this.emit('message', Buffer.from(JSON.stringify(message)), false); }
  close(code = 1000) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit('close', code);
  }
  terminate() { this.terminations++; this.close(); }
}

function managerFixture() {
  const time = timers();
  const filename = path.resolve(__dirname, '../server/tunnel-manager.js');
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const db = {
    getClientMapping: async () => null, getClientMappingByAssignedHost: async () => null,
    isSubdomainTaken: async () => false, saveMapping: async () => {}, touchClient: async () => {},
    logRequest: async () => {},
  };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, Buffer,
    require(name) {
      if (name === './db') return db;
      if (name === './firewall') return { openPort() {}, closePort() {} };
      return localRequire(name);
    },
    setInterval: time.setInterval, clearInterval: time.clearInterval,
    setTimeout: time.setTimeout, clearTimeout: time.clearTimeout,
    process: { env: { REQUEST_LOGGING: 'false' } }, console: { log() {}, error() {} },
  }, { filename });
  const manager = new module.exports({
    publishDomains: [{ domain: 'apps.example.test', allowRoot: true, allowSubdomain: true }],
  });
  const connect = () => {
    const ws = new Socket();
    ws.open();
    manager.handleNewClient(ws, '127.0.0.1');
    return ws;
  };
  return { time, manager, connect };
}

test('a peer missing two heartbeat replies is terminated before a third ping', () => {
  const f = managerFixture();
  const ws = f.connect();
  assert.equal([...f.time.intervals][0].delay, 30000);
  f.time.tick();
  assert.equal(ws.sent.filter((message) => message.type === MSG.PING).length, 1);
  assert.equal(ws.readyState, ws.OPEN);
  f.time.tick();
  assert.equal(ws.sent.filter((message) => message.type === MSG.PING).length, 2);
  assert.equal(ws.readyState, ws.OPEN, 'Allow the second reply interval to elapse');
  f.time.tick();
  assert.equal(ws.terminations, 1);
  assert.equal(ws.sent.filter((message) => message.type === MSG.PING).length, 2);
  assert.equal(f.time.intervals.size, 0);
  f.time.tick();
  assert.equal(ws.terminations, 1);
});

test('PONG keeps its peer alive without extending an unresponsive sibling connection', () => {
  const f = managerFixture();
  const healthy = f.connect();
  const silent = f.connect();
  for (let round = 0; round < 6; round++) {
    f.time.tick();
    healthy.control({ type: MSG.PONG });
  }
  assert.equal(healthy.readyState, healthy.OPEN);
  assert.equal(healthy.terminations, 0);
  assert.equal(silent.terminations, 1);
  assert.equal(f.time.intervals.size, 1);
  healthy.close();
  assert.equal(f.time.intervals.size, 0);
});

test('a delayed second-round PONG resets the missed-reply allowance', () => {
  const f = managerFixture();
  const ws = f.connect();
  for (let cycle = 0; cycle < 3; cycle++) {
    f.time.tick();
    f.time.tick();
    assert.equal(ws.terminations, 0);
    ws.control({ type: MSG.PONG });
  }
  f.time.tick();
  assert.equal(ws.terminations, 0);
  ws.close();
  assert.equal(f.time.intervals.size, 0);
});

test('heartbeat eviction releases an assigned HTTP host through normal socket teardown', async () => {
  const f = managerFixture();
  const ws = f.connect();
  ws.control({ type: MSG.TUNNEL_OPEN, protocolVersion: 1, tunnelType: 'http' });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.manager.tunnels.size, 1);
  assert.equal(f.manager.httpHosts.size, 1);
  f.time.tick();
  f.time.tick();
  f.time.tick();
  assert.equal(ws.terminations, 1);
  assert.equal(f.manager.tunnels.size, 0);
  assert.equal(f.manager.httpHosts.size, 0);
  assert.equal(f.time.intervals.size, 0);
});

function clientFixture(random = 0.5, netOverride = null, options = {}) {
  const time = timers();
  const filename = path.resolve(__dirname, '../client/tunnel-client.js');
  const localRequire = createRequire(filename);
  const module = { exports: {} };
  const math = Object.create(Math);
  math.random = () => random;
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module, Buffer, URL, Math: math, process,
    require(name) {
      if (name === 'ws') return Socket;
      if (name === 'node:net' && netOverride) return netOverride;
      if (name === 'node:os') return { hostname: () => 'test', platform: () => 'test', release: () => 'test', arch: () => 'test' };
      return localRequire(name);
    },
    setTimeout: time.setTimeout, clearTimeout: time.clearTimeout,
    console: { log() {}, error() {} },
  }, { filename });
  const errors = [];
  const client = new module.exports({
    serverUrl: 'ws://127.0.0.1:8080', localPort: 3000,
    ...options,
    onError: (error) => errors.push(error),
  });
  return { time, client, errors };
}

test('waiting for the local app never publishes early and stop cancels both pending and in-flight checks', () => {
  const attempts = [], waiting = [];
  const fixture = () => clientFixture(0.5, { createConnection() {
    const sock = Object.assign(new EventEmitter(), {
      setTimeout(ms, callback) { this.timeout = callback; }, destroy() { this.destroyed = true; },
    });
    attempts.push(sock);
    return sock;
  } }, { onWaiting: (...args) => waiting.push(args) });
  const { client, time } = fixture();
  client.connect();
  client.connect();
  assert.equal(attempts.length, 1);
  attempts[0].emit('error', Object.assign(new Error(), { code: 'ECONNREFUSED' }));
  assert.equal(client.ws, null);
  assert.deepEqual(waiting, [['localhost:3000', 'ECONNREFUSED']]);
  time.fire(client.reconnectTimer);
  attempts[1].timeout();
  assert.equal(waiting.length, 1, 'do not spam users during an outage');
  time.fire(client.reconnectTimer);
  attempts[2].emit('connect');
  assert.ok(attempts[2].destroyed);
  assert.ok(client.ws);
  client.disconnect();
  for (const pending of [true, false]) {
    const f = fixture();
    f.client.connect();
    const check = attempts.at(-1);
    if (pending) check.timeout();
    f.client.disconnect();
    check.emit('connect');
    assert.equal(f.client.ws, null);
    assert.equal(f.time.timeouts.size, 0);
    assert.ok(check.destroyed);
  }
});

test('a TCP reachability check can only dial the authenticated gateway once before assignment', () => {
  const calls = [], online = [];
  const { client } = clientFixture(0.5, { createConnection(options) {
    calls.push({ ...options });
    return Object.assign(new EventEmitter(), { setTimeout() {}, destroy() { this.destroyed = true; } });
  } }, { serverUrl: 'wss://gateway.example.test', tunnelType: 'tcp', publicPort: 30001,
    onConnected: info => online.push(info) });
  client.connect();
  const ws = client.ws;
  ws.emit('upgrade', { headers: {}, socket: { authorized: true, remoteAddress: '8.8.8.8' } });
  ws.open();
  assert.equal(ws.sent[0].tcpProbe, true);
  const check = { type: MSG.TCP_PROBE, publicHost: 'gateway.example.test', tcpPort: 30001 };
  for (const invalid of [{ publicHost: 'other.test' }, { tcpPort: 30002 }, { tcpPort: 22 }, { tcpPort: '30001' }]) {
    ws.control({ ...check, ...invalid });
  }
  assert.equal(calls.length, 0);
  ws.control(check);
  ws.control(check);
  ws.probe.emit('connect');
  ws.control({ ...check, type: MSG.TUNNEL_ASSIGNED, tunnelType: 'tcp', tcpPortReserved: true, tcpProbeSeen: true });
  ws.control(check);
  assert.deepEqual(calls, [{ host: '8.8.8.8', port: 30001 }]);
  assert.equal(online[0].tcpCheck, 'passed');
  assert.equal(client.tcpSockets.size, 0);
  assert.ok(ws.probe.destroyed);
  client.disconnect();
});

test('only a verified and assigned direct WSS route is saved, and revocation removes it', () => {
  for (const [authorized, proxy, expected] of [[false, false, false], [true, true, false], [true, false, true]]) {
    const { client } = clientFixture(0.5, null, { serverUrl: 'wss://gateway.example.test' });
    client.connect();
    const ws = client.ws;
    ws.emit('upgrade', { headers: proxy ? { 'cf-ray': 'test' } : {}, socket: { authorized, remoteAddress: '192.0.2.5' } });
    ws.open();
    assert.equal(client.routeCache.address(), undefined);
    ws.control({ type: MSG.TUNNEL_ASSIGNED, tunnelType: 'http' });
    assert.equal(client.routeCache.address(), expected ? '192.0.2.5' : undefined);
    ws.close(4001);
    assert.equal(client.routeCache.address(), undefined);
  }
});

test('a healthy local TCP stream survives ten virtual idle minutes and accepts subsequent bytes', () => {
  let time, stream;
  const f = clientFixture(0.5, { createConnection() {
    stream = new EventEmitter();stream.destroyed = false;stream.written = [];
    stream.setNoDelay = () => {};
    stream.setKeepAlive = (enabled, delay) => { stream.keepalive = { enabled, delay }; };
    stream.setTimeout = (ms, callback) => { if (ms) time.setTimeout(callback, ms); };
    stream.write = (data) => { stream.written.push(Buffer.from(data));return true; };
    stream.destroy = () => { stream.destroyed = true;stream.emit('close', false); };
    return stream;
  } });
  time = f.time;
  const ws = f.client.ws = new Socket();ws.open();
  const id = 'b0000000-0000-4000-8000-000000000001';
  f.client._handleTcpConnect(id);
  for (const timer of [...time.timeouts]) if (timer.delay <= 600000) time.fire(timer);
  assert.equal(stream.destroyed, false, 'Idle expiry must not terminate RDP/SSH at five minutes');
  assert.deepEqual(stream.keepalive, { enabled: true, delay: 30000 });
  const payload = Buffer.from([0, 255, 3, 0, 20, 1]);
  f.client._handleBinaryFrame(encodeDataFrame(FRAME_TCP_DATA, id, payload));
  assert.deepEqual(Buffer.concat(stream.written), payload);
  f.client._clearTcpSockets();
});

test('a refused local TCP connection reports one failed attempt with the configured target', () => {
  const stream = Object.assign(new EventEmitter(), { setNoDelay() {}, setKeepAlive() {} });
  const requests = [];
  const { client } = clientFixture(0.5, { createConnection: () => stream }, {
    localHost: '::1', onRequest: (info) => requests.push(info),
  });
  client.ws = new Socket();
  client.ws.open();
  client._handleTcpConnect('b0000000-0000-4000-8000-000000000002');
  stream.emit('error', Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }));
  stream.emit('close', true);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].error, 'ECONNREFUSED');
  assert.match(requests[0].path, /\[::1\]:3000/);
  assert.equal(client.tcpSockets.size, 0);
  client.disconnect();
});

test('a v4-only client rejects explicit and implicit selection of v1 as a terminal setup error', () => {
  for (const selection of [{ dataTransportVersion: 1 }, {}]) {
    const { client, errors, time } = clientFixture(0.5, null, { dataTransportVersions: [4] });
    client.connect();
    client.ws.open();
    client.ws.control({ type: MSG.TUNNEL_ASSIGNED, ...selection });
    assert.equal(client.dataTransportSelected, false);
    assert.equal(client.shouldReconnect, false);
    assert.equal(errors.length, 1);
    assert.equal(errors[0].code, 'ETUNNELSETUP');
    assert.equal(time.timeouts.size, 0);
  }
});

test('setup has one absolute deadline even with pings, and cannot forward early traffic', () => {
  const { client, time } = clientFixture(0.5, null, { tunnelType: 'tcp' });
  client._handleTcpConnect = () => assert.fail('unassigned traffic reached the local port');
  client.connect();
  const ws = client.ws;
  const deadline = ws.setupTimer;
  assert.equal(deadline.delay, 15000);
  ws.open();
  ws.control({ type: MSG.PING });
  ws.control({ type: MSG.TCP_CONNECT, connId: 'b0000000-0000-4000-8000-000000000003' });
  assert.equal(ws.sent.at(-1).type, MSG.PONG);
  assert.equal(client.connected, false);
  time.fire(deadline);
  assert.equal(ws.terminations, 1);
  assert.ok(client.reconnectTimer);
  client.disconnect();
  assert.equal(time.timeouts.size, 0);
});

test('a network fault retries the same WSS hostname over the alternate IP and recovers on primary', async () => {
  for (const [fallbackIp, family] of [['100.80.0.42', 4], ['fd00::42', 6]]) {
    const { client, time } = clientFixture(0.5, null, {
      serverUrl: 'wss://gateway.example.test:8443/custom', token: 'test-key', fallbackIp,
    });
    client.connect();
    const primary = client.ws;
    assert.equal(primary.options.lookup, undefined);
    primary.emit('error', Object.assign(new Error('DNS unavailable'), { code: 'ENOTFOUND' }));
    primary.close(1006);
    time.fire(client.reconnectTimer);
    const backup = client.ws;
    assert.equal(backup.url.href, primary.url.href);
    assert.equal(backup.options.headers.Authorization, 'Bearer test-key');
    assert.equal(backup.options.rejectUnauthorized, true);
    assert.equal(backup.options.family, family);
    const result = await new Promise((resolve) => backup.options.lookup(backup.url.hostname, { family }, (...args) => resolve(args)));
    assert.deepEqual(result, [null, fallbackIp, family]);
    backup.open();
    backup.control({ type: MSG.TUNNEL_ASSIGNED, tunnelType: 'http' });
    assert.equal(client.connected, true);
    assert.equal(time.timeouts.has(backup.setupTimer), false);
    backup.close(1006);
    time.fire(client.reconnectTimer);
    assert.equal(client.ws.options.lookup, undefined);
    client.disconnect();
    assert.equal(time.timeouts.size, 0);
  }
});

test('only a reconnect can wait for a stale reserved listener, with a bounded retry count on the working route', () => {
  const options = { serverUrl: 'gateway.example.test', fallbackIp: '100.80.0.42', tunnelType: 'tcp', publicPort: 30001 };
  const assigned = { type: MSG.TUNNEL_ASSIGNED, tunnelType: 'tcp', tcpPort: 30001,
    tcpPortReserved: true, url: 'gateway.example.test:30001' };
  const busy = { type: MSG.TUNNEL_ERROR, code: 'ETUNNELBUSY', message: 'Reserved port busy' };
  const { client, time, errors } = clientFixture(0.5, null, options);
  client.connect();
  client.ws.open();
  client.ws.control(assigned);
  client.ws.close(1006);
  for (let i = 0; i < 2; i++) {
    time.fire(client.reconnectTimer);
    assert.equal(client.useFallback, true);
    client.ws.open();
    client.ws.control(busy);
    assert.ok(client.reconnectTimer);
  }
  time.fire(client.reconnectTimer);
  client.ws.open();
  client.ws.control(assigned);
  assert.equal(client.connected, true);
  assert.equal(client.reconnectAttempts, 0);
  assert.equal(errors.length, 0);
  client.ws.close(1006);
  for (let i = 0; i < 11; i++) {
    time.fire(client.reconnectTimer);
    client.ws.open();
    client.ws.control(busy);
  }
  assert.equal(errors[0].code, 'ETUNNELSETUP');
  assert.equal(time.timeouts.size, 0);
  const first = clientFixture(0.5, null, options);
  first.client.connect();
  first.client.ws.open();
  first.client.ws.control(busy);
  assert.equal(first.client.shouldReconnect, false);
});

test('certificate errors and access or rate limit rejections never select the alternate route', () => {
  for (const error of [Object.assign(new Error('bad cert'), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }),
    ...[401, 403, 429].map((code) => new Error('Unexpected server response: ' + code))]) {
    const { client, time } = clientFixture(0.5, null, { serverUrl: 'gateway.example.test', fallbackIp: '100.80.0.42' });
    client.connect();
    client.ws.emit('error', error);
    client.ws.close(1006);
    assert.equal(client.useFallback, false);
    if (/401|403/.test(error.message)) {
      assert.equal(error.code, 'EUNAUTHORIZED');
      assert.equal(time.timeouts.size, 0);
    } else if (error.message.endsWith('429')) assert.ok(client.reconnectTimer.delay >= 60000);
    client.disconnect();
  }
});

test('a silent server is terminated locally and retried, while heartbeat refresh and disconnect clear the watchdog', () => {
  const f = clientFixture();
  f.client.connect();
  const ws = f.client.ws;
  ws.open();
  ws.control({ type: MSG.TUNNEL_ASSIGNED, tunnelType: 'http' });
  const original = f.client.serverSilenceTimer;
  assert.equal(original.delay, 90000);
  ws.control({ type: MSG.PING });
  assert.equal(f.time.timeouts.has(original), false);
  const refreshed = f.client.serverSilenceTimer;
  assert.notEqual(refreshed, original);
  assert.equal(ws.sent.at(-1).type, MSG.PONG);
  f.time.fire(refreshed);
  assert.equal(ws.terminations, 1);
  assert.ok(f.client.reconnectTimer, 'A local termination schedules reconnect without a remote close packet');
  f.client.disconnect();
  assert.equal(f.time.timeouts.size, 0);
});

test('reconnect delays have jitter within half to full exponential caps, including the maximum', () => {
  const firstDelays = [];
  for (const random of [0, 0.5, 0.999999]) {
    const f = clientFixture(random);
    f.client.connect = () => {};
    for (const attempt of [0, 1, 4, 5, 30]) {
      f.client.reconnectAttempts = attempt;
      f.client._reconnect();
      assert.equal(f.time.timeouts.size, 1);
      const timer = [...f.time.timeouts][0];
      const cap = Math.min(1000 * 2 ** attempt, 30000);
      assert.ok(timer.delay >= cap / 2, `Delay ${timer.delay} must remain above half of ${cap}`);
      assert.ok(timer.delay <= cap, `Delay ${timer.delay} must remain below ${cap}`);
      if (attempt === 0) firstDelays.push(timer.delay);
      f.time.fire(timer);
    }
    f.client.disconnect();
  }
  assert.equal(new Set(firstDelays).size, 3, 'Different random samples must spread reconnect attempts');
});

test('reconnect keeps one pending retry and disconnect cancels it', () => {
  const f = clientFixture();
  let connections = 0;
  f.client.connect = () => { connections++; };
  f.client._reconnect();
  const timer = [...f.time.timeouts][0];
  const attemptCount = f.client.reconnectAttempts;
  f.client._reconnect();
  assert.equal(f.time.timeouts.size, 1);
  assert.equal(f.client.reconnectAttempts, attemptCount);
  f.time.fire(timer);
  assert.equal(connections, 1);
  f.client._reconnect();
  const cancelled = [...f.time.timeouts][0];
  f.client.disconnect();
  assert.equal(f.time.timeouts.size, 0);
  cancelled.callback(); // A callback already queued when disconnect occurred stays harmless.
  assert.equal(connections, 1);
});

test('a WebSocket open does not reset backoff before successful tunnel assignment', () => {
  const f = clientFixture();
  f.client.reconnectAttempts = 4;
  f.client.connect();
  f.client.ws.open();
  assert.equal(f.client.reconnectAttempts, 4);
  f.client.ws.control({ type: MSG.TUNNEL_ASSIGNED, tunnelType: 'http', url: 'https://stream.example.test', subdomain: 'stream' });
  assert.equal(f.client.reconnectAttempts, 0);
  f.client.disconnect();
  assert.equal(f.time.timeouts.size, 0);
});

test('auth revocation, HTTP 401 and terminal setup errors still suppress reconnection', () => {
  for (const cause of ['revocation', 'HTTP 401', 'setup']) {
    const f = clientFixture();
    f.client.connect();
    f.client.ws.open();
    if (cause === 'revocation') f.client.ws.close(4001);
    else if (cause === 'HTTP 401') {
      f.client.ws.emit('error', new Error('Unexpected server response: 401'));
      f.client.ws.close();
    } else f.client.ws.control({ type: MSG.TUNNEL_ERROR, message: 'Host unavailable' });
    assert.equal(f.client.shouldReconnect, false);
    assert.equal(f.time.timeouts.size, 0);
    assert.equal(f.errors.length, 1);
  }
});
