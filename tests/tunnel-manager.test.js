const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { EventEmitter } = require('node:events');
const { MSG, FRAME_RESPONSE_BODY, FRAME_TCP_DATA, PROTOCOL_VERSION, encodeDataFrame, MAX_BUFFERED_BYTES } = require('../shared/protocol');

const sourcePath = path.join(__dirname, '../server/tunnel-manager.js');
const source = fs.readFileSync(sourcePath, 'utf8');
const localRequire = createRequire(sourcePath);
const requestId = '10000000-0000-4000-8000-000000000001';
const flush = () => new Promise((resolve) => setImmediate(resolve));

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function fixture({
  db: overrides = {}, autoListen = true, occupiedPorts = [], bindError = () => null,
  runtimeConfig = {}, firewallOpen = () => true, accessKeyStore,
} = {}) {
  const servers = [];
  const listenAttempts = [];
  const reservedPorts = new Map();
  const occupied = new Set(occupiedPorts);
  const openedPorts = [];
  const closedPorts = [];
  let label = 0;
  const db = {
    getClientMapping: async () => null,
    getClientMappingByAssignedHost: async () => null,
    isSubdomainTaken: async () => false,
    saveMapping: async () => {},
    touchClient: async () => {},
    logRequest: async () => {},
    ...overrides,
  };
  const net = {
    createServer(options, onConnection) {
      if (typeof options === 'function') onConnection = options;
      const server = new EventEmitter();
      server.closed = false;
      server.bound = false;
      let pending = false;
      let attempt = 0;
      servers.push(server);
      if (onConnection) server.on('connection', onConnection);
      server.completeListen = () => {
        if (server.closed || !pending) return;
        pending = false;
        server.bound = true;
        server.emit('listening');
      };
      server.listen = (requestedPort) => {
        assert.ok(Number.isInteger(requestedPort) && requestedPort >= 1024 && requestedPort <= 65535,
          'The actual listener must request a specific non-privileged TCP port');
        const currentAttempt = ++attempt;
        listenAttempts.push(requestedPort);
        server.closed = false;
        server.requestedPort = requestedPort;
        server.port = requestedPort;
        const failure = occupied.has(requestedPort) || reservedPorts.has(requestedPort)
          ? 'EADDRINUSE' : bindError(requestedPort);
        if (failure) {
          const error = typeof failure === 'string' ? Object.assign(new Error(failure), { code: failure }) : failure;
          queueMicrotask(() => {
            if (!server.closed && attempt === currentAttempt) server.emit('error', error);
          });
        } else {
          pending = true;
          reservedPorts.set(requestedPort, server);
          if (autoListen) queueMicrotask(() => {
            if (attempt === currentAttempt) server.completeListen();
          });
        }
        return server;
      };
      server.address = () => server.bound ? { address: '::', family: 'IPv6', port: server.port } : null;
      server.close = (callback) => {
        server.closed = true;
        server.bound = false;
        pending = false;
        if (reservedPorts.get(server.port) === server) reservedPorts.delete(server.port);
        if (callback) callback();
        return server;
      };
      return server;
    },
  };
  const module = { exports: {} };
  vm.runInNewContext(source, {
    require(name) {
      if (name === './db') return db;
      if (name === './firewall') return {
        openPort: (port) => { openedPorts.push(port); return firewallOpen(port); },
        closePort: (port) => closedPorts.push(port),
      };
      if (name === 'node:net') return net;
      if (name === './subdomain') return { generate: () => `generated-${++label}`, RESERVED: new Set() };
      return localRequire(name);
    },
    module,
    process: { env: {} },
    setInterval: () => ({}),
    clearInterval() {},
    setTimeout,
    clearTimeout,
    setImmediate,
    clearImmediate,
    console: { log() {}, error() {} },
  }, { filename: sourcePath });
  const manager = new module.exports({
    publishDomains: [{ domain: 'publish.example.test', allowRoot: true, allowSubdomain: true }],
    ...runtimeConfig,
  }, accessKeyStore);
  return { manager, db, servers, listenAttempts, reservedPorts, openedPorts, closedPorts };
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 15000;
  while (!predicate()) {
    assert.ok(Date.now() < deadline, message);
    await flush();
  }
}

function socket() {
  const ws = new EventEmitter();
  ws.OPEN = 1;
  ws.readyState = ws.OPEN;
  ws.messages = [];
  ws.send = (payload) => ws.messages.push(JSON.parse(payload.toString()));
  ws.close = () => {
    if (ws.readyState === 3) return;
    ws.readyState = 3;
    ws.emit('close');
  };
  ws.terminate = ws.close;
  ws.control = (payload) => ws.emit('message', Buffer.from(JSON.stringify(payload)), false);
  return ws;
}

function response() {
  return {
    destroyed: false,
    headersSent: false,
    writableLength: 0,
    chunks: [],
    writeHead(statusCode, headers) { this.statusCode = statusCode; this.headers = headers; this.headersSent = true; },
    write(chunk) { this.chunks.push(chunk); },
    end(body) { this.ended = true; this.body = body; },
    destroy() { this.destroyed = true; },
  };
}

function activeTunnel(manager, ws, { tcp = false } = {}) {
  const key = tcp ? 'tcp:41000' : 'http:publish.example.test';
  const tunnel = manager._createBaseTunnel(ws, { tunnelType: tcp ? 'tcp' : 'http' }, '127.0.0.1', null, {
    tunnelKey: key,
    publicHost: 'publish.example.test',
    label: 'test-host',
  });
  tunnel.ready = true;
  if (tcp) {
    tunnel.tcpConnections = new Map();
    tunnel.tcpPort = 41000;
  } else {
    manager.httpHosts.set(tunnel.publicHost, key);
  }
  manager.tunnels.set(key, tunnel);
  return tunnel;
}

function pendingResponse(tunnel, res = response()) {
  const pending = { res, timeout: null, startTime: Date.now(), method: 'GET', path: '/', statusCode: null };
  tunnel.pendingRequests.set(requestId, pending);
  return pending;
}

test('TCP idle expiry is disabled by default and an explicit server policy still expires idle peers', async () => {
  for (const configured of [undefined, 0, 1000]) {
    const { manager, servers } = fixture({ runtimeConfig: { tcpIdleTimeoutMs: configured } });
    const ws = socket(), tunnel = activeTunnel(manager, ws, { tcp: true });
    await manager._startTcpServer(ws, tunnel);
    const visitor = new EventEmitter();visitor.remoteAddress = '127.0.0.1';visitor.written = [];
    let timeout = null;
    visitor.setTimeout = (ms, callback) => { timeout = { ms, callback }; };
    visitor.setNoDelay = () => {};
    visitor.setKeepAlive = (enabled) => { visitor.keepalive = enabled; };
    visitor.write = (data) => { visitor.written.push(Buffer.from(data));return true; };
    visitor.destroy = () => { visitor.destroyed = true;visitor.emit('close', false); };
    servers[0].emit('connection', visitor);
    const id = ws.messages.find((msg) => msg.type === MSG.TCP_CONNECT).connId;
    if (timeout?.ms && timeout.ms <= 600000) timeout.callback();
    assert.equal(Boolean(visitor.destroyed), configured === 1000);
    assert.equal(visitor.keepalive, true);
    if (configured !== 1000) {
      const payload = Buffer.from([3, 0, 255, 0, 7]);
      manager._handleBinaryFrame(null, tunnel.tunnelKey, { frameType: FRAME_TCP_DATA, requestId: id, data: payload });
      assert.deepEqual(Buffer.concat(visitor.written), payload, 'Data still forwards after the former five-minute idle limit');
    } else assert.equal(tunnel.tcpConnections.size, 0);
    manager._removeTunnel(tunnel.tunnelKey);
  }
  for (const invalid of [-1, 'bad', 0.5, 2147483648]) {
    assert.throws(() => fixture({ runtimeConfig: { tcpIdleTimeoutMs: invalid } }), /TCP_IDLE_TIMEOUT_MS/);
  }
});

test('concurrent opens are bounded while response traffic still progresses during a pending save', async () => {
  const save = deferred();
  let saves = 0;
  const { manager } = fixture({ db: { saveMapping: async () => { saves += 1; await save.promise; } } });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, clientId: 'profile-one' });
  await flush();
  assert.equal(manager.tunnels.size, 1);
  const tunnel = [...manager.tunnels.values()][0];
  const pending = pendingResponse(tunnel);
  ws.control({ type: MSG.TUNNEL_OPEN, clientId: 'profile-two' });
  ws.control({ type: MSG.RESPONSE_START, requestId, statusCode: 200, headers: { 'x-test': 'ok' } });
  await flush();
  assert.equal(saves, 1);
  assert.equal(manager.tunnels.size, 1);
  assert.equal(pending.res.statusCode, 200);
  assert.match(ws.messages.find((msg) => msg.type === MSG.TUNNEL_ERROR).message, /already being opened/);
  save.resolve();
  await flush();
  assert.equal(ws.messages.filter((msg) => msg.type === MSG.TUNNEL_ASSIGNED).length, 1);
  ws.close();
  assert.equal(manager.tunnels.size, 0);
});

test('sequential opens replace one socket tunnel without disconnecting other sockets sharing the profile', async () => {
  const { manager } = fixture();
  const one = socket();
  const two = socket();
  manager.handleNewClient(one, '127.0.0.1');
  manager.handleNewClient(two, '127.0.0.2');
  one.control({ type: MSG.TUNNEL_OPEN, clientId: 'shared-profile', desiredSubdomain: 'first-host' });
  await flush();
  two.control({ type: MSG.TUNNEL_OPEN, clientId: 'shared-profile', desiredSubdomain: 'second-host' });
  await flush();
  assert.equal(manager.tunnels.size, 2);
  assert.equal(one.readyState, one.OPEN);
  one.control({ type: MSG.TUNNEL_OPEN, clientId: 'shared-profile', desiredSubdomain: 'third-host' });
  await flush();
  assert.equal(manager.tunnels.size, 2);
  assert.equal(manager.httpHosts.has('first-host.publish.example.test'), false);
  assert.equal(manager.httpHosts.has('third-host.publish.example.test'), true);
  one.close();
  two.close();
  assert.equal(manager.tunnels.size, 0);
});

test('optional protocol negotiation accepts legacy and current clients while a mismatch preserves the active tunnel', async () => {
  const { manager } = fixture();
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN });
  await flush();
  const active = [...manager.tunnels.values()][0];
  for (const protocolVersion of [PROTOCOL_VERSION + 1, String(PROTOCOL_VERSION), null]) {
    ws.control({ type: MSG.TUNNEL_OPEN, protocolVersion });
    await flush();
    assert.equal(manager.tunnels.get(active.tunnelKey), active);
    assert.match(ws.messages.at(-1).message, /Unsupported tunnel protocol/);
  }
  ws.control({ type: MSG.TUNNEL_OPEN, protocolVersion: PROTOCOL_VERSION });
  await flush();
  assert.equal(manager.tunnels.size, 1);
  assert.notEqual([...manager.tunnels.values()][0], active);
  assert.equal(ws.messages.filter((message) => message.type === MSG.TUNNEL_ASSIGNED).length, 2);
  ws.close();
});

test('even in compatibility mode the gateway only selects a transport offered by the client', async () => {
  const { manager } = fixture({ runtimeConfig: { requireDataTransportV4: false } });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  for (const dataTransportVersions of [[], [2, 3]]) {
    ws.control({ type: MSG.TUNNEL_OPEN, dataTransportVersions });
    await flush();
    assert.equal(ws.messages.at(-1).type, MSG.TUNNEL_ERROR);
    assert.equal(manager.tunnels.size, 0);
  }
  ws.control({ type: MSG.TUNNEL_OPEN, dataTransportVersions: [3, 1] });
  await flush();
  assert.equal(ws.messages.at(-1).type, MSG.TUNNEL_ASSIGNED);
  assert.equal(manager.tunnels.size, 1);
  ws.close();
});

test('v4 negotiation is explicit, idempotent and cannot downgrade an active WebSocket', async () => {
  const { manager } = fixture();
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({type:MSG.TUNNEL_OPEN,protocolVersion:1,dataTransportVersions:[4,1]});
  await flush();
  const active = [...manager.tunnels.values()][0];
  assert.equal(active.dataTransportVersion,4);
  assert.equal(active.ready,true);
  assert.equal(ws.messages.at(-1).dataTransportVersion,4);
  for (const capabilities of [[1], '4', [4.5]]) {
    ws.control({type:MSG.TUNNEL_OPEN,protocolVersion:1,dataTransportVersions:capabilities});
    await flush();
    assert.equal(manager.tunnels.get(active.tunnelKey),active);
    assert.equal(ws.messages.at(-1).type,MSG.TUNNEL_ERROR);
  }
  ws.control({type:MSG.TUNNEL_OPEN,protocolVersion:1,dataTransportVersions:[4]});
  await flush();
  assert.equal(ws.messages.at(-1).dataTransportVersion,4);
  assert.equal(ws.readyState,ws.OPEN);
  ws.close();
});

test('TCP reset barriers are negotiated only for clients that explicitly offer them',async()=>{
  for(const offered of [undefined,false,true]) {
    const {manager}=fixture();
    const ws=socket();
    manager.handleNewClient(ws,'127.0.0.1');
    ws.control({type:MSG.TUNNEL_OPEN,protocolVersion:1,dataTransportVersions:[4],tcpResetAck:offered});
    await flush();
    assert.equal(ws.messages.at(-1).tcpResetAck,offered===true);
    assert.equal(require('../shared/tunnel-v4').supportsTcpResetAck(ws),offered===true);
    const active=[...manager.tunnels.values()][0];
    ws.control({type:MSG.TUNNEL_OPEN,protocolVersion:1,dataTransportVersions:[4],tcpResetAck:offered!==true});
    await flush();
    assert.equal(ws.messages.at(-1).type,MSG.TUNNEL_ERROR);
    assert.equal(manager.tunnels.get(active.tunnelKey),active,'Reject a capability change without removing the current tunnel');
    ws.close();
  }
});

test('modern publication waits for assignment while response headers retain wire order', async () => {
  const save = deferred();
  const { manager } = fixture({db:{saveMapping:()=>save.promise}});
  const ws = socket();
  manager.handleNewClient(ws,'127.0.0.1');
  ws.control({type:MSG.TUNNEL_OPEN,clientId:'saved-profile',dataTransportVersions:[4]});
  await flush();
  const tunnel=[...manager.tunnels.values()][0];
  const res=response();
  require('../server/proxy').handleProxy({headers:{}},res,tunnel.publicHost,manager);
  assert.equal(res.statusCode,503);
  save.resolve();await flush();
  assert.equal(tunnel.ready,true);
  ws.close();

  const legacy=socket();
  manager.handleNewClient(legacy,'127.0.0.2');
  legacy.control({type:MSG.TUNNEL_OPEN});await flush();
  const active=[...manager.tunnels.values()][0];
  const pending=pendingResponse(active);
  pending.res.write=(chunk)=>{
    assert.equal(pending.res.headersSent,true,'headers must be processed before the next binary WS message');
    pending.res.chunks.push(chunk);
  };
  legacy.control({type:MSG.RESPONSE_START,requestId,statusCode:200,headers:{}});
  legacy.emit('message',encodeDataFrame(FRAME_RESPONSE_BODY,requestId,Buffer.from('ordered')),true);
  assert.deepEqual(pending.res.chunks,[Buffer.from('ordered')]);
  legacy.close();
});

test('closing while client lookup or host lookup is pending cannot register a tunnel', async () => {
  for (const operation of ['getClientMapping', 'getClientMappingByAssignedHost']) {
    const gate = deferred();
    const { manager, openedPorts } = fixture({ db: { [operation]: () => gate.promise } });
    const ws = socket();
    manager.handleNewClient(ws, '127.0.0.1');
    ws.control({ type: MSG.TUNNEL_OPEN, clientId: 'profile-one' });
    await flush();
    ws.close();
    gate.resolve(null);
    await flush();
    assert.equal(manager.tunnels.size, 0, operation);
    assert.equal(manager.httpHosts.size, 0, operation);
    assert.equal(openedPorts.length, 0, operation);
    assert.equal(ws.messages.some((msg) => msg.type === MSG.TUNNEL_ASSIGNED), false, operation);
  }
});

test('a delayed failing save cannot remove a newer socket registration of the same public host', async () => {
  const save = deferred();
  const { manager } = fixture({ db: { saveMapping: () => save.promise } });
  const one = socket();
  manager.handleNewClient(one, '127.0.0.1');
  one.control({ type: MSG.TUNNEL_OPEN, clientId: 'profile-one', publishMode: 'root' });
  await flush();
  assert.equal(manager.tunnels.size, 1);
  one.close();
  const two = socket();
  manager.handleNewClient(two, '127.0.0.2');
  two.control({ type: MSG.TUNNEL_OPEN, publishMode: 'root' });
  await flush();
  const replacement = manager.getHttpTunnel('publish.example.test');
  assert.equal(replacement.ws, two);
  save.reject(new Error('Delayed database failure'));
  await flush();
  assert.equal(manager.getHttpTunnel('publish.example.test'), replacement);
  assert.equal(one.messages.some((msg) => msg.type === MSG.TUNNEL_ASSIGNED), false);
  two.close();
});

test('a failed active HTTP save releases its registration and permits a later open', async () => {
  let calls = 0;
  const { manager } = fixture({ db: { saveMapping: async () => { if (++calls === 1) throw new Error('Database unavailable'); } } });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, clientId: 'profile-one' });
  await flush();
  assert.equal(manager.tunnels.size, 0);
  ws.control({ type: MSG.TUNNEL_OPEN, clientId: 'profile-one' });
  await flush();
  assert.equal(manager.tunnels.size, 1);
  assert.equal(ws.messages.filter((msg) => msg.type === MSG.TUNNEL_ASSIGNED).length, 1);
  ws.close();
});

const tcpPortOrder = [
  ...Array.from({ length: 10001 }, (_, index) => 30000 + index),
  ...Array.from({ length: 25535 }, (_, index) => 40001 + index),
  ...Array.from({ length: 28976 }, (_, index) => 1024 + index),
];

test('a gateway TCP check consumes only the client network handshake, without forwarding it to the app', async () => {
  const { manager, servers } = fixture({ runtimeConfig: { primaryDomain: 'publish.example.test', tcpAllowedPorts: '30001' } });
  const ws = socket();
  manager.handleNewClient(ws, '192.0.2.3');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp', tcpProbe: true });
  await flush();
  assert.equal(ws.messages[0].type, MSG.TCP_PROBE);
  const tunnel = manager.tunnels.get('tcp:30001');
  assert.equal(tunnel.ready, false);
  const attempt = remoteAddress => {
    const socket = { remoteAddress, destroy() { this.destroyed = true; } };
    servers[0].emit('connection', socket);
    assert.equal(socket.destroyed, true);
  };
  attempt('192.0.2.4');
  assert.equal(typeof tunnel.finishProbe, 'function');
  attempt('::ffff:192.0.2.3');
  await flush();
  assert.equal(ws.messages[1].type, MSG.TUNNEL_ASSIGNED);
  assert.equal(ws.messages[1].tcpProbeSeen, true);
  assert.equal(tunnel.ready, true);
  assert.equal(tunnel.stats.connections, 0);
  assert.equal(tunnel.tcpConnections.size, 0);
  ws.close();
});

test('a cancelled TCP check cannot publish later or hold the port', async () => {
  const { manager, reservedPorts } = fixture({ runtimeConfig: { primaryDomain: 'publish.example.test', tcpAllowedPorts: '30001' } });
  const ws = socket();
  manager.handleNewClient(ws, '192.0.2.3');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp', tcpProbe: true });
  await flush();
  assert.equal(ws.messages[0].type, MSG.TCP_PROBE);
  ws.close();
  await flush();
  assert.equal(reservedPorts.size, 0);
  assert.equal(ws.messages.length, 1);
});

test('TCP allocation starts at 30000 and publishes the actual listener without a probe', async () => {
  const { manager, servers, listenAttempts, reservedPorts, openedPorts } = fixture();
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  const assigned = ws.messages.find((message) => message.type === MSG.TUNNEL_ASSIGNED);
  assert.equal(assigned.tcpPort, 30000);
  assert.equal(assigned.url, 'publish.example.test:30000');
  assert.deepEqual(listenAttempts, [30000]);
  assert.equal(servers.length, 1);
  assert.equal(servers[0].closed, false);
  assert.equal(servers[0].bound, true);
  assert.equal(manager.tunnels.get('tcp:30000').tcpServer, servers[0]);
  assert.equal(reservedPorts.get(30000), servers[0]);
  assert.deepEqual(openedPorts, [30000]);
  ws.close();
  assert.equal(reservedPorts.size, 0);
});

test('reserved TCP ports belong to their key even while offline, and a busy fixed port never falls back', async () => {
  const alice = { kind: 'client-key', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' };
  const bob = { kind: 'client-key', id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  const runtimeConfig = { tcpAllowedPorts: '30000-30003' };
  const policies = new Map([[alice.id, [30000, 30001]], [bob.id, [30002]]]);
  const owners = new Map([[30000, alice.id], [30001, alice.id], [30002, bob.id]]);
  const accessKeyStore = { getTcpPorts: (id) => policies.get(id) ?? null, getTcpPortOwner: (port) => owners.get(port) };

  async function open(manager, principal, requestedTcpPort, clientId) {
    const ws = socket();
    ws.tunnelPrincipal = principal;
    manager.handleNewClient(ws, '127.0.0.1');
    ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp', requestedTcpPort, clientId });
    await waitFor(() => ws.messages.length > 0, 'TCP open produced no result');
    return ws;
  }

  const first = fixture({ runtimeConfig, accessKeyStore });
  const wrongKey = await open(first.manager, bob, 30000);
  assert.match(wrongKey.messages[0].message, /not reserved for your access key/);
  const unspecified = await open(first.manager, alice);
  assert.equal(unspecified.messages[0].tcpPort, 30000);
  const owner = await open(first.manager, alice, 30001, 'original');
  assert.equal(owner.messages[0].tcpPort, 30001);
  assert.equal(owner.messages[0].tcpPortReserved, true);
  const duplicate = await open(first.manager, alice, 30001, 'original');
  assert.match(duplicate.messages[0].message, /30001 is unavailable/);
  assert.equal(duplicate.messages[0].code, 'ETUNNELBUSY');
  const unrelated = await open(first.manager, alice, 30001, 'different');
  assert.equal(unrelated.messages[0].code, undefined);
  assert.equal(first.manager.tunnels.get('tcp:30001').ws, owner);
  assert.deepEqual(first.listenAttempts, [30000, 30001, 30001, 30001]);
  owner.close();
  unspecified.close();

  const restarted = fixture({ runtimeConfig, accessKeyStore });
  const legacy = await open(restarted.manager, { kind: 'shared' });
  assert.equal(legacy.messages[0].tcpPort, 30003);
  const returningOwner = await open(restarted.manager, alice, 30000);
  assert.equal(returningOwner.messages[0].tcpPort, 30000);
  const singlePort = await open(restarted.manager, bob);
  assert.equal(singlePort.messages[0].tcpPort, 30002);
  assert.deepEqual(restarted.listenAttempts, [30003, 30000, 30002]);
  for (const ws of [wrongKey, unspecified, duplicate, legacy, returningOwner, singlePort]) ws.close();
});

test('TCP allocation skips occupied and access-denied ports before publishing a reachable listener', async () => {
  const { manager, listenAttempts, reservedPorts, openedPorts, closedPorts } = fixture({
    occupiedPorts: [30000, 30002],
    bindError: (port) => port === 30001 ? 'EACCES' : null,
  });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await waitFor(() => ws.messages.length > 0, 'TCP allocation did not skip unavailable ports');
  assert.equal(ws.messages[0].type, MSG.TUNNEL_ASSIGNED);
  assert.equal(ws.messages[0].tcpPort, 30003);
  assert.deepEqual(listenAttempts, [30000, 30001, 30002, 30003]);
  assert.deepEqual([...reservedPorts.keys()], [30003]);
  assert.deepEqual(openedPorts, [30003]);
  assert.deepEqual(closedPorts, []);
  ws.close();
  assert.deepEqual(closedPorts, [30003]);
});

test('the default TCP allowance stops at 40000 instead of publishing a blocked fallback port', async () => {
  const { manager, listenAttempts, reservedPorts, openedPorts } = fixture({ bindError: () => 'EADDRINUSE' });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await waitFor(() => ws.messages.length > 0, 'TCP allocation did not stop at the default firewall allowance');
  assert.equal(ws.messages[0].type, MSG.TUNNEL_ERROR);
  assert.deepEqual(listenAttempts, tcpPortOrder.slice(0, 10001));
  assert.equal(listenAttempts.includes(40001), false);
  assert.equal(manager.tunnels.size, 0);
  assert.equal(reservedPorts.size, 0);
  assert.deepEqual(openedPorts, []);
  ws.close();
});

test('TCP allocation skips ports outside the declared firewall allowance in each range', async () => {
  const { manager, listenAttempts, openedPorts } = fixture({
    occupiedPorts: [30002, 40001],
    runtimeConfig: { tcpAllowedPorts: '1024,30002,40001-40002' },
  });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await waitFor(() => ws.messages.length > 0, 'TCP allocation did not reach an explicitly allowed fallback port');
  assert.equal(ws.messages[0].type, MSG.TUNNEL_ASSIGNED);
  assert.equal(ws.messages[0].tcpPort, 40002);
  assert.deepEqual(listenAttempts, [30002, 40001, 40002]);
  assert.deepEqual(openedPorts, [40002]);
  ws.close();
});

test('TCP assignment is sent only after the selected port has been allowed through the firewall', async () => {
  let allowed = false;
  const { manager, servers } = fixture({ firewallOpen: (port) => {
    assert.equal(port, 30000);
    assert.equal(ws.messages.some((message) => message.type === MSG.TUNNEL_ASSIGNED), false);
    const visitor = new EventEmitter();
    visitor.destroy = () => { visitor.destroyed = true; };
    servers[0].emit('connection', visitor);
    assert.equal(visitor.destroyed, true, 'Visitors cannot enter the tunnel before firewall setup and assignment');
    allowed = true;
    return true;
  } });
  const ws = socket();
  const send = ws.send;
  ws.send = (payload) => {
    if (JSON.parse(payload.toString()).type === MSG.TUNNEL_ASSIGNED) assert.equal(allowed, true);
    send(payload);
  };
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  assert.equal(ws.messages.at(-1).type, MSG.TUNNEL_ASSIGNED);
  ws.close();
});

test('TCP firewall failures release the actual listener without assigning or scanning another port', async () => {
  for (const failure of ['false', 'throw']) {
    const { manager, servers, listenAttempts, reservedPorts, openedPorts, closedPorts } = fixture({
      firewallOpen: () => {
        if (failure === 'throw') throw new Error('Firewall rule rejected');
        return false;
      },
    });
    const ws = socket();
    manager.handleNewClient(ws, '127.0.0.1');
    ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
    await flush();
    assert.equal(ws.messages.at(-1).type, MSG.TUNNEL_ERROR, failure);
    assert.equal(ws.messages.some((message) => message.type === MSG.TUNNEL_ASSIGNED), false, failure);
    assert.deepEqual(listenAttempts, [30000], failure);
    assert.deepEqual(openedPorts, [30000], failure);
    assert.deepEqual(closedPorts, [30000], failure);
    assert.equal(servers[0].closed, true, failure);
    assert.equal(manager.tunnels.size, 0, failure);
    assert.equal(reservedPorts.size, 0, failure);
    ws.close();
  }
});

for (const [port, description] of [
  [40000, 'includes the last preferred port'],
  [40001, 'uses the higher range only after every preferred port is unavailable'],
  [65535, 'includes the last higher-range port'],
  [1024, 'tries the lower range only after all preferred and higher ports are unavailable'],
  [29999, 'includes the final non-privileged candidate'],
]) {
  test(`TCP allocation ${description}`, { timeout: 20000 }, async () => {
    const { manager, listenAttempts, openedPorts, reservedPorts } = fixture({
      bindError: (candidate) => candidate === port ? null : 'EADDRINUSE',
      runtimeConfig: { tcpAllowedPorts: '1024-65535' },
    });
    const ws = socket();
    manager.handleNewClient(ws, '127.0.0.1');
    ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
    await waitFor(() => ws.messages.length > 0, `TCP allocation did not reach ${port}`);
    assert.equal(ws.messages[0].type, MSG.TUNNEL_ASSIGNED);
    assert.equal(ws.messages[0].tcpPort, port);
    assert.deepEqual(listenAttempts, tcpPortOrder.slice(0, tcpPortOrder.indexOf(port) + 1));
    assert.deepEqual(openedPorts, [port]);
    assert.deepEqual([...reservedPorts.keys()], [port]);
    ws.close();
  });
}

test('TCP allocation exhausts each non-privileged port once and returns a bounded error', { timeout: 20000 }, async () => {
  const { manager, listenAttempts, reservedPorts, openedPorts, closedPorts } = fixture({
    bindError: () => 'EADDRINUSE', runtimeConfig: { tcpAllowedPorts: '1024-65535' },
  });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await waitFor(() => ws.messages.length > 0, 'TCP allocation did not stop after exhausting the allowed ports');
  assert.equal(ws.messages[0].type, MSG.TUNNEL_ERROR);
  assert.match(ws.messages[0].message, /no .*available|unavailable|exhaust/i);
  assert.deepEqual(listenAttempts, tcpPortOrder);
  await flush();
  assert.equal(listenAttempts.length, 64512);
  assert.equal(manager.tunnels.size, 0);
  assert.equal(reservedPorts.size, 0);
  assert.deepEqual(openedPorts, []);
  assert.deepEqual(closedPorts, []);
  ws.close();
});

test('a fatal TCP bind error stops allocation without scanning later candidates', async () => {
  const { manager, servers, listenAttempts, reservedPorts, openedPorts } = fixture({ bindError: () => 'EAFNOSUPPORT' });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  assert.equal(ws.messages.at(-1).type, MSG.TUNNEL_ERROR);
  assert.deepEqual(listenAttempts, [30000]);
  assert.equal(servers[0].closed, true);
  assert.equal(manager.tunnels.size, 0);
  assert.equal(reservedPorts.size, 0);
  assert.deepEqual(openedPorts, []);
  ws.close();
});

test('disconnecting with a queued TCP bind retry cancels scanning and publication', async () => {
  const { manager, servers, listenAttempts, reservedPorts, openedPorts, closedPorts } = fixture({ autoListen: false });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  const start = manager._startTcpServer.bind(manager);
  let settled = false;
  manager._startTcpServer = (...args) => start(...args).finally(() => { settled = true; });
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  servers[0].emit('error', Object.assign(new Error('Port occupied'), { code: 'EADDRINUSE' }));
  assert.deepEqual(listenAttempts, [30000], 'Unavailable ports must yield before the next bind');
  ws.close();
  await flush();
  await flush();
  assert.equal(settled, true);
  assert.deepEqual(listenAttempts, [30000]);
  assert.equal(servers.every((server) => server.closed), true);
  assert.equal(reservedPorts.size, 0);
  assert.equal(manager.tunnels.size, 0);
  assert.deepEqual(openedPorts, []);
  assert.deepEqual(closedPorts, []);
  assert.deepEqual(ws.messages, []);
});

test('closing during a pending TCP bind settles opening and closes the listener without publication', async () => {
  const { manager, openedPorts, closedPorts, servers } = fixture({ autoListen: false });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  const start = manager._startTcpServer.bind(manager);
  let settled = false;
  manager._startTcpServer = (...args) => start(...args).finally(() => { settled = true; });
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  assert.equal(servers.length, 1);
  assert.equal(servers[0].requestedPort, 30000);
  assert.equal(manager.tunnels.size, 0);
  ws.close();
  servers[0].completeListen();
  await flush();
  assert.equal(settled, true);
  assert.equal(servers[0].closed, true);
  assert.equal(servers[0].listenerCount('listening'), 0);
  assert.equal(manager.tunnels.size, 0);
  assert.equal(openedPorts.length, 0);
  assert.equal(closedPorts.length, 0);
  assert.equal(ws.messages.some((msg) => msg.type === MSG.TUNNEL_ASSIGNED), false);
});

test('disconnecting after listening but before the opening continuation cannot leak the bound listener', async () => {
  const { manager, servers, openedPorts, closedPorts } = fixture({ autoListen: false });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  servers[0].completeListen();
  ws.close();
  await flush();
  assert.equal(servers[0].closed, true);
  assert.equal(manager.tunnels.size, 0);
  assert.equal(openedPorts.length, 0);
  assert.equal(closedPorts.length, 0);
  assert.equal(ws.messages.some((msg) => msg.type === MSG.TUNNEL_ASSIGNED), false);
});

test('closing during TCP save closes the listener and firewall once without a late assignment', async () => {
  const save = deferred();
  const { manager, servers, openedPorts, closedPorts } = fixture({ db: { saveMapping: () => save.promise } });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp', clientId: 'profile-one' });
  await flush();
  assert.equal(manager.tunnels.size, 1);
  assert.deepEqual(openedPorts, [30000]);
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp', clientId: 'profile-two' });
  await flush();
  assert.equal(servers.length, 1);
  ws.close();
  assert.equal(servers[0].closed, true);
  assert.deepEqual(closedPorts, [30000]);
  save.resolve();
  await flush();
  assert.equal(manager.tunnels.size, 0);
  assert.deepEqual(closedPorts, [30000]);
  assert.equal(ws.messages.some((msg) => msg.type === MSG.TUNNEL_ASSIGNED), false);
});

test('concurrent TCP opens reserve distinct requested ports until their actual listeners bind', async () => {
  const { manager, servers, listenAttempts, reservedPorts, openedPorts, closedPorts } = fixture({ autoListen: false });
  const one = socket();
  const two = socket();
  manager.handleNewClient(one, '127.0.0.1');
  manager.handleNewClient(two, '127.0.0.2');
  one.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  two.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await waitFor(() => reservedPorts.size === 2, 'Concurrent opens did not reserve two distinct listeners');
  assert.deepEqual(listenAttempts, [30000, 30000, 30001]);
  assert.equal(manager.tunnels.size, 0);
  assert.equal(openedPorts.length, 0);
  assert.equal(one.messages.length + two.messages.length, 0);
  for (const server of servers) server.completeListen();
  await flush();
  assert.equal(manager.tunnels.size, 2);
  assert.deepEqual(openedPorts, [30000, 30001]);
  for (const [ws, port] of [[one, 30000], [two, 30001]]) {
    const assigned = ws.messages.find((msg) => msg.type === MSG.TUNNEL_ASSIGNED);
    assert.equal(assigned.tcpPort, port);
    assert.equal(assigned.url, `publish.example.test:${port}`);
    assert.equal(manager.tunnels.get(`tcp:${port}`).ws, ws);
    ws.close();
  }
  assert.deepEqual(closedPorts, [30000, 30001]);
  assert.equal(reservedPorts.size, 0);
  assert.equal(manager.tunnels.size, 0);
});

test('TCP bind failure closes the pending listener without assigning a port or opening a firewall rule', async () => {
  const { manager, servers, openedPorts, closedPorts } = fixture({ autoListen: false });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  servers[0].emit('error', new Error('Listen failed'));
  await flush();
  assert.equal(servers[0].closed, true);
  assert.equal(servers[0].listenerCount('listening'), 0);
  assert.equal(manager.tunnels.size, 0);
  assert.equal(openedPorts.length, 0);
  assert.equal(closedPorts.length, 0);
  assert.equal(ws.messages.at(-1).type, MSG.TUNNEL_ERROR);
  ws.close();
});

test('TCP listener failure releases its registration, reserved port and firewall', async () => {
  const { manager, servers, closedPorts } = fixture();
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  servers[0].emit('error', new Error('Address in use'));
  assert.equal(manager.tunnels.size, 0);
  assert.deepEqual(closedPorts, [30000]);
  assert.equal(ws.messages.at(-1).type, MSG.TUNNEL_ERROR);
  ws.close();
});

test('a stale TCP socket cannot write to or remove another socket that reuses its released port', async () => {
  for (const action of ['close', 'reopen']) {
    const { manager, servers, listenAttempts } = fixture();
    const old = socket();
    manager.handleNewClient(old, '127.0.0.1');
    old.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
    await flush();
    servers[0].emit('error', new Error('Listener failed'));
    const next = socket();
    manager.handleNewClient(next, '127.0.0.2');
    next.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
    await flush();
    const replacement = manager.tunnels.get('tcp:30000');
    const destination = response();
    replacement.tcpConnections.set(requestId, destination);
    old.emit('message', encodeDataFrame(FRAME_TCP_DATA, requestId, Buffer.from('unrelated')), true);
    assert.equal(destination.chunks.length, 0);
    if (action === 'close') old.close();
    else {
      old.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
      await waitFor(() => manager.tunnels.size === 2, 'Reopening the old socket did not allocate the next available port');
      assert.equal(manager.tunnels.size, 2);
      assert.equal(manager.tunnels.get('tcp:30001').ws, old);
    }
    assert.equal(manager.tunnels.get('tcp:30000'), replacement);
    assert.deepEqual(listenAttempts.slice(0, 2), [30000, 30000]);
    old.close();
    next.close();
  }
});

test('reserved roots reject omitted and different client IDs in preview and actual opens', async () => {
  for (const clientId of [undefined, 'other-profile']) {
    const { manager } = fixture({ db: { getClientMappingByAssignedHost: async () => ({ client_id: 'owner-profile' }) } });
    const request = { type: MSG.TUNNEL_OPEN, publishMode: 'root', clientId };
    const preview = await manager.previewTunnelRequest(request);
    assert.equal(preview.available, false);
    assert.match(preview.message, /reserved/);
    const ws = socket();
    manager.handleNewClient(ws, '127.0.0.1');
    ws.control(request);
    await flush();
    assert.equal(manager.tunnels.size, 0);
    assert.match(ws.messages.find((msg) => msg.type === MSG.TUNNEL_ERROR).message, /reserved/);
    ws.close();
  }
});

test('unreserved anonymous root publishing remains available and assigned', async () => {
  const { manager } = fixture();
  const request = { type: MSG.TUNNEL_OPEN, publishMode: 'root' };
  assert.equal((await manager.previewTunnelRequest(request)).available, true);
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control(request);
  await flush();
  assert.equal(ws.messages.find((msg) => msg.type === MSG.TUNNEL_ASSIGNED).url, 'https://publish.example.test');
  ws.close();
});

test('same-owner root reconnect preserves saved mode and host after disconnection', async () => {
  const record = { client_id: 'owner-profile', subdomain: 'remembered-host', assigned_host: 'publish.example.test', publish_mode: 'root', publish_domain: 'publish.example.test' };
  const { manager } = fixture({ db: {
    getClientMapping: async () => record,
    getClientMappingByAssignedHost: async () => record,
    isSubdomainTaken: async () => true,
  } });
  assert.equal((await manager.previewTunnelRequest({ publishMode: 'root', clientId: record.client_id })).available, true);
  for (let attempt = 0; attempt < 2; attempt++) {
    const ws = socket();
    manager.handleNewClient(ws, '127.0.0.1');
    ws.control({ type: MSG.TUNNEL_OPEN, clientId: record.client_id });
    await flush();
    const assigned = ws.messages.find((msg) => msg.type === MSG.TUNNEL_ASSIGNED);
    assert.equal(assigned.publishMode, 'root');
    assert.equal(assigned.publicHost, record.assigned_host);
    ws.close();
    assert.equal(manager.tunnels.size, 0);
  }
});

test('removing a TCP tunnel cannot remove an HTTP route sharing its publish domain', () => {
  const { manager } = fixture();
  const http = activeTunnel(manager, socket());
  const tcp = activeTunnel(manager, socket(), { tcp: true });
  manager._removeTunnel(tcp.tunnelKey);
  assert.equal(manager.getHttpTunnel(http.publicHost), http);
});

test('null, primitive, array and invalid binary messages cannot escape the socket handler', async () => {
  const { manager } = fixture();
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  for (const payload of [null, [], 'unexpected', 7, {}]) {
    assert.doesNotThrow(() => ws.control(payload));
  }
  ws.control({ type: MSG.TUNNEL_OPEN });
  await flush();
  manager._handleBinaryFrame = () => { throw new Error('Invalid binary frame'); };
  assert.doesNotThrow(() => ws.emit('message', Buffer.alloc(17), true));
  assert.doesNotThrow(() => ws.emit('message', encodeDataFrame(FRAME_RESPONSE_BODY, requestId, Buffer.from('data')), true));
  await flush();
  assert.equal(ws.messages.filter((msg) => msg.type === MSG.TUNNEL_ERROR).length, 6);
  ws.close();
});

test('invalid response status and headers complete the pending request with a safe gateway error', async () => {
  const invalid = [
    { statusCode: '<img src=x>', headers: {} },
    { statusCode: 99, headers: {} },
    { statusCode: 1000, headers: {} },
    { statusCode: 200, headers: null },
    { statusCode: 200, headers: [] },
    { statusCode: 200, headers: { 'x-invalid\r\nname': 'value' } },
    { statusCode: 200, headers: { 'x-test': 'value\r\ninjected: 1' } },
    { statusCode: 200, headers: { 'x-test': {} } },
  ];
  for (const metadata of invalid) {
    const { manager } = fixture();
    const ws = socket();
    const tunnel = activeTunnel(manager, ws);
    const pending = pendingResponse(tunnel);
    await manager._handleControlMessage(ws, { type: MSG.RESPONSE_START, requestId, ...metadata }, tunnel.tunnelKey, '127.0.0.1', () => {});
    assert.equal(tunnel.pendingRequests.size, 0);
    assert.equal(pending.res.statusCode, 502);
    assert.equal(pending.res.body, 'Bad Gateway');
    assert.equal(ws.messages.at(-1).type, MSG.STREAM_ERROR);
  }
});

test('normal response headers and multiple cookies pass through with transfer encoding removed case-insensitively', async () => {
  const { manager } = fixture();
  const ws = socket();
  const tunnel = activeTunnel(manager, ws);
  const pending = pendingResponse(tunnel);
  await manager._handleControlMessage(ws, {
    type: MSG.RESPONSE_START, requestId, statusCode: 200,
    headers: { 'Set-Cookie': ['a=1', 'b=2'], 'Transfer-Encoding': 'chunked', 'x-test': 'ok' },
  }, tunnel.tunnelKey, '127.0.0.1', () => {});
  assert.equal(pending.res.statusCode, 200);
  assert.deepEqual(pending.res.headers['Set-Cookie'], ['a=1', 'b=2']);
  assert.equal(pending.res.headers['x-test'], 'ok');
  assert.equal(Object.hasOwn(pending.res.headers, 'Transfer-Encoding'), false);
  assert.equal(tunnel.pendingRequests.size, 1);
});

test('HTTP body buffer overflow and write failures remove pending stream state', () => {
  for (const fail of ['overflow', 'throw']) {
    const { manager } = fixture();
    const ws = socket();
    const tunnel = activeTunnel(manager, ws);
    const res = response();
    if (fail === 'overflow') res.writableLength = MAX_BUFFERED_BYTES;
    else res.write = () => { throw new Error('Write failed'); };
    pendingResponse(tunnel, res);
    manager._handleBinaryFrame(encodeDataFrame(FRAME_RESPONSE_BODY, requestId, Buffer.from('body')), tunnel.tunnelKey);
    assert.equal(tunnel.pendingRequests.size, 0);
    assert.equal(tunnel.stats.bytesOut, 0);
    assert.equal(ws.messages.at(-1).type, MSG.STREAM_ERROR);
    if (fail === 'overflow') assert.equal(res.destroyed, true);
  }
});

test('normal HTTP and TCP body chunks retain their bytes and accounting', () => {
  const { manager } = fixture();
  const ws = socket();
  const http = activeTunnel(manager, ws);
  const pending = pendingResponse(http);
  const body = Buffer.from('ordinary body');
  manager._handleBinaryFrame(encodeDataFrame(FRAME_RESPONSE_BODY, requestId, body), http.tunnelKey);
  assert.deepEqual(pending.res.chunks, [body]);
  assert.equal(http.stats.bytesOut, body.length);
  const tcp = activeTunnel(manager, ws, { tcp: true });
  const destination = response();
  tcp.tcpConnections.set(requestId, destination);
  manager._handleBinaryFrame(encodeDataFrame(FRAME_TCP_DATA, requestId, body), tcp.tunnelKey);
  assert.deepEqual(destination.chunks, [body]);
  assert.equal(tcp.stats.bytesOut, body.length);
  destination.writableLength = MAX_BUFFERED_BYTES;
  manager._handleBinaryFrame(encodeDataFrame(FRAME_TCP_DATA, requestId, body), tcp.tunnelKey);
  assert.equal(destination.destroyed, true);
});

test('TCP listeners cap accepted connections and honor an explicitly configured idle limit', async () => {
  const { manager, servers } = fixture({ runtimeConfig: { tcpIdleTimeoutMs: 300000 } });
  const ws = socket();
  manager.handleNewClient(ws, '127.0.0.1');
  ws.control({ type: MSG.TUNNEL_OPEN, tunnelType: 'tcp' });
  await flush();
  const tunnel = [...manager.tunnels.values()][0];
  const connections = [];
  for (let index = 0; index < 129; index++) {
    const sock = new EventEmitter();
    sock.destroyed = false;
    sock.setTimeout = (delay, callback) => { sock.idleDelay = delay; sock.onIdle = callback; };
    sock.destroy = () => { if (!sock.destroyed) { sock.destroyed = true; sock.emit('close'); } };
    connections.push(sock);
    servers[0].emit('connection', sock);
  }
  assert.equal(tunnel.tcpConnections.size, 128);
  assert.equal(connections[128].destroyed, true);
  assert.equal(connections[0].idleDelay, 300000);
  connections[0].onIdle();
  assert.equal(connections[0].destroyed, true);
  assert.equal(tunnel.tcpConnections.size, 127);
  ws.close();
  assert.equal(tunnel.tcpConnections.size, 0);
  assert.equal(manager.tunnels.size, 0);
});

test('a TCP visitor is released immediately when its connect control cannot be sent', async () => {
  const {manager,servers}=fixture();
  const ws=socket();
  const tunnel=activeTunnel(manager,ws,{tcp:true});
  await manager._startTcpServer(ws,tunnel);
  const visitor=new EventEmitter();
  visitor.setTimeout=()=>{};
  visitor.destroy=()=>{visitor.destroyed=true;};
  ws.send=()=>{throw new Error('Send failed');};
  assert.doesNotThrow(()=>servers[0].emit('connection',visitor));
  assert.equal(visitor.destroyed,true);
  assert.equal(tunnel.tcpConnections.size,0);
  manager._removeTunnel(tunnel.tunnelKey);
  ws.close();
});
