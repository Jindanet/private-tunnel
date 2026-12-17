'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');
const { parse } = require('dotenv');
const { regionConfig, createPublisher, createReplica, regionStorage } = require('../server/regions');
const { setup } = require('../scripts/setup');

const host = 'connect.example.test';
const origin = 'https://control.example.ts.net:8443';
const runtime = { primaryDomain:'admin.example.test', publishDomains:[{domain:'bkk.example.test'}] };
const config = regionConfig({ REGION_HOST:host, REGION_SYNC_URL:origin });

function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ptunnel-setup-'));
  t.after(() => fs.rmSync(directory, { recursive:true, force:true }));
  return directory;
}

test('basic setup needs two names, keeps standalone routing and refuses to overwrite settings', async t => {
  const dir = temp(t);
  const answers = ['admin.example.test','apps.example.test'];
  await setup(dir, undefined, { ask:() => answers.shift() });
  const file = path.join(dir,'.env');
  const initial = fs.readFileSync(file,'utf8');
  assert.deepEqual(parse(initial), { PRIMARY_DOMAIN:'admin.example.test', TUNNEL_DOMAIN:'apps.example.test' });
  assert.equal(regionConfig(parse(initial)), null);
  assert.doesNotMatch(fs.readFileSync(path.join(dir,'data','nginx.example.conf'),'utf8'), /\/auto|8083/);
  await assert.rejects(setup(dir, '--join', {}), /left unchanged/);
  assert.equal(fs.readFileSync(file,'utf8'), initial);
  await assert.rejects(setup(temp(t), undefined, { ask:() => 'foo.test\nTCP_BIND_HOST=1' }), /domain name/);
});

test('primary and join setup share a TLS hostname but keep sync and administration separate', async t => {
  const dir = temp(t);
  const answers = ['admin.example.test',host,origin + '/','off','bkk.example.test'];
  await setup(dir, '--primary', { ask:() => answers.shift() });
  const first = regionConfig(parse(fs.readFileSync(path.join(dir,'.env'))));
  assert.deepEqual(first,config);
  const publisher = createPublisher(first,runtime,{ dataDir:dir });
  const join = await publisher.issue('sg.example.test');
  const other = temp(t);
  await setup(other, '--join', { ask:(_message,fallback,hidden) => hidden ? join : fallback || 'control.sg.example.test' });
  const next = parse(fs.readFileSync(path.join(other,'.env')));
  assert.equal(next.TUNNEL_DOMAIN,'sg.example.test');
  assert.equal(next.TCP_ALLOWED_PORTS,'30001-40000');
  assert.equal(regionConfig(next).host,host);
  const nginx = fs.readFileSync(path.join(other,'data','nginx.example.conf'),'utf8');
  const block = nginx.split('server {').find(block => block.includes('server_name ' + host + ';'));
  assert.match(block,/\/_private-tunnel\/auto/);
  assert.doesNotMatch(block,/admin|8081|8082|8083|ptk_|ts\.net/);
  for (const invalid of ['http://host.test','https://user@host.test','https://host.test/keys','https://host.test?key=value']) {
    assert.throws(() => regionConfig({ REGION_HOST:host, REGION_SYNC_URL:invalid }), /HTTPS/);
  }
  assert.throws(() => regionConfig({ REGION_JOIN:join, ALLOW_SHARED_TUNNEL_TOKEN:'true' }), /per-client/);
  assert.throws(() => regionConfig({ REGION_JOIN:join, REGION_MAX_STALE_SECONDS:'0' }), /STALE/);
  assert.throws(() => regionConfig({ REGION_JOIN:join, TCP_ALLOWED_PORTS:'30000-30002', REGION_TCP_ALLOWED_PORTS:'30003' }), /subset/);
  assert.throws(() => regionConfig({ REGION_JOIN:join, REGION_TCP_ALLOWED_PORTS:'30000' }), /30001-40000/);
  assert.deepEqual(regionConfig(next).ranges, []);
});

test('regional admission checks the least free volume, fails closed and recovers after cleanup', async () => {
  let free = 8000;
  const node = regionConfig({ REGION_HOST:host, REGION_SYNC_URL:origin, REGION_MIN_FREE_MIB:'2048', REGION_PRIORITY:'2',
    REGION_MAX_TUNNELS:'10', REGION_TCP_ALLOWED_PORTS:'30001,31000-31004' });
  const storage = regionStorage(node, { DATA_DIR:'keys', SQLITE_PATH:'slow/tunnel.db' }, async dir => {
    if (free === null) throw new Error('volume unavailable');
    return { bavail:dir.endsWith('slow') ? free : 16000, bsize:1048576 };
  });
  assert.equal(storage.ready(),false);
  for (const size of [8000,2047,null,2048]) {
    free = size;
    await storage.check();
    assert.equal(storage.ready(),size >= 2048);
  }
  assert.deepEqual(storage.status(), {availableMiB:2048,minFreeMiB:2048,priority:2,limit:10,tcp:'30001, 31000-31004'});
});

test('private sync excludes local-only and device secrets, applies rotation, revocation and bounded outage', async t => {
  const publisher = createPublisher(config,runtime,{ dataDir:temp(t) });
  publisher.server.listen(0,'127.0.0.1');
  await once(publisher.server,'listening');
  t.after(() => publisher.server.close());
  const url = 'http://127.0.0.1:' + publisher.server.address().port + '/v1/keys';
  const local = await publisher.keys.issue('private SSH', {tcpPortCount:1});
  assert.deepEqual(local.key.tcpPorts,[30000]);
  const client = await publisher.keys.issue('user', {tcpPortCount:1});
  const device = await publisher.keys.issue('device', {type:'device'});
  const joined = regionConfig({ REGION_JOIN:await publisher.issue('sg.example.test'), REGION_MAX_STALE_SECONDS:'15' });
  const headers = { Authorization:'Bearer ' + joined.token, 'X-PTunnel-Region':joined.name };
  assert.equal((await fetch(url,{ headers:{ ...headers, Authorization:'Bearer ' + client.token } })).status,403);
  assert.equal((await fetch(url,{ headers:{ ...headers, 'X-PTunnel-Region':host } })).status,403);
  const read = async () => {
    const response = await fetch(url,{ headers });
    return { status:response.status, etag:response.headers.get('etag'), data:response.ok ? await response.json() : undefined };
  };
  let reply = await read();
  assert.equal(reply.status,200);
  assert.equal((await fetch(url,{headers:{...headers,'If-None-Match':reply.etag}})).status,304);
  const body = JSON.stringify(reply.data);
  assert.doesNotMatch(body,/ptk_|private SSH|visitorTokenHash/);
  assert.ok(!body.includes(require('node:crypto').createHash('sha256').update(local.token).digest('hex')));
  const changes = [];
  const replica = createReplica(joined,runtime,changed => changes.push(changed),async () => reply);
  t.after(() => replica.stop());
  let tick, expire;
  const timeout = global.setTimeout;
  t.mock.method(global,'setInterval', fn => { tick = fn; return { unref() {} }; });
  t.mock.method(global,'setTimeout', (fn,ms,...args) => {
    if (ms !== 15000) return timeout(fn,ms,...args);
    expire = fn; return { unref() {} };
  });
  assert.equal(replica.ready(),false);
  await replica.start();
  assert.ok(replica.ready());
  assert.equal(replica.keys.authenticate(local.token),null);
  assert.equal(replica.keys.authenticate(device.token),null);
  assert.deepEqual(replica.keys.authenticate(client.token).tcpPorts,[30001]);
  assert.equal(replica.keys.issue,undefined);
  const rotated = await publisher.keys.rotate(client.key.id);
  reply = await read();
  await tick();
  assert.ok(changes.at(-1).has(client.key.id));
  assert.equal(replica.keys.authenticate(client.token),null);
  assert.ok(replica.keys.authenticate(rotated.token));
  const previousDeadline = expire;
  reply = {status:503};
  await tick();
  assert.ok(replica.ready());
  assert.equal(expire,previousDeadline);
  expire();
  assert.equal(replica.ready(),false);
  assert.equal(replica.keys.authenticate(rotated.token),null);
  assert.equal(changes.at(-1),null);
  reply = await read();
  await tick();
  assert.ok(replica.ready());
  await publisher.keys.revoke(client.key.id);
  reply = await read();
  await tick();
  assert.ok(changes.at(-1).has(client.key.id));
  await publisher.revoke(publisher.status().peers[0].id);
  reply = await read();
  await tick();
  assert.equal(reply.status,403);
  assert.equal(replica.ready(),false);
});
