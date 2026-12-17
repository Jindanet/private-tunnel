package main

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"log"
	"net"
	"net/netip"
	"sync"
	"time"

	quic "github.com/quic-go/quic-go"
)

func forwardTCP(ctx context.Context, conn *quic.Conn, role, target string) error {
	if role == "share" {
		for {
			stream, err := conn.AcceptStream(ctx)
			if err != nil {
				return err
			}
			go func() {
				// Reading the opener also handles servers which speak first (e.g. SSH).
				stream.SetReadDeadline(time.Now().Add(5 * time.Second))
				var marker [1]byte
				if _, err := io.ReadFull(stream, marker[:]); err != nil || marker[0] != 1 {
					reset(stream)
					return
				}
				stream.SetReadDeadline(time.Time{})
				dialer := net.Dialer{Timeout: 4 * time.Second}
				socket, err := dialer.DialContext(ctx, "tcp4", target)
				if err != nil {
					reset(stream)
					return
				}
				bridge(ctx, socket.(*net.TCPConn), stream)
			}()
		}
	}
	addr, err := net.ResolveTCPAddr("tcp4", target)
	if err != nil {
		return err
	}
	listener, err := net.ListenTCP("tcp4", addr)
	if err != nil {
		return fmt.Errorf("%w: %v", bindFailed, err)
	}
	log.Printf("listening on %s", listener.Addr())
	defer listener.Close()
	stop := context.AfterFunc(ctx, func() { listener.Close() })
	defer stop()
	for {
		socket, err := listener.AcceptTCP()
		if err != nil {
			return err
		}
		stream, err := conn.OpenStream()
		if err != nil {
			socket.Close()
			continue
		}
		go func() {
			if _, err := stream.Write([]byte{1}); err != nil {
				reset(stream)
				socket.Close()
				return
			}
			bridge(ctx, socket, stream)
		}()
	}
}

func reset(stream *quic.Stream) {
	stream.CancelRead(1)
	stream.CancelWrite(1)
}

func bridge(ctx context.Context, socket *net.TCPConn, stream *quic.Stream) {
	abort := func() { reset(stream); socket.Close() }
	stop := context.AfterFunc(ctx, abort)
	defer stop()
	defer socket.Close()
	done := make(chan struct{})
	go func() {
		defer close(done)
		if _, err := io.Copy(stream, socket); err != nil {
			abort()
			return
		}
		stream.Close()
	}()
	if _, err := io.Copy(socket, stream); err != nil {
		abort()
	} else {
		socket.CloseWrite()
	}
	<-done
}

const maxPayload = 1100
const maxFlows = 128
const flowIdle = 30 * time.Second

// Prefix each datagram with a per-session flow ID. No destination address
// from the wire is ever used to open a socket.
func forwardUDP(ctx context.Context, conn *quic.Conn, role, target string) error {
	addr, err := net.ResolveUDPAddr("udp4", target)
	if err != nil {
		return err
	}
	if role == "join" {
		return joinUDP(ctx, conn, addr)
	}
	var mu sync.Mutex
	flows := map[uint32]*net.UDPConn{}
	defer func() {
		mu.Lock()
		defer mu.Unlock()
		for _, socket := range flows {
			socket.Close()
		}
	}()
	for {
		data, err := conn.ReceiveDatagram(ctx)
		if err != nil {
			return err
		}
		if len(data) < 4 || len(data) > maxPayload+4 {
			continue
		}
		id := binary.BigEndian.Uint32(data)
		mu.Lock()
		socket := flows[id]
		if socket == nil && len(flows) < maxFlows {
			socket, err = net.DialUDP("udp4", nil, addr)
			if err == nil {
				flows[id] = socket
				socket.SetReadDeadline(time.Now().Add(flowIdle))
				go func() {
					defer func() { socket.Close(); mu.Lock(); delete(flows, id); mu.Unlock() }()
					buf := make([]byte, maxPayload+5)
					binary.BigEndian.PutUint32(buf, id)
					for {
						n, err := socket.Read(buf[4:])
						if err != nil {
							return
						}
						if n <= maxPayload {
							conn.SendDatagram(buf[:4+n])
						}
					}
				}()
			}
		}
		mu.Unlock()
		if socket != nil {
			socket.SetReadDeadline(time.Now().Add(flowIdle))
			socket.Write(data[4:])
		}
	}
}

func joinUDP(ctx context.Context, conn *quic.Conn, addr *net.UDPAddr) error {
	socket, err := net.ListenUDP("udp4", addr)
	if err != nil {
		return fmt.Errorf("%w: %v", bindFailed, err)
	}
	log.Printf("listening on %s", socket.LocalAddr())
	defer socket.Close()
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type flow struct {
		source netip.AddrPort
		last   time.Time
	}
	var mu sync.Mutex
	flows := map[uint32]flow{}
	go func() {
		defer cancel()
		buf := make([]byte, maxPayload+5)
		var next uint32
		for {
			n, source, err := socket.ReadFromUDPAddrPort(buf[4:])
			if err != nil {
				return
			}
			if n > maxPayload {
				continue
			}
			now := time.Now()
			var id uint32
			mu.Lock()
			for key, f := range flows {
				if now.Sub(f.last) >= flowIdle {
					delete(flows, key)
				} else if source == f.source {
					id = key
				}
			}
			if id == 0 && len(flows) < maxFlows {
				next++
				id = next
			}
			if id != 0 {
				flows[id] = flow{source, now}
			}
			mu.Unlock()
			if id == 0 {
				continue
			}
			binary.BigEndian.PutUint32(buf, id)
			conn.SendDatagram(buf[:4+n])
		}
	}()
	for {
		data, err := conn.ReceiveDatagram(ctx)
		if err != nil {
			return err
		}
		if len(data) < 4 || len(data) > maxPayload+4 {
			continue
		}
		mu.Lock()
		f, ok := flows[binary.BigEndian.Uint32(data)]
		mu.Unlock()
		if ok && time.Since(f.last) < flowIdle {
			socket.WriteToUDPAddrPort(data[4:], f.source)
		}
	}
}
