package main

import (
	"crypto/tls"
	"crypto/x509"
	"testing"
)

func TestPinIsUniqueToPairedIdentity(t *testing.T) {
	local, err := identity()
	if err != nil {
		t.Fatal(err)
	}
	remote, err := identity()
	if err != nil {
		t.Fatal(err)
	}
	config, err := mutualTLS(local, remote.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	if config.InsecureSkipVerify || config.ClientAuth != tls.RequireAndVerifyClientCert || config.MinVersion != tls.VersionTLS13 {
		t.Fatal("both peers must validate the TLS identity")
	}
	for _, tc := range []struct {
		der     []byte
		allowed bool
	}{{local.Certificate[0], false}, {remote.Certificate[0], true}} {
		leaf, err := x509.ParseCertificate(tc.der)
		if err != nil {
			t.Fatal(err)
		}
		err = config.VerifyConnection(tls.ConnectionState{PeerCertificates: []*x509.Certificate{leaf}})
		if (err == nil) != tc.allowed {
			t.Fatal("peer pin mismatch")
		}
	}
	if _, err := mutualTLS(local, []byte("bad certificate")); err == nil {
		t.Fatal("accepted invalid certificate")
	}
}
