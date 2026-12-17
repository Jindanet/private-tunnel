// The optional peer client uses WSS for authorization, certificate exchange
// and relay. Both peers authenticate the same QUIC connection on either path.
package main

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"math/big"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/url"
	"os"
	"os/signal"
	"strconv"
	"time"

	"github.com/coder/websocket"
	quic "github.com/quic-go/quic-go"
)

type profile struct {
	ServerURL, Token, Role, Service string
	Port                            int
}
type signalMessage struct {
	Type, Protocol, IP string
	Port               int
	Cookie, Cert       []byte
}

func identity() (tls.Certificate, error) {
	pub, key, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return tls.Certificate{}, err
	}
	template := &x509.Certificate{
		SerialNumber: big.NewInt(1), DNSNames: []string{"ptunnel.peer.invalid"},
		NotBefore: time.Now().Add(-5 * time.Minute), NotAfter: time.Now().Add(24 * time.Hour),
		KeyUsage:    x509.KeyUsageDigitalSignature,
		ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth, x509.ExtKeyUsageClientAuth},
	}
	der, err := x509.CreateCertificate(rand.Reader, template, template, pub, key)
	return tls.Certificate{Certificate: [][]byte{der}, PrivateKey: key}, err
}

func mutualTLS(local tls.Certificate, remote []byte) (*tls.Config, error) {
	cert, err := x509.ParseCertificate(remote)
	if err != nil {
		return nil, err
	}
	roots := x509.NewCertPool()
	roots.AddCert(cert)
	return &tls.Config{
		MinVersion: tls.VersionTLS13, NextProtos: []string{"ptunnel-peer-v1"},
		ServerName: "ptunnel.peer.invalid", Certificates: []tls.Certificate{local},
		ClientAuth: tls.RequireAndVerifyClientCert, ClientCAs: roots, RootCAs: roots,
		VerifyConnection: func(cs tls.ConnectionState) error {
			if len(cs.PeerCertificates) != 1 || !bytes.Equal(cs.PeerCertificates[0].Raw, remote) {
				return errors.New("unexpected peer certificate")
			}
			return nil
		},
	}, nil
}

var denied = errors.New("gateway rejected this service or access key")
var bindFailed = errors.New("cannot listen on local port")

func run(ctx context.Context, p profile) error {
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	var serverIP net.IP
	trace := &httptrace.ClientTrace{GotConn: func(info httptrace.GotConnInfo) {
		if addr, ok := info.Conn.RemoteAddr().(*net.TCPAddr); ok {
			serverIP = addr.IP
		}
	}}
	dial, stop := context.WithTimeout(httptrace.WithClientTrace(ctx, trace), 10*time.Second)
	ws, res, err := websocket.Dial(dial, p.ServerURL, &websocket.DialOptions{
		Subprotocols: []string{"ptunnel-peer-v1"},
		HTTPClient: &http.Client{Transport: &http.Transport{TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12}},
			CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }},
		HTTPHeader: http.Header{"Authorization": {"Bearer " + p.Token}},
	})
	stop()
	if err != nil {
		if res != nil && (res.StatusCode == 401 || res.StatusCode == 403) {
			return denied
		}
		return errors.New("peer gateway unavailable")
	}
	defer ws.CloseNow()
	if ws.Subprotocol() != "ptunnel-peer-v1" {
		return denied
	}
	ws.SetReadLimit(4096)
	local, err := identity()
	if err != nil {
		return err
	}
	hello, _ := json.Marshal(map[string]any{"role": p.Role, "service": p.Service, "cert": local.Certificate[0]})
	if err = ws.Write(ctx, websocket.MessageText, hello); err != nil {
		return err
	}
	link := newLink(ctx, ws)
	defer link.Close()
	go link.readSignals(cancel)
	go link.watchGateway()
	var protocol string
	var remote []byte
	wait := time.NewTimer(10 * time.Second)
	defer wait.Stop()
	for remote == nil {
		select {
		case <-ctx.Done():
			if link.rejected.Load() {
				return denied
			}
			return ctx.Err()
		case <-wait.C:
			return errors.New("gateway does not support peer services")
		case msg := <-link.signals:
			switch msg.Type {
			case "ready":
				if protocol != "" || (msg.Protocol != "peer-tcp" && msg.Protocol != "peer-udp") {
					return denied
				}
				protocol = msg.Protocol
				wait.Stop()
				if msg.Port >= 1024 && msg.Port <= 65535 && len(msg.Cookie) == 24 && serverIP.To4() != nil {
					link.startUDP(&net.UDPAddr{IP: serverIP, Port: msg.Port}, msg.Cookie)
				}
				log.Printf("waiting for authorized %s peer on %s", protocol, p.Service)
			case "paired":
				if protocol == "" || len(msg.Cert) == 0 {
					return denied
				}
				remote = msg.Cert
			}
		}
	}
	secure, err := mutualTLS(local, remote)
	if err != nil {
		return err
	}
	qconf := &quic.Config{MaxIncomingStreams: 64, MaxIncomingUniStreams: -1,
		MaxStreamReceiveWindow: 1 << 20, MaxConnectionReceiveWindow: 8 << 20,
		KeepAlivePeriod: 5 * time.Second, MaxIdleTimeout: 20 * time.Second, EnableDatagrams: protocol == "peer-udp",
		DisablePathMTUDiscovery: true, InitialPacketSize: 1200}
	var conn *quic.Conn
	handshake, end := context.WithTimeout(ctx, 12*time.Second)
	defer end()
	if p.Role == "share" {
		listener, e := quic.Listen(link, secure, qconf)
		if e != nil {
			return e
		}
		defer listener.Close()
		conn, err = listener.Accept(handshake)
	} else {
		conn, err = quic.Dial(handshake, link, peerAddr, secure, qconf)
	}
	if err != nil {
		return err
	}
	defer conn.CloseWithError(0, "closing")
	context.AfterFunc(conn.Context(), cancel)
	target := net.JoinHostPort("127.0.0.1", strconv.Itoa(p.Port))
	log.Printf("authenticated QUIC %s %s on %s", protocol, p.Role, target)
	if link.direct.Load() == nil {
		log.Print("using WSS relay")
	}
	if protocol == "peer-udp" {
		return forwardUDP(ctx, conn, p.Role, target)
	}
	return forwardTCP(ctx, conn, p.Role, target)
}

func main() {
	log.SetFlags(0)
	input := bufio.NewReader(io.LimitReader(os.Stdin, 16384))
	line, err := input.ReadBytes('\n')
	var p profile
	if err != nil || json.Unmarshal(line, &p) != nil {
		log.Fatal("launch with ptunnel share or join")
	}
	u, err := url.Parse(p.ServerURL)
	if err != nil || u.User != nil || u.RawQuery != "" || u.Hostname() == "" ||
		!(u.Scheme == "wss" || u.Scheme == "ws" && (u.Hostname() == "localhost" || net.ParseIP(u.Hostname()).IsLoopback())) ||
		(p.Role != "share" && p.Role != "join") || p.Port < 1 || p.Port > 65535 || p.Token == "" {
		log.Fatal("invalid peer profile")
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()
	go func() { input.ReadByte(); stop() }()
	for delay := time.Second; ctx.Err() == nil; {
		started := time.Now()
		err = run(ctx, p)
		if ctx.Err() != nil {
			return
		}
		if errors.Is(err, denied) || errors.Is(err, bindFailed) {
			log.Fatal(err)
		}
		if time.Since(started) > time.Minute {
			delay = time.Second
		}
		fmt.Fprintf(os.Stderr, "Peer offline (%v). Retrying in %v\n", err, delay)
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			return
		}
		delay = min(delay*2, 30*time.Second)
	}
}
