// Package pace is the relay one crew download goes through, so that download
// gives way to everything else on its link while someone uses the computer
// (docs/paced-downloads.md). It listens on this computer alone, asks for
// a password made for that run, passes encrypted traffic on unopened and keeps
// no host, address or content.
package pace

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sync"
	"sync/atomic"
	"time"
)

const (
	user = "download"
	// timingEvery is the most often a timing connection is made.
	timingEvery = time.Second
	timingLimit = 3 * time.Second
	askEvery    = 3 * time.Second
	dialLimit   = 60 * time.Second
	// settle is how long a cut download's last bytes get to arrive before its
	// reset: macOS drops a reset that overtakes them, and the program then waits
	// for its own keepalive to learn of the cut.
	settle = 100 * time.Millisecond
	chunk  = 32 * 1024
)

type options struct {
	folder   string
	upstream upstream
	dial     dialer
	// away stands in for the app's word in tests.
	away func() bool
	// paceLoopback lets a test's server on this computer stand for one across a link.
	paceLoopback bool
}

type relay struct {
	options
	password string
	listener net.Listener
	server   *http.Server
	meter    *meter
	stop     chan struct{}
	stopOnce sync.Once

	// used counts the requests that carried the password.
	used atomic.Int64

	mu    sync.Mutex
	conns map[*paced]struct{}
}

func newRelay(o options) (*relay, error) {
	secret := make([]byte, 24)
	if _, err := rand.Read(secret); err != nil {
		return nil, err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return nil, err
	}
	if o.dial == nil {
		o.dial = (&net.Dialer{Timeout: dialLimit}).DialContext
	}
	if o.away == nil {
		folder := o.folder
		o.away = func() bool { return readAway(folder, time.Now()) }
	}
	r := &relay{
		options:  o,
		password: hex.EncodeToString(secret),
		listener: listener,
		meter:    newMeter(time.Now()),
		stop:     make(chan struct{}),
		conns:    map[*paced]struct{}{},
	}
	quiet := log.New(io.Discard, "", 0)
	plain := &httputil.ReverseProxy{
		Rewrite: func(*httputil.ProxyRequest) {},
		Transport: &http.Transport{
			Proxy:               func(q *http.Request) (*url.URL, error) { return o.upstream.of(q.URL) },
			DialContext:         r.pacedDial,
			DisableCompression:  true,
			TLSHandshakeTimeout: dialLimit,
			IdleConnTimeout:     30 * time.Second,
		},
		FlushInterval: -1,
		ErrorLog:      quiet,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			w.WriteHeader(http.StatusBadGateway)
		},
	}
	r.server = &http.Server{
		ErrorLog:          quiet,
		ReadHeaderTimeout: dialLimit,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
			known := r.known(q)
			if known {
				r.used.Add(1)
			}
			switch {
			case !known:
				w.Header().Set("Proxy-Authenticate", `Basic realm="download"`)
				w.Header().Set("Connection", "close")
				w.WriteHeader(http.StatusProxyAuthRequired)
			case q.Method == http.MethodConnect:
				r.connect(w, q)
			case q.URL.Scheme == "http" && q.URL.Host != "":
				q.Header.Del("Proxy-Authorization")
				plain.ServeHTTP(w, q)
			default:
				w.WriteHeader(http.StatusBadRequest)
			}
		}),
	}
	r.meter.set(time.Now(), firstSpeed, r.away())
	return r, nil
}

func (r *relay) url() string {
	return (&url.URL{
		Scheme: "http",
		User:   url.UserPassword(user, r.password),
		Host:   r.listener.Addr().String(),
	}).String()
}

func (r *relay) start() {
	go func() { _ = r.server.Serve(r.listener) }()
	go r.watch()
}

func (r *relay) close() {
	r.stopOnce.Do(func() {
		close(r.stop)
		_ = r.server.Close()
		r.mu.Lock()
		conns := make([]*paced, 0, len(r.conns))
		for conn := range r.conns {
			conns = append(conns, conn)
		}
		r.mu.Unlock()
		for _, conn := range conns {
			_ = conn.Close()
		}
	})
}

// known says whether a request carries this run's name and password.
func (r *relay) known(q *http.Request) bool {
	name, password, ok := (&http.Request{
		Header: http.Header{"Authorization": q.Header.Values("Proxy-Authorization")},
	}).BasicAuth()
	given, want := sha256.Sum256([]byte(name+":"+password)), sha256.Sum256([]byte(user+":"+r.password))
	return subtle.ConstantTimeCompare(given[:], want[:]) == 1 && ok
}

func (r *relay) connect(w http.ResponseWriter, q *http.Request) {
	ctx, cancel := context.WithTimeout(q.Context(), dialLimit)
	server, err := r.upstream.tunnel(ctx, r.pacedDial, q.Host)
	cancel()
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer server.Close()
	client, buffered, err := http.NewResponseController(w).Hijack()
	if err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		return
	}
	defer client.Close()
	if _, err := io.WriteString(client, "HTTP/1.1 200 Connection established\r\n\r\n"); err != nil {
		return
	}
	sent := make(chan error, 1)
	go func() {
		// The server may have read past the request; those bytes go first.
		early := io.LimitReader(buffered, int64(buffered.Reader.Buffered()))
		_, err := io.Copy(server, io.MultiReader(early, client))
		if err == nil {
			err = closeWrite(server)
		}
		if err != nil {
			_ = server.Close()
		}
		sent <- err
	}()
	_, err = io.Copy(client, server)
	if err == nil {
		err = closeWrite(client)
	}
	if err != nil {
		// A cut download must read as cut, never as a whole one.
		_ = server.Close()
		time.Sleep(settle)
		reset(client)
		_ = client.Close()
	}
	<-sent
}

func reset(conn net.Conn) {
	if tcp, ok := conn.(*net.TCPConn); ok {
		_ = tcp.SetLinger(0)
	}
}

func closeWrite(conn net.Conn) error {
	if half, ok := conn.(interface{ CloseWrite() error }); ok {
		return half.CloseWrite()
	}
	return errors.ErrUnsupported
}

// paced is one connection to a server, whose reads the meter covers.
type paced struct {
	net.Conn
	relay *relay
	// asked is the address the connection was made to, with its name resolved.
	asked  string
	ticket float64

	mu   sync.Mutex
	got  int64
	seen int64

	once sync.Once
	gone chan struct{}
}

func (r *relay) pacedDial(ctx context.Context, network, address string) (net.Conn, error) {
	conn, err := r.dial(ctx, network, address)
	if err != nil {
		return nil, err
	}
	asked := conn.RemoteAddr()
	if at, ok := asked.(*net.TCPAddr); ok && at.IP.IsLoopback() && !r.paceLoopback {
		return conn, nil
	}
	p := &paced{Conn: conn, relay: r, asked: asked.String(), gone: make(chan struct{})}
	r.mu.Lock()
	r.conns[p] = struct{}{}
	r.mu.Unlock()
	return p, nil
}

func (p *paced) Read(b []byte) (int, error) {
	p.relay.meter.wait(p.ticket, p.gone)
	if len(b) > chunk {
		b = b[:chunk]
	}
	n, err := p.Conn.Read(b)
	if n > 0 {
		p.ticket = p.relay.meter.pay(time.Now(), n)
		p.mu.Lock()
		p.got += int64(n)
		p.mu.Unlock()
	}
	return n, err
}

func (p *paced) CloseWrite() error { return closeWrite(p.Conn) }

func (p *paced) Close() error {
	p.once.Do(func() {
		close(p.gone)
		p.relay.mu.Lock()
		delete(p.relay.conns, p)
		p.relay.mu.Unlock()
	})
	return p.Conn.Close()
}

// busiest is the server to time: the one that sent the most since this was last
// asked, or the one timed last while it still sends half as much, since only
// times to one server compare.
func (r *relay) busiest(last string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	sums := map[string]int64{}
	best := ""
	for conn := range r.conns {
		conn.mu.Lock()
		sums[conn.asked] += conn.got - conn.seen
		conn.seen = conn.got
		conn.mu.Unlock()
		if sums[conn.asked] > 0 && (best == "" || sums[conn.asked] > sums[best]) {
			best = conn.asked
		}
	}
	if sums[last] > 0 && sums[last]*2 >= sums[best] {
		return last
	}
	return best
}

// time makes one connection to a download's server and closes it unused.
func (r *relay) time(server string, limit time.Duration) (time.Duration, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), limit)
	defer cancel()
	began := time.Now()
	conn, err := r.dial(ctx, "tcp", server)
	took := time.Since(began)
	if err != nil {
		return took, false
	}
	_ = conn.Close()
	return took, true
}

// watch follows whether someone is there and, while someone is, how the link
// answers.
func (r *relay) watch() {
	speed := newControl()
	away := r.away()
	at, got := time.Now(), r.meter.total()
	var asked time.Time
	server := ""
	tick := time.NewTicker(timingEvery)
	defer tick.Stop()
	for {
		now := time.Now()
		if now.Sub(asked) >= askEvery {
			asked = now
			ask(r.folder, now)
		}
		server = r.busiest(server)
		total := r.meter.total()
		flow := 0.0
		if passed := now.Sub(at).Seconds(); passed > 0 {
			flow = float64(total-got) / passed
		}
		at, got = now, total
		was := away
		away = r.away()
		if was && !away {
			speed.returned(now, flow)
			r.meter.set(now, speed.speed, false)
		} else if !away && server != "" {
			limit := timingLimit
			if quiet, known := speed.quiet(server); known {
				limit = min(limit, quiet+time.Second)
			}
			if took, back := r.time(server, limit); back {
				speed.heard(time.Now(), server, took, flow)
			} else {
				speed.lost(time.Now(), flow)
			}
		}
		r.meter.set(time.Now(), speed.speed, away)
		select {
		case <-tick.C:
		case <-r.stop:
			return
		}
	}
}
