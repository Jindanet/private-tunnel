const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const { parseTcpAllowedPorts, publicTcpPorts } = require('./tcp-ports');

const ID_PATTERN = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const TOKEN_PATTERN = /^ptk_([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})_[A-Za-z0-9_-]{43}$/;
const MAX_KEYS = 10000;

function inputError(message) {
  return Object.assign(new Error(message), { code: 'EACCESSKEYINPUT' });
}

function portError(reason, message, port) {
  return Object.assign(inputError(message), { customPortError: reason, port });
}

function checkLocalPort(port, host) {
  return new Promise((resolve, reject) => {
    const listener = net.createServer((socket) => socket.destroy());
    listener.once('error', () => reject(portError('busy', `The server cannot bind TCP port ${port}.`, port)));
    listener.listen({ port, host, exclusive: true }, () => listener.close(resolve));
  });
}

function validateName(name) {
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 100 || /[\x00-\x1f\x7f]/.test(name)) {
    throw inputError('Client name must contain 1–100 characters without control characters.');
  }
  return name.trim();
}

function validateId(id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw inputError('Invalid client key ID.');
  return id;
}

function isTimestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

function publicKey(key) {
  return { id: key.id, name: key.name, createdAt: key.createdAt, rotatedAt: key.rotatedAt, revokedAt: key.revokedAt,
    ...(key.tcpPorts ? { tcpPorts: [...key.tcpPorts] } : {}),
    ...(key.tcpPortMode ? { tcpPortMode: key.tcpPortMode } : {}),
    ...(key.type === 'device' ? { type: 'device', visitorAuth: key.visitorAuth !== false } : {}) };
}

function indexTcpPorts(keys) {
  const owners = new Map();
  for (const key of keys) {
    if (key.tcpPortMode !== undefined && (key.tcpPortMode !== 'custom' || !key.tcpPorts?.length)) {
      throw new Error('Client access key registry is invalid. Restore a valid registry before starting.');
    }
    if (key.tcpPorts === undefined) continue;
    if (!Array.isArray(key.tcpPorts) || key.type === 'device') {
      throw new Error('Client access key registry is invalid. Restore a valid registry before starting.');
    }
    for (const port of key.tcpPorts) {
      if (!Number.isInteger(port) || port < 1024 || port > 65535 || owners.has(port)) {
        throw new Error('Client access key registry is invalid. Restore a valid registry before starting.');
      }
      owners.set(port, key.id);
    }
  }
  return owners;
}

function hashToken(token) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function readRegistry(filePath, fileSystem) {
  let raw;
  try { raw = fileSystem.readFileSync(filePath, 'utf8'); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  let data;
  try { data = JSON.parse(raw); }
  catch { throw new Error('Client access key registry is invalid. Restore a valid registry before starting.'); }
  return validateRegistry(data);
}

function validateRegistry(data) {
  const allowedFields = ['id', 'name', 'tokenHash', 'createdAt', 'rotatedAt', 'revokedAt', 'type', 'visitorTokenHash', 'visitorAuth', 'tcpPorts', 'tcpPortMode'];
  const ids = new Set();
  if (!data || typeof data !== 'object' || Array.isArray(data) || data.version !== 1
    || Object.keys(data).some((field) => !['version', 'keys'].includes(field))
    || !Array.isArray(data.keys) || data.keys.length > MAX_KEYS) {
    throw new Error('Client access key registry is invalid. Restore a valid registry before starting.');
  }
  for (const key of data.keys) {
    if (!key || typeof key !== 'object' || Array.isArray(key) || !ID_PATTERN.test(key.id || '') || ids.has(key.id)
      || Object.keys(key).some((field) => !allowedFields.includes(field))
      || typeof key.name !== 'string' || !key.name.trim() || key.name.length > 100 || /[\x00-\x1f\x7f]/.test(key.name)
      || !/^[a-f0-9]{64}$/.test(key.tokenHash || '') || !isTimestamp(key.createdAt)
      || !(key.rotatedAt === null || isTimestamp(key.rotatedAt))
      || !(key.type === undefined && key.visitorTokenHash === undefined && key.visitorAuth === undefined
        || key.type === 'device' && /^[a-f0-9]{64}$/.test(key.visitorTokenHash || '')
          && (key.visitorAuth === undefined || typeof key.visitorAuth === 'boolean'))
      || !(key.revokedAt === null || isTimestamp(key.revokedAt))) {
      throw new Error('Client access key registry is invalid. Restore a valid registry before starting.');
    }
    ids.add(key.id);
  }
  return data.keys;
}

// One store owns the registry in one server process. Only successful atomic writes
// replace the authenticated in-memory state; callers never receive stored hashes.
function createAccessKeyStore({ filePath, dataDir, fileSystem = fs, tcpAllowedPorts, tcpBindHost, getTcpBindings = () => [], replica = false,
  onRegistryChange } = {}) {
  const registryPath = path.resolve(filePath || path.join(dataDir || process.env.DATA_DIR || path.join(__dirname, '..', 'data'), 'client-keys.json'));
  let keys = replica ? [] : readRegistry(registryPath, fileSystem);
  let tcpPortOwners = indexTcpPorts(keys);
  const allowedRanges = parseTcpAllowedPorts(tcpAllowedPorts);
  const allowedPortList = allowedRanges.map(([lo, hi]) => lo === hi ? String(lo) : lo + '–' + hi).join(', ');
  let mutationQueue = Promise.resolve();

  // Only an explicitly configured sync publisher receives desktop verifiers.
  function publish() {
    onRegistryChange?.({ version: 1, keys: keys.filter(key => key.type !== 'device').map(key => ({ ...publicKey(key), tokenHash: key.tokenHash })) });
  }
  publish();

  function persist(nextKeys) {
    const nextOwners = indexTcpPorts(nextKeys);
    const directory = path.dirname(registryPath);
    fileSystem.mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') fileSystem.chmodSync(directory, 0o700);
    const temporaryPath = `${registryPath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    let descriptor;
    try {
      descriptor = fileSystem.openSync(temporaryPath, 'wx', 0o600);
      fileSystem.writeFileSync(descriptor, JSON.stringify({ version: 1, keys: nextKeys }, null, 2) + '\n', 'utf8');
      fileSystem.fsyncSync(descriptor);
      fileSystem.closeSync(descriptor);
      descriptor = undefined;
      fileSystem.renameSync(temporaryPath, registryPath);
    } catch (error) {
      if (descriptor !== undefined) try { fileSystem.closeSync(descriptor); } catch {}
      try { fileSystem.unlinkSync(temporaryPath); } catch {}
      throw error;
    }
    keys = nextKeys;
    tcpPortOwners = nextOwners;
    publish();
  }

  function mutate(operation) {
    const result = mutationQueue.then(operation, operation);
    mutationQueue = result.catch(() => {});
    return result;
  }

  function unavailableTcpPorts(bindings) {
    return new Set([...tcpPortOwners.keys(), ...bindings.map((binding) => binding.port)]);
  }

  function getFreeTcpPortCount() {
    const blocked = unavailableTcpPorts([...getTcpBindings()]);
    let count = 0;
    for (const port of publicTcpPorts(allowedRanges)) if (!blocked.has(port)) count++;
    return count;
  }

  function assignTcpPorts(key, count) {
    if (count !== null && (!Number.isInteger(count) || count < 0 || count > 64512)) {
      throw inputError('Enter a TCP port count from 0 to 64512, or choose Dynamic.');
    }
    delete key.tcpPortMode;
    const current = key.tcpPorts || [];
    if (count === key.tcpPorts?.length || (count === null && key.tcpPorts === undefined)) return;
    const bindings = [...getTcpBindings()];
    const inUse = new Set(bindings.filter((binding) => binding.keyId === key.id).map((binding) => binding.port));
    if (inUse.size && (count === null || count < inUse.size || [...inUse].some((port) => !current.includes(port)))) {
      throw inputError('Stop the active TCP tunnels for this key before changing its port policy.');
    }
    if (count === null) { delete key.tcpPorts; return; }

    const ports = current.slice();
    if (ports.length > count) {
      for (let index = ports.length - 1; index >= 0 && ports.length > count; index--) {
        if (!inUse.has(ports[index])) ports.splice(index, 1);
      }
    } else if (ports.length < count) {
      const blocked = unavailableTcpPorts(bindings);
      for (const port of publicTcpPorts(allowedRanges)) {
        if (!blocked.has(port)) ports.push(port);
        if (ports.length === count) break;
      }
      if (ports.length !== count) {
        throw Object.assign(inputError('There are not enough free TCP ports to reserve that count.'), {
          maxTcpPortCount: ports.length, freeTcpPortCount: ports.length - current.length,
          requestedPortReserved: current.includes(count) && allowedRanges.some(([first,last]) => first <= count && count <= last),
        });
      }
    }
    key.tcpPorts = ports;
  }

  function checkBindings(keyId, selected) {
    const active = new Set();
    for (const { keyId: owner, port } of getTcpBindings()) {
      if (owner === keyId) {
        if (!selected.has(port)) throw portError('active', `TCP port ${port} is active on this key.`, port);
        active.add(port);
      } else if (selected.has(port)) {
        throw portError('busy', `TCP port ${port} is already in use.`, port);
      }
    }
    return active;
  }

  async function assignCustomPorts(key, ports, count) {
    if (count !== undefined || !Array.isArray(ports) || !ports.length || ports.length > 64512) {
      throw portError('invalid', 'Specify a nonempty list of TCP port numbers without a port count.');
    }
    const selected = new Set();
    for (const port of ports) {
      if (!Number.isInteger(port) || port < 1024 || port > 65535) throw portError('invalid', 'Use whole TCP port numbers from 1024 to 65535.');
      if (selected.has(port)) throw portError('duplicate', `TCP port ${port} appears twice.`, port);
      if (!allowedRanges.some(([lo, hi]) => lo <= port && port <= hi)) throw portError('outside', `TCP port ${port} is outside TCP_ALLOWED_PORTS.`, port);
      const owner = tcpPortOwners.get(port);
      if (owner && owner !== key.id) throw portError('owned', `TCP port ${port} is reserved by another key.`, port);
      selected.add(port);
    }
    const active = checkBindings(key.id, selected);
    for (const port of selected) {
      if (!active.has(port)) await checkLocalPort(port, tcpBindHost);
    }
    // Tunnel binds are independent of the registry mutation queue.
    checkBindings(key.id, selected);
    key.tcpPorts = [...selected];
    key.tcpPortMode = 'custom';
  }

  function issue(name, { type = 'desktop', visitorAuth = true, tcpPortCount, tcpPorts } = {}) {
    return mutate(async () => {
      if (!['desktop', 'device'].includes(type)) throw inputError('Invalid client key type.');
      if (type === 'device' && (tcpPortCount != null || tcpPorts !== undefined)) throw inputError('TCP port policies are only available for Desktop / CLI keys.');
      if (typeof visitorAuth !== 'boolean' || type !== 'device' && !visitorAuth) throw inputError('Invalid device visitor authentication setting.');
      const checkedName = validateName(name);
      if (keys.length >= MAX_KEYS) throw inputError('The client key registry is full.');
      const id = crypto.randomUUID();
      const token = `ptk_${id}_${crypto.randomBytes(32).toString('base64url')}`;
      const key = { id, name: checkedName, tokenHash: hashToken(token), createdAt: new Date().toISOString(), rotatedAt: null, revokedAt: null };
      if (tcpPorts !== undefined) await assignCustomPorts(key, tcpPorts, tcpPortCount);
      else assignTcpPorts(key, tcpPortCount ?? null);
      const visitorToken = type === 'device' ? `ptv_${crypto.randomBytes(32).toString('base64url')}` : null;
      if (visitorToken) Object.assign(key, { type: 'device', visitorTokenHash: hashToken(visitorToken) });
      if (type === 'device' && !visitorAuth) key.visitorAuth = false;
      persist([...keys, key]);
      return { key: publicKey(key), token, ...(visitorToken ? { visitorToken } : {}) };
    });
  }

  function revoke(id) {
    return mutate(() => {
      validateId(id);
      const key = keys.find((item) => item.id === id);
      if (!key) return null;
      if (key.revokedAt) return publicKey(key);
      const revoked = { ...key, revokedAt: new Date().toISOString() };
      persist(keys.map((item) => item.id === id ? revoked : item));
      return publicKey(revoked);
    });
  }

  function releaseRevokedTcpPorts(id) {
    return mutate(() => {
      validateId(id);
      const key = keys.find((item) => item.id === id);
      if (!key) return null;
      if (!key.revokedAt) throw inputError('Only revoked client keys can release TCP ports here.');
      if (!key.tcpPorts?.length) return publicKey(key);
      if ([...getTcpBindings()].some((binding) => binding.keyId === id)) {
        throw inputError('Wait for the revoked key to disconnect before releasing its TCP ports.');
      }
      const next = { ...key };
      delete next.tcpPorts;
      delete next.tcpPortMode;
      persist(keys.map((item) => item.id === id ? next : item));
      return publicKey(next);
    });
  }

  function rotate(id) {
    return mutate(() => {
      validateId(id);
      const key = keys.find((item) => item.id === id);
      if (!key) return null;
      if (key.revokedAt) throw inputError('A revoked client key cannot be rotated. Issue a new client key instead.');
      const token = `ptk_${id}_${crypto.randomBytes(32).toString('base64url')}`;
      const rotated = { ...key, tokenHash: hashToken(token), rotatedAt: new Date().toISOString() };
      const visitorToken = key.type === 'device' ? `ptv_${crypto.randomBytes(32).toString('base64url')}` : null;
      if (visitorToken) rotated.visitorTokenHash = hashToken(visitorToken);
      persist(keys.map((item) => item.id === id ? rotated : item));
      return { key: publicKey(rotated), token, ...(visitorToken ? { visitorToken } : {}) };
    });
  }

  function authenticate(token) {
    if (typeof token !== 'string') return null;
    const match = TOKEN_PATTERN.exec(token);
    if (!match) return null;
    const key = keys.find((item) => item.id === match[1]);
    if (!key || key.revokedAt) return null;
    const candidate = Buffer.from(hashToken(token), 'hex');
    return crypto.timingSafeEqual(candidate, Buffer.from(key.tokenHash, 'hex')) ? publicKey(key) : null;
  }

  function authenticateVisitor(id, token) {
    const key = keys.find((item) => item.id === id && item.type === 'device' && !item.revokedAt);
    if (!key || typeof token !== 'string' || !/^ptv_[A-Za-z0-9_-]{43}$/.test(token)) return false;
    return crypto.timingSafeEqual(Buffer.from(hashToken(token), 'hex'), Buffer.from(key.visitorTokenHash, 'hex'));
  }
  function authorizeVisitor(id, token) {
    const key = keys.find((item) => item.id === id && item.type === 'device' && !item.revokedAt);
    return Boolean(key && (key.visitorAuth === false || authenticateVisitor(id, token)));
  }
  function setVisitorAuth(id, enabled) {
    return mutate(() => {
      validateId(id);
      if (typeof enabled !== 'boolean') throw inputError('Visitor authentication must be true or false.');
      const key = keys.find((item) => item.id === id);
      if (!key) return null;
      if (key.type !== 'device' || key.revokedAt) throw inputError('Visitor authentication can only be changed for an active device key.');
      if ((key.visitorAuth !== false) === enabled) return publicKey(key);
      const next = { ...key, visitorAuth: enabled };
      persist(keys.map((item) => item.id === id ? next : item));
      return publicKey(next);
    });
  }
  function setTcpPortPolicy(id, { tcpPortCount, tcpPorts }) {
    return mutate(async () => {
      validateId(id);
      const key = keys.find((item) => item.id === id);
      if (!key) return null;
      if (key.type === 'device' || key.revokedAt) throw inputError('TCP port policies are only available for active Desktop / CLI keys.');
      const next = { ...key };
      if (tcpPorts !== undefined) await assignCustomPorts(next, tcpPorts, tcpPortCount);
      else assignTcpPorts(next, tcpPortCount);
      if (next.tcpPorts !== key.tcpPorts || next.tcpPortMode !== key.tcpPortMode) persist(keys.map((item) => item.id === id ? next : item));
      return publicKey(next);
    });
  }

  function getTcpPorts(id) {
    const key = keys.find((item) => item.id === id);
    return key && !key.revokedAt ? (key.tcpPorts ?? null) : [];
  }

  if (replica) return {
    authenticate, getTcpPorts, getTcpPortOwner: (port) => tcpPortOwners.get(port),
    replace(registry) {
      const next = validateRegistry(registry);
      if (next.some(key => key.type === 'device')) throw new Error('Device keys cannot be replicated.');
      const owners = indexTcpPorts(next);
      const byId = new Map(next.map(key => [key.id, key]));
      const invalid = new Set(keys.filter(key => {
        const updated = byId.get(key.id);
        return !updated || updated.revokedAt || updated.tokenHash !== key.tokenHash;
      }).map(key => key.id));
      keys = next;
      tcpPortOwners = owners;
      return invalid;
    },
  };

  return { list: () => keys.map(publicKey), issue, revoke, releaseRevokedTcpPorts, rotate, authenticate, authenticateVisitor, authorizeVisitor,
    setVisitorAuth, setTcpPortPolicy, setTcpPortCount: (id, tcpPortCount) => setTcpPortPolicy(id, { tcpPortCount }),
    allowedPortList, getTcpPorts, getFreeTcpPortCount, getTcpPortOwner: (port) => tcpPortOwners.get(port) };
}

module.exports = { createAccessKeyStore };
