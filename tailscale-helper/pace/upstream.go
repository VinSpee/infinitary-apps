package pace

import (
	"bufio"
	"context"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"

	"golang.org/x/net/http/httpproxy"
	"golang.org/x/net/proxy"
)

type dialer func(ctx context.Context, network, address string) (net.Conn, error)

// upstream is the proxy the person already uses, read from the run's own
// variables before the relay's take their place.
type upstream struct {
	of func(*url.URL) (*url.URL, error)
}

func firstOf(env func(string) string, names ...string) string {
	for _, name := range names {
		if value := env(name); value != "" {
			return value
		}
	}
	return ""
}

var (
	errProxyKind = errors.New("this computer's proxy setting is one its relay cannot pass on through")
	// A proxy on this computer answers at once however full the link is.
	errProxyHere = errors.New("this computer's proxy runs on the computer itself, which hides how full the link is")
)

func readUpstream(env func(string) string) (upstream, error) {
	all := firstOf(env, "all_proxy", "ALL_PROXY")
	config := httpproxy.Config{
		HTTPProxy:  firstOf(env, "http_proxy", "HTTP_PROXY"),
		HTTPSProxy: firstOf(env, "https_proxy", "HTTPS_PROXY"),
		NoProxy:    firstOf(env, "no_proxy", "NO_PROXY"),
	}
	if config.HTTPProxy == "" {
		config.HTTPProxy = all
	}
	if config.HTTPSProxy == "" {
		config.HTTPSProxy = all
	}
	of := config.ProxyFunc()
	// A name no rule excludes shows whether each setting can be used at all.
	config.NoProxy = ""
	every := config.ProxyFunc()
	for _, scheme := range []string{"http", "https"} {
		via, err := every(&url.URL{Scheme: scheme, Host: "download.invalid"})
		if err != nil {
			return upstream{}, errProxyKind
		}
		if via == nil {
			continue
		}
		switch via.Scheme {
		case "http", "https", "socks5", "socks5h":
		default:
			return upstream{}, errProxyKind
		}
		if onThisComputer(via) {
			return upstream{}, errProxyHere
		}
	}
	return upstream{of: of}, nil
}

func hostPort(u *url.URL) string {
	port := u.Port()
	if port == "" {
		port = map[string]string{"http": "80", "https": "443", "socks5": "1080", "socks5h": "1080"}[u.Scheme]
	}
	return net.JoinHostPort(u.Hostname(), port)
}

type contextDialer struct{ dial dialer }

func (d contextDialer) Dial(network, address string) (net.Conn, error) {
	return d.dial(context.Background(), network, address)
}

func (d contextDialer) DialContext(ctx context.Context, network, address string) (net.Conn, error) {
	return d.dial(ctx, network, address)
}

// tunnel opens address as an encrypted download would: straight, or through
// the person's proxy.
func (u upstream) tunnel(ctx context.Context, dial dialer, address string) (net.Conn, error) {
	via, err := u.of(&url.URL{Scheme: "https", Host: address})
	if err != nil {
		return nil, err
	}
	if via == nil {
		return dial(ctx, "tcp", address)
	}
	if via.Scheme == "socks5" || via.Scheme == "socks5h" {
		var auth *proxy.Auth
		if via.User != nil {
			password, _ := via.User.Password()
			auth = &proxy.Auth{User: via.User.Username(), Password: password}
		}
		socks, err := proxy.SOCKS5("tcp", hostPort(via), auth, contextDialer{dial})
		if err != nil {
			return nil, err
		}
		return socks.(proxy.ContextDialer).DialContext(ctx, "tcp", address)
	}
	conn, err := dial(ctx, "tcp", hostPort(via))
	if err != nil {
		return nil, err
	}
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	if via.Scheme == "https" {
		secure := tls.Client(conn, &tls.Config{ServerName: via.Hostname()})
		if err := secure.HandshakeContext(ctx); err != nil {
			_ = conn.Close()
			return nil, err
		}
		conn = secure
	}
	request := &http.Request{
		Method: http.MethodConnect,
		URL:    &url.URL{Opaque: address},
		Host:   address,
		Header: http.Header{},
	}
	if via.User != nil {
		password, _ := via.User.Password()
		request.Header.Set("Proxy-Authorization",
			"Basic "+base64.StdEncoding.EncodeToString([]byte(via.User.Username()+":"+password)))
	}
	if err := request.Write(conn); err != nil {
		_ = conn.Close()
		return nil, err
	}
	reader := bufio.NewReader(conn)
	answer, err := http.ReadResponse(reader, request)
	if err != nil {
		_ = conn.Close()
		return nil, err
	}
	if answer.StatusCode != http.StatusOK {
		_ = conn.Close()
		return nil, fmt.Errorf("the proxy answered %d", answer.StatusCode)
	}
	if reader.Buffered() > 0 {
		return &readAhead{Conn: conn, reader: reader}, nil
	}
	return conn, nil
}

// readAhead gives back bytes that came right behind a proxy's answer.
type readAhead struct {
	net.Conn
	reader *bufio.Reader
}

func (r *readAhead) Read(b []byte) (int, error) { return r.reader.Read(b) }
func (r *readAhead) CloseWrite() error          { return closeWrite(r.Conn) }
