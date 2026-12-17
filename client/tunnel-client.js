const WebSocket = require('ws');
const net = require('node:net');
const os = require('node:os');
const { MSG, PROTOCOL_VERSION, DATA_TRANSPORT_VERSION, TCP_END, FRAME_REQUEST_BODY, FRAME_RESPONSE_BODY, FRAME_TCP_DATA,
  selectTransport, getTransportVersion, supportsTcpResetAck, receiveControl, decodeDataFrame, sendControl, sendData, writeFrame, discardFrame, cancelStream } = require('../shared/tunnel-v4');
const { createForwardRequest, formatLocalTarget } = require('./local-forwarder');
const { requireSecureServerWebSocketUrl } = require('./server-url');
const { watchServerRoute, createRouteCache, lookupWithCache, isPublicPeer, createRegionRoute } = require('./server-route');

class TunnelClient {
  constructor(options) {
    this.serverUrl = requireSecureServerWebSocketUrl(options.serverUrl, options.fallbackIp);
    this.fallbackIp = options.fallbackIp;
    if (!this.fallbackIp) this.routeCache = createRouteCache(new URL(this.serverUrl), options.routeCachePath);
    this.useFallback = false;
    this.token = options.token || null;
    this.localHost = options.localHost || 'localhost';
    this.localPort = options.localPort;
    this.publicPort = options.publicPort;
    this.clientId = options.clientId || null;
    this.tunnelType = options.tunnelType || 'http';
    this.service = options.service;
    this.publishDomain = options.publishDomain || '';
    this.publishMode = options.publishMode === 'root' ? 'root' : 'subdomain';
    this.desiredSubdomain = String(options.desiredSubdomain || '').trim().toLowerCase();
    this.dataTransportVersions = Array.isArray(options.dataTransportVersions)
      ? options.dataTransportVersions.filter((value) => value === 1 || value === DATA_TRANSPORT_VERSION)
      : [DATA_TRANSPORT_VERSION, 1];
    this.dataTransportVersion = 1;
    this.tcpResetAck = options.tcpResetAck !== false;
    this.dataTransportSelected = false;
    this.ws = null;
    this.subdomain = null;
    this.url = null;
    this.connected = false;
    this.reconnectAttempts = 0;
    this.maxReconnectDelay = 30000;
    this.shouldReconnect = true;
    this.reconnectTimer = null;
    this.serverSilenceTimer = null;

    // Callbacks
    this.onConnected = options.onConnected || (() => {});
    this.onDisconnected = options.onDisconnected || (() => {});
    this.onRequest = options.onRequest || (() => {});
    this.onError = options.onError || (() => {});
    this.onDiagnostic = options.onDiagnostic || (() => {});
    this.onWaiting = options.onWaiting;

    // HTTP: requestId -> active local request/response stream state
    this.requestStreams = new Map();

    // TCP: connId -> net.Socket
    this.tcpSockets = new Map();
  }

  connect() {
    if (!this.shouldReconnect || this.localCheck || (this.ws &&
      (this.ws.readyState === WebSocket.CONNECTING || this.ws.readyState === WebSocket.OPEN))) return;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (!this.onWaiting || this.tunnelType === 'udp') return this._connectServer();

    // Check once before publishing. Never poll a healthy service or send application data.
    const socket = this.localCheck = net.createConnection({ host: this.localHost, port: this.localPort });
    const finish = (error) => {
      if (this.localCheck !== socket) return;
      this.localCheck = null;
      socket.destroy();
      if (!this.shouldReconnect) return;
      if (!error) {
        this.waitingForLocal = false;
        try { this._connectServer(); }
        catch (err) {
          this.shouldReconnect = false;
          this.onError(Object.assign(err, { code: 'ETUNNELSETUP' }));
        }
        return;
      }
      this.reconnectTimer = setTimeout(() => this.connect(), 2000);
      if (!this.waitingForLocal) {
        this.waitingForLocal = true;
        this.onWaiting(formatLocalTarget(this.localHost, this.localPort), error.code || 'unavailable');
      }
    };
    socket.setTimeout(2000, () => finish({ code: 'ETIMEDOUT' }));
    socket.once('error', finish);
    socket.once('connect', () => finish());
  }

  _connectServer() {
    clearTimeout(this.serverSilenceTimer);
    this.serverSilenceTimer = null;
    const url = new URL(this.serverUrl);
    url.searchParams.delete('token');
    const fallback = this.useFallback && this.fallbackIp;
    const region = !fallback && createRegionRoute(url, { cache: this.routeCache, publishDomain: this.publishDomain,
      avoid: this.failedRegion, tunnelType: this.tunnelType, publicPort: this.publicPort, blocked: this.blockedRegions });
    let cached = false;
    let rateLimited = false;
    this.dataTransportVersion = 1;
    this.dataTransportSelected = false;
    const ws = this.ws = new WebSocket(url, {
      headers: this.token ? { Authorization: `Bearer ${this.token}` } : {},
      ...(this.routeCache?.address() && { lookup: lookupWithCache(this.routeCache, () => { cached = true; }) }),
      ...(region && { lookup: region.lookup }),
      // Override only the dial address. Host, TLS SNI and certificate verification keep the original name.
      ...(fallback && {
        family: net.isIP(fallback),
        lookup: (_host, options, done) => process.nextTick(done, null, fallback, options.family),
      }),
      rejectUnauthorized: true,
      handshakeTimeout: 10000,
      maxPayload: 1024 * 1024,
      perMessageDeflate: false,
    });
    const connectedAt = Date.now();
    // Cover DNS and tunnel assignment too. Heartbeats cannot extend this deadline.
    ws.setupTimer = setTimeout(() => {
      if (this.ws !== ws || !this.shouldReconnect || this.dataTransportSelected) return;
      ws.networkFailure = true;
      ws.tunnelFailure = 'Tunnel setup timed out after 15 seconds.';
      ws.terminate();
    }, 15000);
    ws.setupTimer.unref?.();
    ws.once('upgrade', (response) => {
      response.socket.setKeepAlive?.(true, 15000);
      if (fallback) return;
      ws.cachedRoute = cached || region?.cached;
      if (region?.selected) ws.region = { name: region.selected.name, ms: region.selected.ms };
      if (url.protocol === 'wss:' && response.socket.authorized && !response.headers['cf-ray']) {
        ws.directPeer = response.socket.remoteAddress;
        if (this.tunnelType === 'tcp' && isPublicPeer(ws.directPeer)) ws.probeHost = ws.region?.name || url.hostname;
      }
      const stop = watchServerRoute(url, response, this.token, (reason) => {
        if (this.ws !== ws || !this.shouldReconnect || ws.readyState !== ws.OPEN) return;
        this.routeCache?.clear();
        ws.tunnelFailure = reason;
        ws.terminate();
      }, (peer) => {
        if (this.ws === ws && this.connected && peer === ws.directPeer) this.routeCache?.remember(peer);
      });
      if (stop) ws.once('close', stop);
    });

    this.ws.on('open', () => {
      if (this.ws !== ws) return;
      // Request a tunnel
      sendControl(this.ws, {
        type: this.service ? MSG.SERVICE_OPEN : MSG.TUNNEL_OPEN,
        ...(this.service ? { service: this.service } : {}),
        protocolVersion: PROTOCOL_VERSION,
        dataTransportVersions: this.dataTransportVersions,
        tcpResetAck: this.tcpResetAck,
        tunnelType: this.tunnelType,
        localPort: this.localPort,
        ...(ws.probeHost ? { tcpProbe: true } : {}),
        ...(this.publicPort ? { requestedTcpPort: this.publicPort } : {}),
        clientId: this.clientId,
        publishDomain: this.publishDomain || null,
        publishMode: this.publishMode,
        desiredSubdomain: this.desiredSubdomain || null,
        hostname: os.hostname(),
        os: `${os.platform()} ${os.release()} (${os.arch()})`,
      });
    });

    this.ws.on('message', (data, isBinary) => {
      if (this.ws !== ws || ws.readyState !== ws.OPEN) return;
      if (this.dataTransportSelected) this._watchServer(ws);
      if (isBinary) {
        if (this.tunnelType === 'udp') { ws.datagrams?.(data); return; }
        if (this.dataTransportSelected) this._handleBinaryFrame(data);
      } else {
        try {
          const msg = JSON.parse(data.toString());
          this._handleControlMessage(msg);
        } catch (e) {
          this.onError(e);
        }
      }
    });

    this.ws.on('close', (code) => {
      if (region) region.stop();
      clearTimeout(ws.setupTimer);
      ws.probe?.destroy();
      if (this.ws !== ws) return;
      clearTimeout(this.serverSilenceTimer);
      this.serverSilenceTimer = null;
      this.connected = false;
      const activeTcp = this.tcpSockets.size;
      this._clearRequestStreams(new Error('Tunnel WebSocket closed'));
      this._clearTcpSockets();
      if (code === 4001) {
        this.routeCache?.clear();
        // Unauthorized — wrong or missing token, don't reconnect
        this.shouldReconnect = false;
        this.onError(Object.assign(new Error('Unauthorized: invalid or missing token'), { code: 'EUNAUTHORIZED' }));
        return;
      }
      if (this.shouldReconnect) {
        if (!ws.retrySameRoute) {
          if (region?.selected && !rateLimited) this.failedRegion = region.selected;
          this.useFallback = Boolean(this.fallbackIp && !fallback && !rateLimited
            && (ws.networkFailure || (code === 1006 && this.dataTransportSelected && !ws.tunnelFailure)));
        }
        const cause = ws.tunnelFailure || 'WebSocket closed without a local failure reason';
        const message = `Tunnel WebSocket closed (code ${code}); ${cause}; uptime=${Math.round((Date.now() - connectedAt) / 1000)}s activeTCP=${activeTcp} transport=${this.dataTransportVersion}; active TCP sessions were closed.`;
        this.onDiagnostic(message);
        this.onDisconnected({ code, message });
        this._reconnect(rateLimited ? 60000 : 0);
      }
    });

    this.ws.on('error', (err) => {
      if (this.ws !== ws) return;
      this.onDiagnostic(`Tunnel WebSocket error: ${/^[A-Z0-9_]{1,64}$/.test(err.code || '') ? err.code : 'WebSocket error'}`);
      if (/^Unexpected server response: (401|403)$/.test(err.message)) {
        this.routeCache?.clear();
        this.shouldReconnect = false;
        err.code = 'EUNAUTHORIZED';
      } else if (err.message === 'Unexpected server response: 429' || err.code === 'ERATELIMIT') {
        rateLimited = true;
      } else if (['ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH', 'EPIPE'].includes(err.code)
        || err.message === 'Opening handshake has timed out'
        || /^Unexpected server response: (502|503|504|522|523|524)$/.test(err.message)) {
        ws.networkFailure = true;
      }
      this.onError(err);
    });
  }

  _handleControlMessage(msg) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (this.tunnelType === 'udp' && ![MSG.TUNNEL_ASSIGNED,MSG.TUNNEL_ERROR,MSG.PING].includes(msg.type)) return;
    if (this.service && msg.type === MSG.TUNNEL_ASSIGNED &&
      (msg.service !== this.service || msg.tunnelType !== this.tunnelType || msg.dataTransportVersion !== DATA_TRANSPORT_VERSION)) {
      msg = { type: MSG.TUNNEL_ERROR, message: 'Gateway did not confirm the requested service.' };
    }
    if (msg.type === MSG.TCP_PROBE) {
      const ws = this.ws;
      const port = msg.tcpPort;
      // Only the original TLS peer, one empty handshake before assignment, never an arbitrary host.
      if (this.dataTransportSelected || ws.probe || !ws.probeHost || msg.publicHost !== ws.probeHost
        || !Number.isInteger(port) || port < 30001 || port > 40000 || (this.publicPort && port !== this.publicPort)) return;
      ws.probePort = port;
      const probe = ws.probe = net.createConnection({ host: ws.directPeer, port });
      probe.setTimeout(2000, () => probe.destroy());
      probe.once('connect', () => { ws.probeConnected = true; probe.destroy(); });
      probe.once('error', () => probe.destroy());
      return;
    }
    if (!this.dataTransportSelected && msg.type !== MSG.TUNNEL_ASSIGNED && msg.type !== MSG.TUNNEL_ERROR && msg.type !== MSG.PING) return;
    if (msg.type === MSG.TUNNEL_ASSIGNED && msg.tunnelType != null && msg.tunnelType !== this.tunnelType) {
      msg = { type: MSG.TUNNEL_ERROR, message: 'Server assigned a different tunnel type.' };
    }
    if (msg.type === MSG.TUNNEL_ASSIGNED && this.publicPort
      && (msg.tunnelType !== 'tcp' || msg.tcpPort !== this.publicPort || msg.tcpPortReserved !== true)) {
      msg = { type: MSG.TUNNEL_ERROR, message: 'Server did not confirm the reserved public TCP port. Update the server and check the access key reservation.' };
    }
    if (this.ws.region && this.tunnelType === 'tcp' && !this.dataTransportSelected &&
      (msg.type === MSG.TUNNEL_ERROR && msg.code === 'EREGIONTCP' ||
        msg.type === MSG.TUNNEL_ASSIGNED && (!this.ws.probeConnected || !msg.tcpProbeSeen ||
          msg.tcpPort !== this.ws.probePort || msg.publicHost !== this.ws.region.name))) {
      const blocked = this.blockedRegions ||= new Map();
      for (const [ip, until] of blocked) if (until <= Date.now()) blocked.delete(ip);
      blocked.set(this.ws.directPeer, Date.now() + 30000);
      this.ws.tunnelFailure = msg.message || 'Regional TCP check failed. Trying another server.';
      this.ws.terminate();
      return;
    }
    if (msg.type === MSG.TUNNEL_ASSIGNED) {
      const version = msg.dataTransportVersion == null ? 1 : msg.dataTransportVersion;
      const resetAck = version === DATA_TRANSPORT_VERSION && this.tcpResetAck && msg.tcpResetAck === true;
      if ((this.dataTransportSelected && version !== this.dataTransportVersion)
        || (this.dataTransportSelected && resetAck !== supportsTcpResetAck(this.ws))
        || !this.dataTransportVersions.includes(version)) {
        this.shouldReconnect = false;
        this.ws.close(1002, 'Unsupported data transport');
        this.onError(Object.assign(new Error('Server selected an unsupported data transport.'), { code: 'ETUNNELSETUP' }));
        return;
      }
      if (version === DATA_TRANSPORT_VERSION) selectTransport(this.ws, version, { isServer: false,
        tcpResetAck: resetAck });
      this.dataTransportVersion = version;
      this.dataTransportSelected = true;
    }
    if (!receiveControl(this.ws, msg)) return;
    switch (msg.type) {
      case MSG.TUNNEL_ASSIGNED:
        if (this.tunnelType === 'udp' && !this.ws.datagrams) {
          this.ws.datagrams = require('./udp').localDatagrams(this.ws, this.localHost, this.localPort);
        }
        clearTimeout(this.ws.setupTimer);
        this.ws.probe?.destroy();
        if (this.ws.directPeer && !this.ws.cachedRoute) this.routeCache?.remember(this.ws.directPeer);
        else if (!this.ws.directPeer) this.routeCache?.clear();
        this.connected = true;
        this.failedRegion = null;
        this._watchServer(this.ws);
        this.reconnectAttempts = 0;
        this.subdomain = msg.subdomain;
        this.url = msg.url;
        this.onConnected({
          subdomain: msg.subdomain,
          publicHost: msg.publicHost || '',
          publishDomain: msg.publishDomain || this.publishDomain || '',
          publishMode: msg.publishMode || this.publishMode,
          url: msg.url,
          tunnelType: msg.tunnelType,
          ...(this.service && { service:this.service, publisherPriority:msg.publisherPriority }),
          usingFallback: this.useFallback || Boolean(this.ws.cachedRoute),
          region: this.ws.region,
          tcpCheck: this.ws.probe && msg.tcpPort === this.ws.probePort && msg.publicHost === this.ws.probeHost
            ? (msg.tcpProbeSeen === true && this.ws.probeConnected ? 'passed' : 'failed') : 'unchecked',
          dataTransportVersion: this.dataTransportVersion,
          tcpResetAck: supportsTcpResetAck(this.ws),
        });
        break;

      case MSG.TUNNEL_ERROR:
        // A broken link can leave our previous listener alive for up to three 30s heartbeat intervals.
        if (msg.code === 'ETUNNELBUSY' && (this.tunnelType === 'tcp' || this.service) && this.url && !this.dataTransportSelected
          && this.reconnectAttempts > 0 && this.reconnectAttempts <= 10) {
          this.ws.retrySameRoute = true;
          this.ws.tunnelFailure = this.service ? 'Waiting for the previous publisher to disconnect.' : 'Waiting for the previous TCP listener to close.';
          this.ws.terminate();
          break;
        }
        this.shouldReconnect = false;
        if (this.ws && this.ws.readyState === this.ws.OPEN) {
          this.ws.close();
        }
        this.onError(Object.assign(new Error(msg.message || 'Tunnel setup failed'), { code: 'ETUNNELSETUP' }));
        break;

      case MSG.TCP_CONNECT:
        if (this.tunnelType === 'tcp') this._handleTcpConnect(msg.connId);
        break;

      case MSG.TCP_CLOSE:
        this._handleTcpClose(msg.connId);
        break;

      case TCP_END:
        if (getTransportVersion(this.ws) === DATA_TRANSPORT_VERSION) this.tcpSockets.get(msg.connId)?.end();
        break;

      case MSG.REQUEST_START:
        if (this.tunnelType === 'http') this._handleRequestStart(msg);
        break;

      case MSG.STREAM_END:
        if (msg.direction === 'request') {
          this._handleRequestEnd(msg.requestId);
        }
        break;

      case MSG.STREAM_ERROR:
        this._abortRequestStream(msg.requestId, msg.message || 'Request cancelled by server');
        break;

      case MSG.PING:
        sendControl(this.ws, { type: MSG.PONG });
        break;
    }
  }

  _handleBinaryFrame(data) {
    const frame = decodeDataFrame(data, this.ws);
    if (!frame) return;

    if (frame.frameType === FRAME_REQUEST_BODY) {
      const stream = this.requestStreams.get(frame.requestId);
      if (stream && stream.localReq && !stream.localReq.destroyed) {
        if (!writeFrame(this.ws, frame, stream.localReq)) {
          sendControl(this.ws, {type: MSG.STREAM_ERROR, requestId: frame.requestId, message: 'Local request write failed'});
          this._abortRequestStream(frame.requestId, 'Local request write failed');
        }
      } else {
        discardFrame(this.ws, frame);
      }
    } else if (frame.frameType === FRAME_TCP_DATA) {
      const sock = this.tcpSockets.get(frame.requestId);
      if (sock && !sock.destroyed) {
        if (!writeFrame(this.ws, frame, sock)) sock.destroy();
      } else {
        discardFrame(this.ws, frame);
      }
    } else {
      discardFrame(this.ws, frame);
    }
  }

  _handleTcpConnect(connId) {
    if (typeof connId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(connId)) return;
    if (this.tcpSockets.has(connId) || this.tcpSockets.size >= 128) return;
    const modern = getTransportVersion(this.ws) === DATA_TRANSPORT_VERSION;
    const startedAt = Date.now();
    const target = formatLocalTarget(this.localHost, this.localPort);
    const sock = net.createConnection({ host: this.localHost, port: this.localPort, allowHalfOpen: modern });
    let connected = false;
    let socketError = null;
    sock.setNoDelay(true);
    sock.setKeepAlive(true, 30000);
    // RDP/SSH can be healthy while their application stream is idle. The
    // server owns an optional idle policy; keepalive detects dead TCP peers.
    this.tcpSockets.set(connId, sock);

    sock.on('data', (chunk) => {
      if (this.ws && this.ws.readyState === this.ws.OPEN) {
        if (!sendData(this.ws, FRAME_TCP_DATA, connId, chunk, sock)) sock.destroy();
      }
    });

    sock.on('end', () => {
      if (modern) sendControl(this.ws, {type: TCP_END, connId});
    });

    sock.on('close', (hadError) => {
      this.tcpSockets.delete(connId);
      if (!connected && socketError) {
        this.onRequest({ method: 'TCP', path: `failed → ${target}`, statusCode: 502,
          latency: Date.now() - startedAt, error: socketError });
      }
      this.onDiagnostic(`TCP ${connId} closed: ${socketError || (sock._tunnelRemoteReset ? 'remote reset' : sock._tunnelDisconnected ? 'tunnel disconnected' : hadError ? 'socket error' : 'socket closed')}; read=${sock.bytesRead || 0} written=${sock.bytesWritten || 0} eof=${Boolean(sock.readableEnded)} finished=${Boolean(sock.writableFinished)}`);
      if (!sock._tunnelRemoteReset && (hadError || !modern || !sock.readableEnded || !sock.writableFinished)
        && this.ws && this.ws.readyState === this.ws.OPEN) {
        sendControl(this.ws, { type: MSG.TCP_CLOSE, connId });
      }
    });

    sock.once('connect', () => {
      connected = true;
      this.onRequest({ method: 'TCP', path: `connected → ${target}`, statusCode: 200, latency: Date.now() - startedAt });
    });

    sock.on('error', (error) => { socketError = error.code || 'socket error'; }); // close resets once.
  }

  _handleTcpClose(connId) {
    cancelStream(this.ws, connId);
    const sock = this.tcpSockets.get(connId);
    if (sock) {
      sock._tunnelRemoteReset = true;
      sock.destroy();
      this.tcpSockets.delete(connId);
    }
  }

  _handleRequestStart(msg) {
    const { requestId, method, path, headers } = msg;
    if (typeof requestId !== 'string' || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(requestId)) return;
    if (this.requestStreams.has(requestId) || this.requestStreams.size >= 128) {
      sendControl(this.ws, { type: MSG.STREAM_ERROR, requestId, message: 'Too many active requests.' });
      return;
    }
    const forward = createForwardRequest(
      this.localHost,
      this.localPort,
      method,
      path,
      headers
    );

    const stream = {
      requestId,
      method,
      path,
      startedAt: Date.now(),
      localReq: forward.localReq,
      abort: forward.abort,
      reported: false,
    };

    this.requestStreams.set(requestId, stream);
    this._wireLocalResponse(stream, forward.responsePromise);
  }

  _handleRequestEnd(requestId) {
    const stream = this.requestStreams.get(requestId);
    if (stream && stream.localReq && !stream.localReq.destroyed) {
      stream.localReq.end();
    }
  }

  _wireLocalResponse(stream, responsePromise) {
    responsePromise.then((result) => {
      const current = this.requestStreams.get(stream.requestId);
      if (!current) {
        result.bodyStream.destroy();
        return;
      }

      current.responseStream = result.bodyStream;

      if (!this.ws || this.ws.readyState !== this.ws.OPEN) {
        result.bodyStream.destroy();
        this.requestStreams.delete(stream.requestId);
        return;
      }

      const headersSent = sendControl(this.ws, {
        type: MSG.RESPONSE_START,
        requestId: stream.requestId,
        statusCode: result.statusCode,
        headers: result.headers,
      });
      if (!headersSent) {
        this._reportRequest(stream, 502, 'Could not forward response headers');
        this._abortRequestStream(stream.requestId, 'Could not forward response headers');
        return;
      }

      result.bodyStream.on('data', (chunk) => {
        if (this.ws && this.ws.readyState === this.ws.OPEN) {
          if (!sendData(this.ws, FRAME_RESPONSE_BODY, stream.requestId, chunk, result.bodyStream)) {
            result.bodyStream.destroy(new Error('Tunnel response queue limit exceeded'));
          }
        }
      });

      result.bodyStream.on('end', () => {
        if (this.ws && this.ws.readyState === this.ws.OPEN) {
          sendControl(this.ws, { type: MSG.STREAM_END, requestId: stream.requestId });
        }
        this._reportRequest(stream, result.statusCode, null);
        this.requestStreams.delete(stream.requestId);
      });

      result.bodyStream.on('error', (err) => {
        if (this.ws && this.ws.readyState === this.ws.OPEN) {
          sendControl(this.ws, { type: MSG.STREAM_ERROR, requestId: stream.requestId, message: err.message });
        }
        this._reportRequest(stream, 502, err.message);
        this.requestStreams.delete(stream.requestId);
      });
    }).catch((err) => {
      const current = this.requestStreams.get(stream.requestId);
      if (!current) return;

      if (this.ws && this.ws.readyState === this.ws.OPEN) {
        sendControl(this.ws, {
          type: MSG.STREAM_ERROR,
          requestId: stream.requestId,
          message: err.code === 'ECONNREFUSED'
            ? `Connection refused: localhost:${this.localPort}`
            : err.message,
        });
      }

      this._reportRequest(stream, 502, err.message);
      this.requestStreams.delete(stream.requestId);
    });
  }

  _reportRequest(stream, statusCode, error) {
    if (!stream || stream.reported) return;
    stream.reported = true;
    this.onRequest({
      method: stream.method,
      path: stream.path,
      statusCode,
      latency: Date.now() - stream.startedAt,
      error: error || null,
    });
  }

  _abortRequestStream(requestId, message) {
    cancelStream(this.ws, requestId);
    const stream = this.requestStreams.get(requestId);
    if (!stream) return;

    if (stream.abort) {
      stream.abort(new Error(message || 'Request aborted'));
    }
    if (stream.responseStream && !stream.responseStream.destroyed) {
      stream.responseStream.destroy();
    }

    this.requestStreams.delete(requestId);
  }

  _clearRequestStreams(err) {
    for (const [requestId] of this.requestStreams) {
      this._abortRequestStream(requestId, err && err.message);
    }
  }

  _clearTcpSockets() {
    for (const [connId, sock] of this.tcpSockets) {
      sock._tunnelDisconnected = true;
      cancelStream(this.ws, connId);
      sock.destroy();
    }
    this.tcpSockets.clear();
  }

  _watchServer(ws) {
    if (this.serverSilenceTimer?.refresh) {
      this.serverSilenceTimer.refresh();
      return;
    }
    clearTimeout(this.serverSilenceTimer);
    this.serverSilenceTimer = setTimeout(() => {
      this.serverSilenceTimer = null;
      if (this.ws === ws && ws.readyState === ws.OPEN && this.shouldReconnect) {
        ws.tunnelFailure = 'No server messages for 90 seconds; reconnecting.';
        ws.networkFailure = true;
        ws.terminate();
      }
    }, 90000);
    this.serverSilenceTimer.unref?.();
  }

  _reconnect(minDelay = 0) {
    if (!this.shouldReconnect || this.reconnectTimer) return;
    const cap = Math.min(
      1000 * Math.pow(2, Math.min(this.reconnectAttempts, 30)),
      this.maxReconnectDelay
    );
    const delay = minDelay + Math.floor(cap * (0.5 + Math.random() * 0.5));
    this.reconnectAttempts++;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.shouldReconnect) {
        this.connect();
      }
    }, delay);
  }

  disconnect() {
    this.shouldReconnect = false;
    this.localCheck?.destroy();
    this.localCheck = null;
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    clearTimeout(this.serverSilenceTimer);
    this.serverSilenceTimer = null;
    this._clearRequestStreams(new Error('Tunnel disconnected by client'));
    this._clearTcpSockets();
    if (this.ws) {
      clearTimeout(this.ws.setupTimer);
      this.ws.probe?.destroy();
      sendControl(this.ws, { type: MSG.TUNNEL_CLOSE });
      this.ws.close();
    }
  }
}

module.exports = TunnelClient;
