const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { createAccessKeyStore } = require('../server/access-keys');

function location(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ptunnel-access-keys-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, filePath: path.join(directory, 'client-keys.json') };
}

test('issued client keys survive restart while the registry and listings contain no secrets', async (t) => {
  const { directory, filePath } = location(t);
  const store = createAccessKeyStore({ filePath });
  const issued = await Promise.all([store.issue(' Alice '), store.issue('Bob')]);
  assert.notEqual(issued[0].token, issued[1].token);
  assert.notEqual(issued[0].key.id, issued[1].key.id);
  assert.equal(issued[0].key.name, 'Alice');
  const raw = fs.readFileSync(filePath, 'utf8');
  const registry = JSON.parse(raw);
  for (const { key, token } of issued) {
    assert.match(key.id, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/);
    assert.match(token, new RegExp(`^ptk_${key.id}_[A-Za-z0-9_-]{43}$`));
    assert.equal(raw.includes(token), false);
    assert.equal(JSON.stringify(store.list()).includes(token), false);
    assert.equal(JSON.stringify(store.list()).includes('tokenHash'), false);
    assert.equal(registry.keys.find((item) => item.id === key.id).tokenHash, crypto.createHash('sha256').update(token).digest('hex'));
    assert.deepEqual(store.authenticate(token), key);
    assert.deepEqual(createAccessKeyStore({ filePath }).authenticate(token), key);
  }
  const listed = store.list();
  listed[0].name = 'Changed outside the store';
  listed.push({ id: 'external' });
  assert.equal(store.list().length, 2);
  assert.equal(store.list()[0].name, 'Alice');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(filePath).mode & 0o777, 0o600);
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  }
});

test('port counts allocate, resize and persist access-key reservations without taking active listeners', async (t) => {
  const { filePath } = location(t);
  let bindings = [{ port: 30009, keyId: null }];
  const options = { filePath, tcpAllowedPorts: '30000-30009', getTcpBindings: () => bindings };
  let store = createAccessKeyStore(options);
  const [alice, bob, dynamic] = await Promise.all([
    store.issue('Alice', { tcpPortCount: 4 }), store.issue('Bob', { tcpPortCount: 2 }), store.issue('Dynamic'),
  ]);
  assert.deepEqual(alice.key.tcpPorts, [30000, 30001, 30002, 30003]);
  assert.deepEqual(bob.key.tcpPorts, [30004, 30005]);
  assert.equal(store.getTcpPorts(dynamic.key.id), null);
  assert.equal(store.getFreeTcpPortCount(), 3);
  await assert.rejects(store.issue('Too many', { tcpPortCount: 4 }), { maxTcpPortCount: 3, freeTcpPortCount: 3 });
  await assert.rejects(store.setTcpPortCount(alice.key.id, 8), { maxTcpPortCount: 7, freeTcpPortCount: 3 });
  assert.equal(store.list().length, 3);
  assert.deepEqual((await store.setTcpPortCount(alice.key.id, 6)).tcpPorts, [30000, 30001, 30002, 30003, 30006, 30007]);
  bindings = [{ port: 30007, keyId: alice.key.id }, { port: 30009, keyId: dynamic.key.id }];
  assert.deepEqual((await store.setTcpPortCount(alice.key.id, 2)).tcpPorts, [30000, 30007]);
  await assert.rejects(store.setTcpPortCount(alice.key.id, 0), /Stop the active TCP tunnels/);
  await assert.rejects(store.setTcpPortCount(dynamic.key.id, 1), /Stop the active TCP tunnels/);
  store = createAccessKeyStore(options);
  assert.equal(store.getTcpPortOwner(30007), alice.key.id);
  const rotated = await store.rotate(alice.key.id);
  assert.deepEqual(rotated.key.tcpPorts, [30000, 30007]);
  bindings = [];
  assert.equal((await store.setTcpPortCount(alice.key.id, null)).tcpPorts, undefined);
  assert.equal(store.getTcpPortOwner(30007), undefined);
  assert.deepEqual((await store.setTcpPortCount(bob.key.id, 0)).tcpPorts, []);
  assert.equal(store.getTcpPortOwner(30004), undefined);
});

test('explicit TCP lists stay atomic, exclusive and editable across restart and revocation', async (t) => {
  const { filePath } = location(t);
  const sockets = Array.from({ length: 4 }, () => net.createServer());
  t.after(() => sockets.forEach((socket) => { if (socket.listening) socket.close(); }));
  const ports = await Promise.all(sockets.map((socket) => new Promise((resolve, reject) => {
    socket.once('error', reject);
    socket.listen(0, '127.0.0.1', () => resolve(socket.address().port));
  })));
  const [a, b, c, busy] = ports;
  const requested = [c, a, b];
  let bindings = [];
  const options = { filePath, tcpAllowedPorts: ports.join(','), tcpBindHost: '127.0.0.1', getTcpBindings: () => bindings };
  let store = createAccessKeyStore(options);
  await Promise.all(sockets.slice(0, 3).map((socket) => new Promise((resolve) => socket.close(resolve))));
  await assert.rejects(store.issue('Busy', { tcpPorts: [a, busy] }), { customPortError: 'busy', port: busy });
  assert.equal(store.getTcpPortOwner(a), undefined);
  for (const tcpPorts of [[], null, ['40001'], [0], [65536], [a, a], [1024]]) {
    await assert.rejects(store.issue('Invalid', { tcpPorts }), { code: 'EACCESSKEYINPUT' });
  }
  await assert.rejects(store.issue('Mixed', { tcpPorts: [a], tcpPortCount: null }), { customPortError: 'invalid' });
  await assert.rejects(store.issue('Device', { type: 'device', tcpPorts: [a] }), { code: 'EACCESSKEYINPUT' });
  const [first, second] = await Promise.allSettled([
    store.issue('Owner', { tcpPorts: requested }), store.issue('Competitor', { tcpPorts: [a] }),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.reason.customPortError, 'owned');
  const id = first.value.key.id;
  store = createAccessKeyStore(options);
  assert.deepEqual(store.getTcpPorts(id), requested);
  assert.equal(store.list()[0].tcpPortMode, 'custom');
  bindings = [{ port: a, keyId: id }];
  await assert.rejects(store.setTcpPortPolicy(id, { tcpPorts: [c] }), { customPortError: 'active', port: a });
  await assert.rejects(store.setTcpPortPolicy(id, { tcpPorts: [a, busy] }), { customPortError: 'busy', port: busy });
  assert.deepEqual(store.getTcpPorts(id), requested);
  assert.deepEqual((await store.setTcpPortPolicy(id, { tcpPorts: [a, c] })).tcpPorts, [a, c]);
  assert.equal(store.getTcpPortOwner(b), undefined);
  assert.equal((await store.setTcpPortCount(id, 2)).tcpPortMode, undefined);
  assert.equal(createAccessKeyStore(options).list()[0].tcpPortMode, undefined);
  await store.setTcpPortPolicy(id, { tcpPorts: [a, c] });
  bindings = [];
  await store.revoke(id);
  assert.equal(createAccessKeyStore(options).getTcpPortOwner(c), id);
  await store.releaseRevokedTcpPorts(id);
  assert.equal(createAccessKeyStore(options).getTcpPortOwner(c), undefined);
});

test('revoked keys retain TCP reservations across restart until an administrator releases them', async (t) => {
  const { filePath } = location(t);
  let bindings = [];
  const options = { filePath, tcpAllowedPorts: '30000-30002', getTcpBindings: () => bindings };
  let store = createAccessKeyStore(options);
  const { key, token } = await store.issue('Original owner', { tcpPortCount: 2 });
  await assert.rejects(store.releaseRevokedTcpPorts(key.id), /Only revoked client keys/);
  bindings = [{ port: 30000, keyId: key.id }];
  const revoked = await store.revoke(key.id);
  assert.deepEqual(revoked.tcpPorts, [30000, 30001]);
  await assert.rejects(store.releaseRevokedTcpPorts(key.id), /Wait for the revoked key to disconnect/);

  bindings = [];
  store = createAccessKeyStore(options);
  assert.equal(store.authenticate(token), null);
  assert.deepEqual(store.getTcpPorts(key.id), []);
  assert.equal(store.getTcpPortOwner(30000), key.id);
  assert.deepEqual((await store.issue('Another owner', { tcpPortCount: 1 })).key.tcpPorts, [30002]);
  const released = await store.releaseRevokedTcpPorts(key.id);
  assert.equal(released.tcpPorts, undefined);
  assert.equal(released.revokedAt, revoked.revokedAt);
  assert.deepEqual(await store.releaseRevokedTcpPorts(key.id), released);

  store = createAccessKeyStore(options);
  assert.equal(store.authenticate(token), null);
  assert.deepEqual((await store.issue('Next owner', { tcpPortCount: 2 })).key.tcpPorts, [30000, 30001]);
});

test('device secrets persist only as hashes and rotate/revoke together across restarts', async (t) => {
  const { filePath } = location(t);
  let store = createAccessKeyStore({ filePath });
  const issued = await store.issue('sensor', { type: 'device' });
  const desktop = await store.issue('desktop');
  assert.deepEqual(issued.key.type, 'device');
  const raw = fs.readFileSync(filePath, 'utf8');
  assert.equal(raw.includes(issued.token), false);
  assert.equal(raw.includes(issued.visitorToken), false);
  assert.equal(JSON.stringify(store.list()).includes('visitorTokenHash'), false);
  store = createAccessKeyStore({ filePath });
  assert.deepEqual(store.authenticate(issued.token), issued.key);
  assert.equal(store.authenticateVisitor(issued.key.id, issued.visitorToken), true);
  assert.equal(store.authenticateVisitor(issued.key.id, issued.token), false);
  assert.equal(store.authenticateVisitor(desktop.key.id, issued.visitorToken), false);
  const rotated = await store.rotate(issued.key.id);
  assert.equal(rotated.key.id, issued.key.id);
  assert.notEqual(rotated.visitorToken, issued.visitorToken);
  store = createAccessKeyStore({ filePath });
  assert.equal(store.authenticateVisitor(issued.key.id, issued.visitorToken), false);
  assert.equal(store.authenticateVisitor(issued.key.id, rotated.visitorToken), true);
  await store.revoke(issued.key.id);
  store = createAccessKeyStore({ filePath });
  assert.equal(store.authenticateVisitor(issued.key.id, rotated.visitorToken), false);
  assert.equal(store.authenticate(rotated.token), null);
  assert.deepEqual(store.authenticate(desktop.token), desktop.key);
  await assert.rejects(store.issue('bad type', { type: 'unknown' }), { code: 'EACCESSKEYINPUT' });
});

test('device visitor policy is explicit, survives restarts and never bypasses connection keys', async (t) => {
  const { filePath } = location(t);
  let store = createAccessKeyStore({ filePath });
  const device = await store.issue('custom login', { type: 'device', visitorAuth: false });
  const desktop = await store.issue('desktop');
  assert.equal(device.key.visitorAuth, false);
  assert.equal(store.authorizeVisitor(device.key.id), true);
  assert.equal(store.authorizeVisitor(desktop.key.id), false);
  assert.equal(store.authenticate(''), null);
  assert.deepEqual(store.authenticate(device.token), device.key);
  store = createAccessKeyStore({ filePath });
  assert.equal(store.authorizeVisitor(device.key.id), true);
  await store.setVisitorAuth(device.key.id, true);
  store = createAccessKeyStore({ filePath });
  assert.equal(store.authorizeVisitor(device.key.id), false);
  assert.equal(store.authorizeVisitor(device.key.id, device.visitorToken), true);
  await store.setVisitorAuth(device.key.id, false);
  const rotated = await store.rotate(device.key.id);
  assert.equal(rotated.key.visitorAuth, false);
  assert.equal(store.authorizeVisitor(device.key.id), true);
  await store.revoke(device.key.id);
  assert.equal(store.authorizeVisitor(device.key.id), false);
  assert.equal(store.authenticate(rotated.token), null);
  await assert.rejects(store.setVisitorAuth(device.key.id, false), { code: 'EACCESSKEYINPUT' });
  await assert.rejects(store.setVisitorAuth(desktop.key.id, false), { code: 'EACCESSKEYINPUT' });
  await assert.rejects(store.issue('invalid setting', { type: 'device', visitorAuth: 'false' }), { code: 'EACCESSKEYINPUT' });
});

test('rotation preserves the owner and revocation persists without affecting other clients', async (t) => {
  const { filePath } = location(t);
  const store = createAccessKeyStore({ filePath });
  const alice = await store.issue('Alice');
  const bob = await store.issue('Bob');
  const rotated = await store.rotate(alice.key.id);
  assert.equal(rotated.key.id, alice.key.id);
  assert.equal(rotated.key.createdAt, alice.key.createdAt);
  assert.ok(rotated.key.rotatedAt);
  assert.notEqual(rotated.token, alice.token);
  assert.equal(store.authenticate(alice.token), null);
  assert.deepEqual(store.authenticate(rotated.token), rotated.key);
  assert.deepEqual(store.authenticate(bob.token), bob.key);
  const restarted = createAccessKeyStore({ filePath });
  assert.equal(restarted.authenticate(alice.token), null);
  assert.deepEqual(restarted.authenticate(rotated.token), rotated.key);
  const revoked = await restarted.revoke(alice.key.id);
  assert.ok(revoked.revokedAt);
  assert.equal(restarted.authenticate(rotated.token), null);
  assert.deepEqual(await restarted.revoke(alice.key.id), revoked);
  assert.equal(createAccessKeyStore({ filePath }).authenticate(rotated.token), null);
  assert.deepEqual(restarted.authenticate(bob.token), bob.key);
  await assert.rejects(restarted.rotate(alice.key.id), /revoked/);
  assert.equal(await restarted.revoke(crypto.randomUUID()), null);
  assert.equal(await restarted.rotate(crypto.randomUUID()), null);
});

test('invalid credentials and malformed inputs cannot authenticate or create a key', async (t) => {
  const { filePath } = location(t);
  const store = createAccessKeyStore({ filePath });
  for (const name of [null, '', '   ', 'a'.repeat(101), 'Alice\nBob', {}]) {
    await assert.rejects(store.issue(name), { code: 'EACCESSKEYINPUT' });
  }
  const issued = await store.issue('Only client');
  for (const value of [null, {}, '', 'wrong', 'Bearer ' + issued.token, issued.token + 'x', issued.token.replace(/.$/, issued.token.endsWith('A') ? 'B' : 'A')]) {
    assert.equal(store.authenticate(value), null);
  }
  for (const id of ['', '../client-keys.json', {}, 'A'.repeat(36)]) {
    await assert.rejects(store.revoke(id), { code: 'EACCESSKEYINPUT' });
    await assert.rejects(store.rotate(id), { code: 'EACCESSKEYINPUT' });
  }
  assert.equal(store.list().length, 1);
});

test('a malformed or unreadable registry fails closed without replacing its contents', async (t) => {
  const { filePath } = location(t);
  const store = createAccessKeyStore({ filePath });
  await store.issue('Existing owner');
  const good = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const cases = [
    '{broken',
    JSON.stringify({ version: 2, keys: [] }),
    JSON.stringify({ version: 1, keys: {} }),
    JSON.stringify({ ...good, keys: [...good.keys, good.keys[0]] }),
    JSON.stringify({ ...good, keys: [{ ...good.keys[0], tokenHash: 'bad' }] }),
    JSON.stringify({ ...good, keys: [{ ...good.keys[0], token: 'plaintext must not be accepted' }] }),
  ];
  for (const raw of cases) {
    fs.writeFileSync(filePath, raw);
    assert.throws(() => createAccessKeyStore({ filePath }), /registry is invalid/);
    assert.equal(fs.readFileSync(filePath, 'utf8'), raw);
  }
  const deniedFs = { ...fs, readFileSync() { throw Object.assign(new Error('denied'), { code: 'EACCES' }); } };
  assert.throws(() => createAccessKeyStore({ filePath, fileSystem: deniedFs }), /denied/);
});

test('failed atomic writes retain the prior credentials and the mutation queue recovers', async (t) => {
  const { directory, filePath } = location(t);
  let failWrites = false;
  const fileSystem = { ...fs, renameSync(from, to) {
    if (failWrites) throw Object.assign(new Error('simulated storage failure'), { code: 'EIO' });
    fs.renameSync(from, to);
  } };
  const store = createAccessKeyStore({ filePath, fileSystem });
  const original = await store.issue('Original');
  const priorFile = fs.readFileSync(filePath, 'utf8');
  failWrites = true;
  await assert.rejects(store.issue('Not persisted'), /storage failure/);
  await assert.rejects(store.rotate(original.key.id), /storage failure/);
  await assert.rejects(store.revoke(original.key.id), /storage failure/);
  assert.deepEqual(store.list(), [original.key]);
  assert.deepEqual(store.authenticate(original.token), original.key);
  assert.equal(fs.readFileSync(filePath, 'utf8'), priorFile);
  assert.deepEqual(fs.readdirSync(directory), ['client-keys.json']);
  failWrites = false;
  const replacement = await store.rotate(original.key.id);
  assert.equal(store.authenticate(original.token), null);
  assert.deepEqual(store.authenticate(replacement.token), replacement.key);
});
