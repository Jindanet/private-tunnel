'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { once } = require('node:events');
const { spawn, spawnSync } = require('node:child_process');
const { randomUUID, randomBytes } = require('node:crypto');
const dgram = require('node:dgram');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const { WebSocketServer } = require('ws');
const { parseServices } = require('../server/services');
const { startPeerBroker, PEER_PROTOCOL } = require('../server/peer');
const { tunnelProfile, savedTunnel } = require('../client/cli');

const host = '127.0.0.1';
const publisher = randomUUID(), joiner = randomUUID();
const privateService = { name:'office', protocol:'peer-tcp', publishers:[publisher], joiner };

test('service policies fail closed on missing ACLs, reserved ports, duplicate roles and incompatible options', () => {
  const service = { name:'files', protocol:'tcp', publishers:[publisher], visitors:'192.0.2.0/24', port:30001 };
  const rule = parseServices([service]).get('files');
  assert.ok(rule.allow('192.0.2.42'));
  assert.ok(!rule.allow('198.51.100.42'));
  for (const invalid of [{ visitors:'' }, { visitors:'*' }, { port:30000 }, { publishers:[publisher,publisher] },
    { publishers:['secret'] }, { protocol:'http' }, { joiner }, { name:'a/b' }]) {
    assert.throws(() => parseServices([{ ...service, ...invalid }]));
  }
  assert.throws(() => parseServices([service, { ...service, name:'other' }]));
  assert.throws(() => parseServices([{ ...privateService, port:5000 }]));
  assert.throws(() => parseServices([{ ...privateService, joiner:publisher }]));
  assert.throws(() => parseServices([{ ...service, protocol:'udp', visitors:'0.0.0.0/0' }]));
  assert.throws(() => tunnelProfile('udp', '3000'));
  assert.throws(() => tunnelProfile('tcp', '3000', '', false, '', '30002', 'files'));
  const lastTunnel = tunnelProfile('udp', '3000', '', false, '', undefined, 'game');
  assert.deepEqual(savedTunnel({ lastTunnel }), lastTunnel);
});

test('guided setup stores only key IDs and leaves invalid edits untouched', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptunnel-services-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const store = require('../server/access-keys').createAccessKeyStore({ dataDir:dir });
  const a = await store.issue('Office'), b = await store.issue('Home');
  const output = [];
  const add = (...answers) => require('../scripts/add-service').addService({ DATA_DIR:dir },
    { ask:async () => answers.shift() }, line => output.push(line));
  await add('office', 'peer-tcp', '1', '2');
  await add('docs', 'tcp', '2,1', '30002', host);
  const file = path.join(dir, 'services.json');
  const original = fs.readFileSync(file, 'utf8');
  const rows = JSON.parse(original);
  assert.deepEqual(rows[0].publishers, [a.key.id]);
  assert.equal(rows[0].joiner, b.key.id);
  assert.deepEqual(rows[1].publishers, [b.key.id, a.key.id]);
  assert.ok(!(original + output.join('')).includes(a.token));
  await assert.rejects(add('bad', 'peer-udp', '1', '1'), /separate joiner/);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});

test('peer CLI keeps one TCP stream during direct UDP loss, recovers, and relays private UDP', { timeout:120000 }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptunnel-peer-'));
  const children = [];
  t.after(async () => {
    for (const child of children) if (child.exitCode === null && !child.signalCode) child.kill();
    await Promise.all(children.map(child => child.exitCode === null && !child.signalCode ? once(child, 'exit') : null));
    fs.rmSync(dir, { recursive:true, force:true, maxRetries:10, retryDelay:150 });
  });
  const executable = path.join(dir, 'dist', process.platform === 'win32' ? 'ptunnel-peer.exe' : 'ptunnel-peer');
  const build = spawnSync('go', ['build','-mod=readonly','-trimpath','-o',executable,'.'], {
    cwd:path.resolve(__dirname, '../peer'), windowsHide:true, env:{ ...process.env, CGO_ENABLED:'0' }, timeout:90000,
  });
  if (build.error?.code === 'ENOENT') return t.skip('Go is only required for the optional peer integration test.');
  assert.equal(build.status, 0, build.error?.message || String(build.stderr));
  const cli = path.join(dir, 'ptunnel.js');
  fs.copyFileSync(path.resolve(__dirname, '../ptunnel.js'), cli);
  async function udp() {
    const socket = dgram.createSocket('udp4');
    socket.bind(0, host);
    await once(socket, 'listening');
    t.after(() => { try { socket.close(); } catch {} });
    return socket;
  }
  async function tcp(handler) {
    const server = net.createServer(handler);
    server.listen(0, host);
    await once(server, 'listening');
    t.after(() => server.close());
    return server;
  }
  async function reserve(socket) {
    const { port } = socket.address();
    await new Promise(resolve => socket.close(resolve));
    return port;
  }
  const proxy = await udp();
  let drop = false, directPackets = 0, relayPackets = 0;
  const endpoints = new Set();
  proxy.on('message', (data, from) => {
    if (drop || !endpoints.has(from.port)) return;
    if (data[0] !== 80) directPackets++;
    for (const port of endpoints) if (port !== from.port) proxy.send(data, port, host);
  });
  async function pair(protocol, sharePort, joinPort) {
    const direct = protocol === 'peer-tcp';
    const services = parseServices([{ ...privateService, protocol }]);
    const broker = await startPeerBroker(services, direct ? await reserve(await udp()) : 0, host);
    const wss = new WebSocketServer({ host, port:0 });
    await once(wss, 'listening');
    t.after(() => {
      for (const socket of wss.clients) socket.terminate();
      wss.close();
      broker.close();
    });
    const keys = new Map();
    wss.on('connection', (socket, req) => {
      assert.equal(socket.protocol, PEER_PROTOCOL);
      socket.tunnelPrincipal = { id:keys.get(req.headers.authorization) };
      const send = socket.send.bind(socket);
      socket.send = (data, ...args) => {
        if (typeof data === 'string') {
          const msg = JSON.parse(data);
          if (msg.type === 'candidate') {
            endpoints.add(msg.port);
            data = JSON.stringify({ ...msg, port:proxy.address().port });
          }
        } else relayPackets++;
        send(data, ...args);
      };
      broker.attach(socket, host);
    });
    const logs = { share:'', join:'' };
    for (const [role, port, id] of [['share',sharePort,publisher],['join',joinPort,joiner]]) {
      const config = path.join(dir, protocol + role + '.json');
      const token = randomBytes(32).toString('hex');
      keys.set('Bearer ' + token, id);
      fs.writeFileSync(config, JSON.stringify({ serverUrl:`ws://${host}:${wss.address().port}`, token }), { mode:0o600 });
      const child = spawn(process.execPath, [cli, role, 'office', String(port)], {
        windowsHide:true, env:{ ...process.env, PTUNNEL_CONFIG_PATH:config },
      });
      children.push(child);
      child.stderr.on('data', data => { logs[role] += data; });
    }
    async function until(text, count = 1) {
      for (let i = 0; i < 160; i++) {
        if (logs.join.includes('listening on') && Object.values(logs).every(log => log.split(text).length > count)) return;
        await delay(50);
      }
      assert.fail('Waiting for ' + text + ' ' + JSON.stringify(logs));
    }
    await until('authenticated QUIC');
    return { until, wss };
  }
  let connections = 0;
  const local = await tcp(socket => {
    connections++;
    socket.on('error', () => {});
    socket.write('banner');
    socket.pipe(socket);
  });
  const port = await reserve(await tcp());
  const { until, wss } = await pair('peer-tcp', local.address().port, port);
  const visitor = net.connect(port, host);
  t.after(() => visitor.destroy());
  async function read(value) {
    const [data] = await once(visitor, 'data', { signal:AbortSignal.timeout(8500) });
    assert.equal(String(data), value);
  }
  await read('banner');
  await until('path: direct UDP');
  const beforeDirect = directPackets;
  visitor.write('direct');
  await read('direct');
  assert.ok(directPackets > beforeDirect);
  drop = true;
  const beforeRelay = relayPackets;
  visitor.write('survives');
  await read('survives');
  await until('path: WSS relay');
  assert.ok(relayPackets > beforeRelay);
  drop = false;
  await until('path: direct UDP', 2);
  visitor.write('restored');
  await read('restored');
  assert.equal(connections, 1);
  const closed = once(visitor, 'close', { signal:AbortSignal.timeout(5000) });
  for (const socket of wss.clients) socket.close(4001, 'Revoked');
  await closed;
  const echo = await udp();
  echo.on('message', (data, from) => echo.send(data, from.port, host));
  const input = await reserve(await udp());
  await pair('peer-udp', echo.address().port, input);
  await Promise.all([1, 2].map(async n => {
    const socket = await udp();
    const payload = Buffer.alloc(1100, n);
    const response = once(socket, 'message', { signal:AbortSignal.timeout(5000) });
    socket.send(Buffer.alloc(1101), input, host);
    socket.send(payload, input, host);
    assert.deepEqual((await response)[0], payload);
  }));
});
