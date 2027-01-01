package pace

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"maps"
	"math/rand/v2"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func none(string) string { return "" }

func testRelay(t testing.TB, change func(*options)) *relay {
	t.Helper()
	up, err := readUpstream(none)
	if err != nil {
		t.Fatal(err)
	}
	o := options{upstream: up, away: func() bool { return true }, paceLoopback: true}
	if change != nil {
		change(&o)
	}
	r, err := newRelay(o)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(r.close)
	return r
}

// open a tunnel as a program does, with whatever it says about itself.
func throughRelay(t testing.TB, r *relay, target string, early []byte) (net.Conn, *bufio.Reader) {
	t.Helper()
	conn, err := net.Dial("tcp", r.listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	fmt.Fprintf(conn, "CONNECT %s HTTP/1.1\r\nHost: %s\r\nProxy-Authorization: Basic %s\r\n\r\n%s",
		target, target, base64.StdEncoding.EncodeToString([]byte(user+":"+r.password)), early)
	reader := bufio.NewReader(conn)
	answer, err := http.ReadResponse(reader, &http.Request{Method: http.MethodConnect})
	if err != nil || answer.StatusCode != http.StatusOK {
		t.Fatalf("no tunnel: %v %v", answer, err)
	}
	return conn, reader
}

// Rule: every byte a server sends reaches the program once and in order, and so
// does every byte the program sends, whatever the speed does meanwhile.
func TestEveryByteArrivesOnceAndInOrder(t *testing.T) {
	const seed, cases = 24998, 120
	for i := range cases {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			t.Parallel()
			pick := rand.New(rand.NewPCG(seed, uint64(i)))
			content := func() []byte {
				b := make([]byte, []int{0, 1, chunk - 1, chunk, chunk + 1, pick.IntN(1 << 20)}[pick.IntN(6)])
				for at := range b {
					b[at] = byte(pick.Uint32())
				}
				return b
			}
			down, up := content(), content()
			plain := pick.IntN(2) == 0
			whole := pick.IntN(4) > 0
			cutAt := pick.IntN(len(down) + 1)
			if whole {
				cutAt = len(down)
			}
			pieces := make([]int, 64)
			for at := range pieces {
				pieces[at] = 1 + pick.IntN(100_000)
			}
			speeds := make([]float64, 64)
			for at := range speeds {
				speeds[at] = []float64{0, Floor, 2e6, 2e7, 2e8}[pick.IntN(5)]
			}

			// Some programs speak before the tunnel answers.
			early := min(len(up), []int{0, 1, 500, 10_000}[pick.IntN(4)])

			listener, err := net.Listen("tcp", "127.0.0.1:0")
			if err != nil {
				t.Fatal(err)
			}
			defer listener.Close()
			heard := make(chan []byte, 1)
			go func() {
				conn, err := listener.Accept()
				if err != nil {
					heard <- nil
					return
				}
				defer conn.Close()
				var in io.Reader = conn
				if plain {
					q, err := http.ReadRequest(bufio.NewReader(conn))
					if err != nil {
						heard <- nil
						return
					}
					in = q.Body
				}
				got := make(chan []byte, 1)
				go func() { b, _ := io.ReadAll(in); got <- b }()
				if plain {
					// A server that answers while it still reads is allowed to, but Go's
					// client then stops sending, so this one reads first.
					b := <-got
					got <- b
					fmt.Fprintf(conn, "HTTP/1.1 200 OK\r\nContent-Length: %d\r\nConnection: close\r\n\r\n", len(down))
				}
				for sent, at := 0, 0; sent < cutAt; at++ {
					n := min(pieces[at%len(pieces)], cutAt-sent)
					if _, err := conn.Write(down[sent : sent+n]); err != nil {
						break
					}
					sent += n
				}
				b := <-got
				if !whole {
					reset(conn)
				}
				heard <- b
			}()

			r := testRelay(t, nil)
			go func() { _ = r.server.Serve(r.listener) }()
			ended := make(chan struct{})
			defer close(ended)
			go func() {
				for at := 0; ; at++ {
					speed := speeds[at%len(speeds)]
					r.meter.set(time.Now(), speed, speed == 0)
					select {
					case <-time.After(3 * time.Millisecond):
					case <-ended:
						return
					}
				}
			}()

			var got []byte
			var failed error
			if plain {
				via, _ := url.Parse(r.url())
				client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(via), DisableKeepAlives: true}}
				answer, err := client.Post("http://"+listener.Addr().String()+"/", "application/octet-stream", bytes.NewReader(up))
				if err != nil {
					failed = err
				} else {
					got, failed = io.ReadAll(answer.Body)
					answer.Body.Close()
				}
			} else {
				conn, reader := throughRelay(t, r, listener.Addr().String(), up[:early])
				defer conn.Close()
				// A program without a keepalive of its own must learn of a cut as well.
				_ = conn.(*net.TCPConn).SetKeepAlive(false)
				_ = conn.SetReadDeadline(time.Now().Add(30 * time.Second))
				go func() {
					_, _ = conn.Write(up[early:])
					_ = conn.(*net.TCPConn).CloseWrite()
				}()
				got, failed = io.ReadAll(reader)
			}
			if sent := <-heard; !bytes.Equal(sent, up) {
				t.Errorf("the server got %d bytes that are not the %d sent", len(sent), len(up))
			}
			if !bytes.Equal(got, down[:min(len(got), len(down))]) || len(got) > cutAt {
				t.Fatalf("the program got %d bytes that are not what the server sent", len(got))
			}
			if whole && (failed != nil || len(got) != len(down)) {
				t.Errorf("a whole download gave %d of %d bytes: %v", len(got), len(down), failed)
			}
			if errors.Is(failed, os.ErrDeadlineExceeded) {
				t.Errorf("a download cut at %d of %d bytes never said so", cutAt, len(down))
			}
			if !whole && failed == nil && !(plain && cutAt == len(down)) {
				t.Errorf("a download cut at %d of %d bytes read as whole", cutAt, len(down))
			}
		})
	}
}

// Rule: the download runs at full speed only on the app's own whole, fresh word
// that nobody is there; anything else counts as in use.
func TestAnythingButAFreshAwayCountsAsInUse(t *testing.T) {
	now := time.UnixMilli(1_800_000_000_000)
	ages := []int64{-3_600_000, -1, 0, 1, 5_999, 6_000, 6_001, 86_400_000}
	words := []string{"away", "in-use", "Away", "awa", "", "away-ish", " away"}
	ends := []string{"\n", "", "\n\n", " \n", "x\n", "\naway 1\n"}
	tried := 0
	for _, word := range words {
		for _, age := range ages {
			for _, end := range ends {
				text := fmt.Sprintf("%s %d%s", word, now.UnixMilli()-age, end)
				want := word == "away" && age >= 0 && age <= 6_000 && end == "\n"
				if got := nobodyThere(text, now); got != want {
					t.Errorf("%q read as away=%v", text, got)
				}
				// Every torn write of it, which can only be a shorter text.
				for cut := range len(text) {
					if nobodyThere(text[:cut], now) && text[:cut] != fmt.Sprintf("away %d\n", now.UnixMilli()-age) {
						t.Errorf("%q, torn from %q, read as away", text[:cut], text)
					}
				}
				tried++
			}
		}
	}
	folder := t.TempDir()
	if readAway("", now) || readAway(folder, now) || readAway(filepath.Join(folder, "gone"), now) {
		t.Error("a missing word read as away")
	}
	path := filepath.Join(folder, presenceFile)
	if err := os.WriteFile(path, fmt.Appendf(nil, "away %d\n", now.UnixMilli()), 0o600); err != nil {
		t.Fatal(err)
	}
	if !readAway(folder, now) {
		t.Error("the app's fresh word was not read")
	}
	if os.Remove(path) != nil || os.Mkdir(path, 0o700) != nil || readAway(folder, now) {
		t.Error("a word that cannot be read counted as away")
	}
	t.Logf("%d words tried", tried)
}

// Rule: the relay never holds a download under 256 KB a second. The speed the
// control asks for never goes under it, in every order of five observations.
func TestTheControlNeverGoesUnderTheFloor(t *testing.T) {
	type event struct {
		over time.Duration
		lost bool
		back bool
		// other is a second server, farther away.
		other bool
	}
	events := []event{{}, {other: true}, {over: 20 * time.Millisecond}, {over: 50 * time.Millisecond}, {over: time.Second}, {lost: true}, {back: true}}
	shares := []float64{0, 0.5, 1}
	const long = 5
	tried := 0
	var walk func(c control, now time.Time, left int)
	walk = func(c control, now time.Time, left int) {
		if !(c.speed >= Floor) {
			t.Fatalf("the control asked for %v", c.speed)
		}
		if left == 0 {
			tried++
			return
		}
		for _, e := range events {
			for _, share := range shares {
				next := c
				next.spans = maps.Clone(c.spans)
				for server, spans := range next.spans {
					next.spans[server] = slices.Clone(spans)
				}
				at := now.Add(time.Second)
				if left%3 == 0 {
					at = now.Add(lookAgain + time.Second)
				}
				flow := share * c.speed
				switch {
				case e.lost:
					next.lost(at, flow)
				case e.back:
					next.returned(at, flow)
				case e.other:
					next.heard(at, "b", 130*time.Millisecond, flow)
				default:
					next.heard(at, "a", 70*time.Millisecond+e.over, flow)
				}
				walk(next, at, left-1)
			}
		}
	}
	walk(newControl(), time.UnixMilli(0), long)
	t.Logf("%d orders of %d observations tried", tried, long)
}

// The same rule for the meter: whatever speeds it was given, and whether or not
// someone left and came back in between, a read waits no longer than the bytes
// it is behind on take at the floor.
func TestTheMeterNeverWaitsLongerThanTheFloor(t *testing.T) {
	speeds := []float64{-1, 0, 1, Floor, 5e6}
	sizes := []int{0, 1, chunk}
	gaps := []time.Duration{0, 20 * time.Millisecond, time.Hour}
	const reads = 3
	tried := 0
	var walk func(plan [][4]int)
	try := func(plan [][4]int) {
		now := time.UnixMilli(0)
		m := newMeter(now)
		owed, ticket := 0.0, 0.0
		check := func() {
			wait, _ := m.left(now, ticket)
			if most := time.Duration(owed/Floor*1e9) + time.Millisecond; wait > most {
				t.Fatalf("%v waits %v for %v bytes, more than %v", plan, wait, owed, most)
			}
		}
		for _, step := range plan {
			gap := gaps[step[2]]
			now = now.Add(gap)
			owed = max(0, owed-gap.Seconds()*Floor)
			if step[3] == 1 {
				m.set(now, speeds[step[0]], true)
				owed = 0
			}
			m.set(now, speeds[step[0]], false)
			// The read before this one may still be waiting.
			check()
			ticket = m.pay(now, sizes[step[1]])
			owed += float64(sizes[step[1]])
			check()
		}
		tried++
	}
	walk = func(plan [][4]int) {
		if len(plan) == reads {
			try(plan)
			return
		}
		for a := range speeds {
			for b := range sizes {
				for c := range gaps {
					for d := range 2 {
						walk(append(plan[:len(plan):len(plan)], [4]int{a, b, c, d}))
					}
				}
			}
		}
	}
	walk(nil)
	t.Logf("%d orders of %d reads tried", tried, reads)
}

// Rule: without this run's password the relay carries nothing and reaches no one.
func TestWithoutThePasswordNothingIsCarried(t *testing.T) {
	var dials atomic.Int64
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "secret") }))
	defer server.Close()
	target := strings.TrimPrefix(server.URL, "http://")
	r := testRelay(t, func(o *options) {
		o.dial = func(ctx context.Context, network, address string) (net.Conn, error) {
			dials.Add(1)
			return (&net.Dialer{}).DialContext(ctx, network, address)
		}
	})
	go func() { _ = r.server.Serve(r.listener) }()
	basic := func(pair string) string { return "Basic " + base64.StdEncoding.EncodeToString([]byte(pair)) }
	credentials := map[string][]string{
		"none":           nil,
		"empty":          {""},
		"no password":    {basic(user + ":")},
		"no name":        {basic(":" + r.password)},
		"another name":   {basic("Download:" + r.password)},
		"shorter":        {basic(user + ":" + r.password[1:])},
		"longer":         {basic(user + ":" + r.password + "0")},
		"no colon":       {basic(user + r.password)},
		"another scheme": {"Bearer " + r.password},
		"not base64":     {"Basic " + user + ":" + r.password},
		"wrong first":    {basic(user + ":x"), basic(user + ":" + r.password)},
		"other header":   nil,
	}
	send := func(method, name string, values []string) *http.Response {
		conn, err := net.Dial("tcp", r.listener.Addr().String())
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = conn.Close() })
		at := "http://" + target + "/"
		if method == http.MethodConnect {
			at = target
		}
		text := fmt.Sprintf("%s %s HTTP/1.1\r\nHost: %s\r\nContent-Length: 0\r\n", method, at, target)
		for _, value := range values {
			text += "Proxy-Authorization: " + value + "\r\n"
		}
		if name == "other header" {
			text += "Authorization: " + basic(user+":"+r.password) + "\r\n"
		}
		_, _ = io.WriteString(conn, text+"\r\n")
		answer, err := http.ReadResponse(bufio.NewReader(conn), &http.Request{Method: method})
		if err != nil {
			t.Fatal(err)
		}
		return answer
	}
	for _, method := range []string{"GET", "HEAD", "POST", "PUT", "DELETE", "OPTIONS", "TRACE", "CONNECT", "BREW"} {
		for name, values := range credentials {
			answer := send(method, name, values)
			if answer.StatusCode != http.StatusProxyAuthRequired || answer.Header.Get("Proxy-Authenticate") == "" {
				t.Errorf("%s with %s answered %d", method, name, answer.StatusCode)
			}
			if dials.Load() != 0 {
				t.Fatalf("%s with %s reached a server", method, name)
			}
		}
		if answer := send(method, "right", []string{basic(user + ":" + r.password)}); answer.StatusCode != http.StatusOK {
			t.Errorf("%s with the password answered %d", method, answer.StatusCode)
		}
		if dials.Swap(0) == 0 && method != "GET" && method != "HEAD" {
			t.Logf("%s reused a connection", method)
		}
	}
}

// link is a queue in front of a link, in virtual time, with a download at the
// control's speed and one card list after another.
type link struct {
	holds float64 // bytes a second
	trip  time.Duration
	// servers take turns as the one timed, each 15 ms farther than the last.
	servers int
	// late is the second whose answer comes back late though the link is not
	// full, or with none never comes back; 0 is no such second.
	late int
	none bool
}

// run measures the download from the second from until the second until.
func (l link) run(paced bool, from, until time.Duration) (quiet, list time.Duration, share float64) {
	const step = 5 * time.Millisecond
	const size = 2_400_000
	alone := l.list()
	c := newControl()
	if !paced {
		c.speed = 1e12
	}
	var took []time.Duration
	now := time.UnixMilli(0)
	queue := 0.0                // the download's bytes waiting
	var window float64 = 14_600 // the list's
	left, wait := 0.0, 8*time.Second
	listQueue, second, got, total, measured := 0.0, 0, 0.0, 0.0, 0.0
	turn := 0
	began := now
	for tick := range int(until / step) {
		now = now.Add(step)
		dt := step.Seconds()
		delay := l.trip + time.Duration((queue+listQueue)/l.holds*1e9)
		// A download with nothing to stop it keeps about a second of queue full.
		queue += min(c.speed*dt, max(0, l.holds*1.0-queue))
		if left > 0 {
			sent := min(left, window/delay.Seconds()*dt)
			left -= sent
			listQueue += sent
			window += sent
		} else if listQueue == 0 {
			if window > 14_600 {
				took = append(took, now.Sub(began)+l.trip)
				window, wait = 14_600, 4*time.Second
			}
			if wait -= step; wait <= 0 {
				left, began = size, now
			}
		}
		if all := queue + listQueue; all > 0 {
			out := min(all, l.holds*dt)
			d := out * queue / all
			queue, listQueue = queue-d, listQueue-(out-d)
			if listQueue < 1 {
				listQueue = 0
			}
			got += d
			if tick > int(from/step) {
				total += d
			}
		}
		if tick > int(from/step) {
			measured += dt
		}
		if second++; second == int(time.Second/step) {
			if paced {
				took := delay + time.Duration(turn)*15*time.Millisecond
				switch at := (tick + 1) / int(time.Second/step); {
				case at != l.late:
					c.heard(now, fmt.Sprint(turn), took, got)
				case l.none:
					c.lost(now, got)
				default:
					c.heard(now, fmt.Sprint(turn), took+200*time.Millisecond, got)
				}
				turn = (turn + 1) % l.servers
			}
			second, got = 0, 0
		}
	}
	slices.Sort(took)
	return alone, took[len(took)/2], total / measured / l.holds
}

// list is one card list on an empty link.
func (l link) list() time.Duration {
	const step = 5 * time.Millisecond
	left, queue, window := 2_400_000.0, 0.0, 14_600.0
	took := l.trip
	for left > 0 || queue > 1 {
		delay := l.trip.Seconds() + queue/l.holds
		sent := min(left, window/delay*step.Seconds())
		left, queue, window = left-sent, queue+sent, window+sent
		queue = max(0, queue-l.holds*step.Seconds())
		took += step
	}
	return took
}

// The bar the relay is built to: beside a download, a 2.4 MB card list typically takes
// at most twice its quiet time, and the download keeps at least half the link.
func TestACardListStaysQuickBesideADownload(t *testing.T) {
	for l, keeps := range map[link]float64{
		{holds: 11.6e6, trip: 68 * time.Millisecond, servers: 1}: 0.5,
		{holds: 11.6e6, trip: 20 * time.Millisecond, servers: 1}: 0.5,
		{holds: 40e6, trip: 30 * time.Millisecond, servers: 1}:   0.5,
		{holds: 11.6e6, trip: 68 * time.Millisecond, servers: 2}: 0.5,
		{holds: 11.6e6, trip: 68 * time.Millisecond, servers: 8}: 0.5,
		// Lists this close together take more of a slow link themselves.
		{holds: 5e6, trip: 100 * time.Millisecond, servers: 1}: 0.4,
	} {
		quiet, list, share := l.run(true, 20*time.Second, 4*time.Minute)
		_, before, _ := l.run(false, 20*time.Second, 4*time.Minute)
		t.Logf("%.1f MB/s, %v, %d servers: %v quiet, %v beside a paced download that keeps %.1f%%, %v beside an unpaced one",
			l.holds/1e6, l.trip, l.servers, quiet, list, share*100, before)
		if list > 2*quiet || share < keeps {
			t.Errorf("missed the bar")
		}
		if before <= 2*quiet {
			t.Errorf("this link shows no difference, so it checks nothing")
		}
	}
}

// One late or lost answer while the download still speeds up says little about
// the link, so it does not leave the download under half of it.
func TestOneLateAnswerDoesNotHoldTheDownloadBack(t *testing.T) {
	for _, none := range []bool{false, true} {
		for late := 1; late <= 15; late++ {
			l := link{holds: 11.6e6, trip: 68 * time.Millisecond, servers: 1, late: late, none: none}
			quiet, list, share := l.run(true, 15*time.Second, time.Minute)
			t.Logf("second %d, lost %v: %v beside a download that keeps %.1f%%", late, none, list, share*100)
			if list > 2*quiet || share < 0.5 {
				t.Errorf("missed the bar")
			}
		}
	}
}

// A server at its own limit fills nothing, so its download is never cut.
func TestASlowServerIsNotCut(t *testing.T) {
	c := newControl()
	now := time.UnixMilli(0)
	for range 300 {
		now = now.Add(time.Second)
		c.heard(now, "a", 70*time.Millisecond, min(c.speed, 700_000))
	}
	if c.speed < 700_000 {
		t.Errorf("a download its server holds at 700 KB/s was held at %.0f", c.speed)
	}
}

// A path that became longer for good, such as a VPN turned on, is learned again.
func TestALongerPathIsLearnedAgain(t *testing.T) {
	c := newControl()
	now := time.UnixMilli(0)
	hear := func(seconds int, took time.Duration) {
		for range seconds {
			now = now.Add(time.Second)
			c.heard(now, "a", took, min(c.speed, 8e6))
		}
	}
	hear(60, 20*time.Millisecond)
	hear(150, 120*time.Millisecond)
	if quiet, _ := c.quiet("a"); quiet != 120*time.Millisecond {
		t.Errorf("the quiet time stayed %v", quiet)
	}
	hear(150, 120*time.Millisecond)
	if c.speed < 3e6 {
		t.Errorf("the download stayed at %.0f", c.speed)
	}
}

// Someone who comes back to a download at full speed leaves it two thirds of
// what it got, whatever its speed was when they left.
func TestComingBackCutsToTwoThirds(t *testing.T) {
	for _, before := range []float64{Floor, firstSpeed, 5e6, 5e7} {
		for _, flow := range []float64{0, 1000, Floor, 2e6, 11.6e6, 1e8} {
			c := newControl()
			c.speed = before
			c.returned(time.UnixMilli(0), flow)
			want := max(Floor, flow*2/3)
			if flow == 0 {
				want = before
			}
			if c.speed != want {
				t.Errorf("a download at %.0f, held to %.0f before, got %.0f", flow, before, c.speed)
			}
		}
	}
}

// One server is timed for as long as it sends about as much as any other.
func TestTheServerTimedStaysWhileItSends(t *testing.T) {
	r := testRelay(t, nil)
	a, b := &paced{relay: r, asked: "a"}, &paced{relay: r, asked: "b"}
	r.conns[a], r.conns[b] = struct{}{}, struct{}{}
	last := ""
	for at, step := range []struct {
		a, b int64
		want string
	}{{0, 0, ""}, {10, 5, "a"}, {10, 20, "a"}, {10, 21, "b"}, {19, 10, "b"}, {5, 0, "a"}, {0, 0, ""}} {
		a.got, b.got = a.got+step.a, b.got+step.b
		if last = r.busiest(last); last != step.want {
			t.Errorf("step %d timed %q, not %q", at, last, step.want)
		}
	}
	clear(r.conns)
}
