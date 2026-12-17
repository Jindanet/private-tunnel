require('dotenv').config();
const http = require('node:http');
const { randomUUID } = require('node:crypto');
const { WebSocketServer } = require('ws');
const TunnelManager = require('./tunnel-manager');
const { handleProxy } = require('./proxy');
const { createDashboard } = require('./dashboard');
const { getLandingHTML } = require('./landing');
const { warnIfNotElevated } = require('./firewall');
const {
  initDatabase,
  getServerSettings,
  getBootstrapPasswordFilePath,
  isUsingLegacyPasswordHash,
  closeDatabase,
} = require('./db');
const { buildRuntimeRoutes, isExactHost, matchManagedHttpHost, normalizeDomain } = require('./routing');
const { isValidTunnelToken, clientIp, createAttemptLimiter, isAdminHost } = require('./security');
const { createAccessKeyStore } = require('./access-keys');
const { startPeerBroker, PEER_PROTOCOL } = require('./peer');
const { regionConfig, checkRegionalDomains, createPublisher, createReplica, regionStorage } = require('./regions');
const { authenticatePrincipal } = require('./tunnel-identity');
const { DeviceBridge } = require('./device-bridge');
const { SUBPROTOCOL: DEVICE_PROTOCOL, MAX_FRAME: DEVICE_MAX_FRAME } = require('../shared/device-protocol');

warnIfNotElevated();

const WS_PORT = process.env.WS_PORT || 8080;
const DASHBOARD_PORT = process.env.DASHBOARD_PORT || 8081;
const PROXY_PORT = process.env.PROXY_PORT || 8082;
const INTERNAL_HOST = process.env.INTERNAL_HOST || '127.0.0.1';
const runtimeConfig = {
  requestIdleTimeoutMs: process.env.HTTP_IDLE_TIMEOUT_MS ?? 30000,
  tcpIdleTimeoutMs: process.env.TCP_IDLE_TIMEOUT_MS ?? 0,
  requireDataTransportV4: process.env.REQUIRE_DATA_TRANSPORT_V4 !== 'false',
  tcpBindHost: process.env.TCP_BIND_HOST || undefined,
  tcpVisitorAllowlist: process.env.TCP_VISITOR_ALLOWLIST || '',
  tcpAllowedPorts: process.env.TCP_ALLOWED_PORTS,
};
let tunnelWebSockets = null;

async function refreshRuntimeConfig() {
  const previousToken = runtimeConfig.tunnelToken;
  let settings;
  try {
    settings = await getServerSettings();
  } catch (error) {
    // A failed mirror write may follow a committed primary key rotation.
    // Without an authoritative reread, stop trusting cached credentials.
    runtimeConfig.tunnelAuthenticationDisabled = true;
    if (tunnelWebSockets) for (const ws of tunnelWebSockets.clients) ws.close(4001, 'Access key could not be verified.');
    throw error;
  }
  Object.assign(runtimeConfig, settings, buildRuntimeRoutes(settings), { tunnelAuthenticationDisabled: false });
  if (tunnelWebSockets && previousToken !== runtimeConfig.tunnelToken) {
    for (const ws of tunnelWebSockets.clients) {
      if (ws.tunnelPrincipal?.kind !== 'client-key') ws.close(4001, 'Access key changed.');
    }
  }
  return runtimeConfig;
}

function isLandingHost(hostname) {
  const host = normalizeDomain(hostname);
  if (!host) return true;
  if (isExactHost(host, runtimeConfig.primaryDomain)) return true;

  const publishDomains = Array.isArray(runtimeConfig.publishDomains) ? runtimeConfig.publishDomains : [];
  return publishDomains.some((entry) => isExactHost(host, entry.domain));
}

async function main() {
  await initDatabase();
  await refreshRuntimeConfig();
  const config = regionConfig(process.env);
  checkRegionalDomains(runtimeConfig, config);
  const keyOptions = { tcpAllowedPorts: runtimeConfig.tcpAllowedPorts, tcpBindHost: runtimeConfig.tcpBindHost,
    getTcpBindings: () => tunnelManager.getTcpBindings() };
  const regions = !config ? null : config.token ? createReplica(config, runtimeConfig, onReplicaChange)
    : createPublisher(config, runtimeConfig, keyOptions);
  const storage = config && regionStorage(config, process.env);
  let storageTimer;
  const accessKeyStore = regions?.keys || createAccessKeyStore(keyOptions);
  if (config) {
    runtimeConfig.regionHost = config.host;
    runtimeConfig.regionReplica = Boolean(config.token);
    runtimeConfig.regionTcpRanges = config.ranges;
  }
  const allowSharedToken = process.env.ALLOW_SHARED_TUNNEL_TOKEN === 'true';
  runtimeConfig.sharedTunnelTokenEnabled = allowSharedToken;

  if (!allowSharedToken) {
    console.log('[Auth] Per-client keys enabled. Issue a client key from admin Settings. Shared tunnel key authentication is disabled.');
  } else if (!runtimeConfig.tunnelToken && process.env.ALLOW_UNAUTHENTICATED_TUNNELS === 'true') {
    console.warn('[Auth] WARNING: Tunnel token is not configured — clients can connect without authentication.');
  } else if (!isValidTunnelToken(runtimeConfig.tunnelToken)) {
    console.warn('[Auth] Tunnel connections are disabled until the access key is replaced in admin Settings (32–4096 characters, randomly generated).');
  } else {
    console.log('[Auth] Token authentication enabled.');
  }

  if (!runtimeConfig.tunnelDomain) {
    console.warn('[Server] WARNING: Tunnel domain is not configured yet. Open the admin UI and finish setup before connecting clients.');
  }

  const bootstrapPasswordFile = getBootstrapPasswordFilePath();
  if (bootstrapPasswordFile) {
    console.warn(`[Dashboard] Initial admin password saved to: ${bootstrapPasswordFile}`);
  }
  if (await isUsingLegacyPasswordHash()) {
    console.warn('[Dashboard] WARNING: This installation uses a legacy password hash. Sign in and rotate it before 2027-01-01 UTC; legacy hash sign-in is disabled after that date.');
  }

  const tunnelManager = new TunnelManager(runtimeConfig, accessKeyStore);
  if (process.env.SERVICES_FILE && runtimeConfig.regionReplica) throw new Error('Named services require a primary gateway.');
  const stopServices = process.env.SERVICES_FILE
    ? await require('./services').startServices(process.env.SERVICES_FILE, tunnelManager) : null;
  const hasPeers = stopServices && [...tunnelManager.services.values()].some(service => service.joiner);
  const peerBroker = hasPeers && await startPeerBroker(tunnelManager.services,
    Number(process.env.PEER_DISCOVERY_PORT || 0), runtimeConfig.tcpBindHost);
  function onReplicaChange(invalid) {
    for (const ws of tunnelWebSockets.clients) {
      if (!invalid) ws.terminate();
      else if (invalid.has(ws.tunnelPrincipal.id)) ws.close(4001, 'Client key revoked or rotated.');
    }
    // A previously dynamic port can become reserved while this node is online.
    for (const { ws, tcpPort } of tunnelManager.getLiveTunnels()) {
      if (!tcpPort || ws.readyState !== ws.OPEN) continue;
      const id = ws.tunnelPrincipal.id;
      const owner = accessKeyStore.getTcpPortOwner(tcpPort);
      const ports = accessKeyStore.getTcpPorts(id);
      if ((owner && owner !== id) || (ports && !ports.includes(tcpPort))) ws.terminate();
    }
  }
  const originId = randomUUID();
  const probeLimiter = createAttemptLimiter({ max: 60 });
  function tunnelPrincipal(req, allowLegacyQuery) {
    if (runtimeConfig.tunnelAuthenticationDisabled || (regions && !regions.ready())) return null;
    const regional = isRegional(req);
    if (!regional && (runtimeConfig.regionReplica || !isAdminHost(req, runtimeConfig.primaryDomain))) return null;
    const principal = authenticatePrincipal(req, {
      accessKeyStore, sharedToken: runtimeConfig.tunnelToken, allowShared: allowSharedToken, allowLegacyQuery,
      allowUnauthenticated: process.env.ALLOW_UNAUTHENTICATED_TUNNELS === 'true',
    });
    return regional && (principal?.clientType === 'device' || regions.localOnly?.has(principal?.id)) ? null : principal;
  }

  function isRegional(req) {
    return Boolean(config && req.url === '/_private-tunnel/auto' && isAdminHost(req, config.host));
  }

  function acceptingRegions() {
    return regions.ready() && storage.ready() && tunnelWebSockets.clients.size < config.limit;
  }
  const regionCapacity = () => ({ ...storage.status(), accepting: acceptingRegions() });

  function isTunnelPath(req) {
    if (isRegional(req)) return true;
    try {
      const { pathname } = new URL(req.url, 'http://localhost');
      return pathname === runtimeConfig.tunnelWsPath || pathname === runtimeConfig.legacyTunnelWsPath;
    } catch { return false; }
  }

  const wsServer = http.createServer((req, res) => {
    if (req.method === 'HEAD' && isRegional(req)) {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!probeLimiter.take(clientIp(req))) { res.writeHead(429).end(); return; }
      if (!acceptingRegions()) { res.writeHead(503).end(); return; }
      const port = req.headers['x-ptunnel-tcp'];
      if (port !== undefined && (!tunnelManager.allowTcpVisitor(clientIp(req)) ||
        !config.ranges.some(([a,b]) => port === 'any' || (/^\d{5}$/.test(port) && Number(port) >= a && Number(port) <= b)))) {
        res.writeHead(503).end(); return;
      }
      const load = Math.floor(10 * tunnelWebSockets.clients.size / config.limit) * 10;
      res.writeHead(204, { 'X-PTunnel-Region': runtimeConfig.tunnelDomain, 'X-PTunnel-Priority': config.priority,
        'X-PTunnel-Load': load }).end();
      return;
    }
    if (req.method === 'GET' && req.headers['x-ptunnel-route-check'] === '1' && isTunnelPath(req)) {
      res.setHeader('Cache-Control', 'private, no-store');
      if (!probeLimiter.take(clientIp(req))) { res.writeHead(429); res.end(); return; }
      const principal = tunnelPrincipal(req, false);
      if (!principal || principal.clientType === 'device') { res.writeHead(401); res.end(); return; }
      res.writeHead(204, { 'X-PTunnel-Origin': originId });
      res.end();
      return;
    }
    res.writeHead(426, { 'Content-Type': 'text/plain' });
    res.end('WebSocket upgrade required');
  });

  const wss = new WebSocketServer({
    noServer: true,
    clientTracking: true,
    perMessageDeflate: false,
    maxPayload: 1024 * 1024,
  });
  const deviceWss = new WebSocketServer({ noServer: true, clientTracking: true, perMessageDeflate: false,
    maxPayload: DEVICE_MAX_FRAME + 8, handleProtocols: (protocols) => protocols.has(DEVICE_PROTOCOL) ? DEVICE_PROTOCOL : false });
  tunnelWebSockets = { get clients() { return new Set([...wss.clients, ...deviceWss.clients]); } };
  const upgradeLimiter = createAttemptLimiter({ max: 60 });
  wss.on('headers', (headers) => headers.push('X-PTunnel-Origin: ' + originId));

  wsServer.on('upgrade', async (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    if (!isTunnelPath(req)) {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    if (!upgradeLimiter.take(clientIp(req))) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nRetry-After: 60\r\n\r\n', () => socket.destroy());
      return;
    }

    const legacy = process.env.ALLOW_LEGACY_QUERY_TOKEN === 'true';
    let principal = tunnelPrincipal(req, legacy);
    if (!principal && regions?.refreshOnMiss && req.headers.authorization?.startsWith('Bearer ptk_')) {
      await regions.refreshOnMiss();
      if (socket.destroyed) return;
      principal = tunnelPrincipal(req, legacy);
    }
    if (regions && (!regions.ready() || (isRegional(req) && !acceptingRegions()))) {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n', () => socket.destroy());
      return;
    }
    if (!principal) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n', () => socket.destroy());
      return;
    }
    const protocols = String(req.headers['sec-websocket-protocol'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    const isDevice = protocols.length === 1 && protocols[0] === DEVICE_PROTOCOL;
    if (protocols.includes(PEER_PROTOCOL) && (!peerBroker || protocols.length !== 1 || isRegional(req)
      || principal.kind !== 'client-key' || principal.clientType === 'device')) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy()); return;
    }
    if ((principal.clientType === 'device') !== isDevice) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n', () => socket.destroy()); return;
    }
    if (tunnelWebSockets.clients.size >= 200) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n', () => socket.destroy());
      return;
    }
    if (principal.kind === 'client-key'
      && [...tunnelWebSockets.clients].filter((ws) => ws.tunnelPrincipal?.id === principal.id).length >= 16) {
      socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n', () => socket.destroy());
      return;
    }

    const selectedServer = isDevice ? deviceWss : wss;
    selectedServer.handleUpgrade(req, socket, head, (ws) => {
      ws.tunnelPrincipal = Object.freeze(principal);
      if (isRegional(req)) ws.regionDomain = runtimeConfig.tunnelDomain;
      selectedServer.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws, req) => {
    ws.on('error', () => {});
    const ip = clientIp(req);
    if (ws.protocol === PEER_PROTOCOL) { peerBroker.attach(ws, ip); return; }

    console.log(`[WS:8080] Tunnel client connected from ${ip}`);
    tunnelManager.handleNewClient(ws, ip);
  });
  deviceWss.on('connection', (ws, req) => {
    ws.on('error', () => {});
    new DeviceBridge(ws, tunnelManager, clientIp(req), accessKeyStore);
  });

  if (regions) {
    await storage.check();
    await regions.start(regionCapacity);
    storageTimer = setInterval(storage.check, 15000);
    storageTimer.unref();
    if (!storage.ready()) console.warn('[Regions] Regional admission is paused. Check data storage and REGION_MIN_FREE_MIB.');
    console.log(`[Regions] Client URL: wss://${config.host}/_private-tunnel/auto`);
  }
  wsServer.listen(WS_PORT, INTERNAL_HOST, () => {
    console.log(`[WS:${WS_PORT}] WebSocket server ready`);
  });

  const dashboardServer = createDashboard(tunnelManager, runtimeConfig, {
    accessKeyStore: config?.token ? null : accessKeyStore,
    regions,
    regionCapacity,
    validateSettings: settings => checkRegionalDomains(settings, config),
    onClientKeyRevoked(id) {
      for (const ws of tunnelWebSockets.clients) {
        if (ws.tunnelPrincipal?.kind === 'client-key' && ws.tunnelPrincipal.id === id) {
          ws.close(4001, 'Client key revoked or rotated.');
        }
      }
    },
    refreshRuntimeConfig,
    ports: {
      wsPort: WS_PORT,
      dashboardPort: DASHBOARD_PORT,
      proxyPort: PROXY_PORT,
    },
  });

  dashboardServer.listen(DASHBOARD_PORT, INTERNAL_HOST, () => {
    console.log(`[Dashboard:${DASHBOARD_PORT}] Dashboard server ready`);
  });

  const proxyServer = http.createServer((req, res) => {
    const host = normalizeDomain(req.headers.host || '');
    const managedHost = matchManagedHttpHost(host, runtimeConfig.publishDomains);

    if (managedHost) {
      handleProxy(req, res, host, tunnelManager);
    } else if (!runtimeConfig.publishDomains?.length || isLandingHost(host)) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end(getLandingHTML(runtimeConfig));
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
    }
  });

  proxyServer.listen(PROXY_PORT, INTERNAL_HOST, () => {
    console.log(`[Proxy:${PROXY_PORT}] HTTP proxy server ready`);
    if (runtimeConfig.primaryDomain) {
      console.log(`[Dashboard] Admin URL: https://${runtimeConfig.primaryDomain}${runtimeConfig.adminBasePath}`);
      console.log(`[Client] WebSocket URL: wss://${runtimeConfig.primaryDomain}${runtimeConfig.tunnelWsPath} (legacy ${runtimeConfig.legacyTunnelWsPath} also accepted)`);
    } else {
      console.log(`[Dashboard] Admin URL: http://<server>:${DASHBOARD_PORT}${runtimeConfig.adminBasePath}`);
    }
    if (runtimeConfig.publishDomains?.length) {
      const summary = runtimeConfig.publishDomains
        .map((entry) => `${entry.domain}${entry.allowSubdomain ? ' [*.subdomain]' : ''}${entry.allowRoot ? ' [root]' : ''}`)
        .join(', ');
      console.log(`[Server] Publish domains: ${summary}`);
    }
    console.log('[Server] All services started successfully');
  });

  for (const server of [wsServer, dashboardServer, proxyServer]) {
    server.headersTimeout = 15000;
    server.requestTimeout = 30000;
  }
  // HTTP uploads and responses are bounded by per-stream inactivity, not total duration.
  proxyServer.requestTimeout = 0;
  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const tunnel of tunnelManager.getLiveTunnels()) tunnelManager._removeTunnel(tunnel.tunnelKey);
    for (const ws of tunnelWebSockets.clients) ws.terminate();
    const deadline = setTimeout(() => process.exit(1), 5000);
    deadline.unref();
    regions?.stop?.();
    stopServices?.();
    peerBroker?.close();
    clearInterval(storageTimer);
    Promise.all([wsServer, dashboardServer, proxyServer, regions?.server].filter(Boolean).map((server) => new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    }))).then(() => closeDatabase()).then(() => { clearTimeout(deadline); process.exit(0); });
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

main().catch((error) => {
  console.error('[Server] Startup failed:', error);
  process.exit(1);
});
