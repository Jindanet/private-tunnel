package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"log"
	"net"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/coder/websocket"
)

// QUIC sees one logical peer. An underlay switch preserves stream offsets,
// authentication and congestion state. Losing the authorized WSS ends the session.
var peerAddr = &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 1}

type link struct {
	ctx        context.Context
	cancel     context.CancelFunc
	ws         *websocket.Conn
	packets    chan []byte
	signals    chan signalMessage
	candidates chan signalMessage
	rejected   atomic.Bool
	udp        *net.UDPConn
	direct     atomic.Pointer[net.UDPAddr]
	mu         sync.Mutex
	deadline   time.Time
	changed    chan struct{}
}

func newLink(parent context.Context, ws *websocket.Conn) *link {
	ctx, cancel := context.WithCancel(parent)
	return &link{ctx: ctx, cancel: cancel, ws: ws, packets: make(chan []byte, 256),
		signals: make(chan signalMessage, 2), candidates: make(chan signalMessage, 2), changed: make(chan struct{})}
}

func (l *link) receive(data []byte) {
	if len(data) == 0 || len(data) > 1452 {
		return
	}
	select {
	case l.packets <- data:
	default:
	}
}

// Loss of the authorization channel must also stop an otherwise healthy direct path.
func (l *link) watchGateway() {
	tick := time.NewTicker(15 * time.Second)
	defer tick.Stop()
	for {
		select {
		case <-l.ctx.Done():
			return
		case <-tick.C:
			ctx, cancel := context.WithTimeout(l.ctx, 8*time.Second)
			err := l.ws.Ping(ctx)
			cancel()
			if err != nil {
				l.cancel()
				return
			}
		}
	}
}

func (l *link) readSignals(cancel context.CancelFunc) {
	defer cancel()
	for {
		kind, data, err := l.ws.Read(l.ctx)
		if err != nil {
			if websocket.CloseStatus(err) == websocket.StatusPolicyViolation || websocket.CloseStatus(err) == 4001 {
				l.rejected.Store(true)
			}
			return
		}
		if kind == websocket.MessageBinary {
			l.receive(data)
			continue
		}
		var msg signalMessage
		if json.Unmarshal(data, &msg) != nil {
			return
		}
		if msg.Type == "candidate" {
			select {
			case l.candidates <- msg:
			default:
			}
		} else {
			select {
			case l.signals <- msg:
			case <-l.ctx.Done():
				return
			}
		}
	}
}

func (l *link) startUDP(server *net.UDPAddr, cookie []byte) {
	local := &net.UDPAddr{}
	if server.IP.IsLoopback() {
		local.IP = server.IP
	}
	udp, err := net.ListenUDP("udp4", local)
	if err != nil {
		return
	}
	l.udp = udp
	go l.discover(udp, server, cookie)
}

func (l *link) discover(udp *net.UDPConn, server *net.UDPAddr, cookie []byte) {
	var candidate *net.UDPAddr
	var nextProbe, nextRegistration, lastAck, nextFullProbe time.Time
	var nonce [32]byte
	buffer := make([]byte, 2048)
	for l.ctx.Err() == nil {
		now := time.Now()
		select {
		case msg := <-l.candidates:
			ip := net.ParseIP(msg.IP).To4()
			if ip != nil && msg.Port >= 1024 && msg.Port <= 65535 && ((ip.IsGlobalUnicast() && !ip.IsPrivate()) ||
				(server.IP.IsLoopback() && ip.IsLoopback())) {
				candidate = &net.UDPAddr{IP: ip, Port: msg.Port}
				lastAck = time.Time{}
				nextProbe = time.Time{}
			}
		default:
		}
		if !now.Before(nextRegistration) {
			udp.WriteToUDP(cookie, server)
			nextRegistration = now.Add(5 * time.Second)
		}
		if l.direct.Load() != nil && now.Sub(lastAck) > 2300*time.Millisecond {
			l.direct.Store(nil)
			log.Print("path: WSS relay")
		}
		if candidate != nil && !now.Before(nextProbe) {
			// Check a full QUIC-sized packet before switching. Keep idle probes small.
			size := 36
			if l.direct.Load() == nil || !now.Before(nextFullProbe) {
				size = 1200
				nextFullProbe = now.Add(30 * time.Second)
			}
			probe := make([]byte, size)
			rand.Read(nonce[:])
			copy(probe, "PTp1")
			copy(probe[4:], nonce[:])
			udp.WriteToUDP(probe, candidate)
			nextProbe = now.Add(time.Second)
		}
		udp.SetReadDeadline(now.Add(250 * time.Millisecond))
		n, addr, err := udp.ReadFromUDP(buffer)
		if err != nil {
			if e, ok := err.(net.Error); ok && e.Timeout() {
				continue
			}
			if l.ctx.Err() != nil {
				return
			}
			time.Sleep(100 * time.Millisecond)
			continue
		}
		if addr.Port == server.Port && addr.IP.Equal(server.IP) && n == 24 {
			proof, _ := json.Marshal(map[string]any{"type": "proof", "challenge": buffer[:n]})
			l.write(websocket.MessageText, proof)
			continue
		}
		if candidate == nil || addr.Port != candidate.Port || !addr.IP.Equal(candidate.IP) {
			continue
		}
		if (n == 1200 || n == 36) && string(buffer[:4]) == "PTp1" {
			copy(buffer, "PTa1")
			udp.WriteToUDP(buffer[:n], addr)
		} else if (n == 1200 || n == 36 && l.direct.Load() != nil) && string(buffer[:4]) == "PTa1" {
			if bytes.Equal(buffer[4:36], nonce[:]) {
				lastAck = time.Now()
				if l.direct.Swap(candidate) == nil {
					log.Print("path: direct UDP")
				}
			}
		} else if n <= 1452 {
			l.receive(bytes.Clone(buffer[:n]))
		}
	}
}

func (l *link) write(kind websocket.MessageType, packet []byte) error {
	ctx, cancel := context.WithTimeout(l.ctx, 4*time.Second)
	defer cancel()
	return l.ws.Write(ctx, kind, packet)
}

func (l *link) WriteTo(data []byte, _ net.Addr) (int, error) {
	if addr := l.direct.Load(); addr != nil {
		if n, err := l.udp.WriteToUDP(data, addr); err == nil {
			return n, nil
		}
		l.direct.Store(nil)
	}
	if err := l.write(websocket.MessageBinary, data); err != nil {
		return 0, err
	}
	return len(data), nil
}

func (l *link) ReadFrom(dst []byte) (int, net.Addr, error) {
	for {
		l.mu.Lock()
		deadline, changed := l.deadline, l.changed
		l.mu.Unlock()
		var timeout <-chan time.Time
		if !deadline.IsZero() {
			timeout = time.After(time.Until(deadline))
		}
		select {
		case data := <-l.packets:
			return copy(dst, data), peerAddr, nil
		case <-l.ctx.Done():
			return 0, nil, net.ErrClosed
		case <-timeout:
			return 0, nil, os.ErrDeadlineExceeded
		case <-changed:
		}
	}
}
func (l *link) SetReadDeadline(t time.Time) error {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.deadline = t
	close(l.changed)
	l.changed = make(chan struct{})
	return nil
}
func (l *link) SetWriteDeadline(time.Time) error { return nil }
func (l *link) SetDeadline(t time.Time) error    { return l.SetReadDeadline(t) }

// Relay-only sessions have no UDP kernel buffers to adjust.
func (l *link) SetReadBuffer(size int) error {
	if l.udp == nil {
		return nil
	}
	return l.udp.SetReadBuffer(size)
}
func (l *link) SetWriteBuffer(size int) error {
	if l.udp == nil {
		return nil
	}
	return l.udp.SetWriteBuffer(size)
}
func (l *link) LocalAddr() net.Addr { return &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 2} }
func (l *link) Close() error {
	l.cancel()
	if l.udp != nil {
		l.udp.Close()
	}
	return nil
}
