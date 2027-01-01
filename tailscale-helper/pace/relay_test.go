package pace

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
)

func TestMain(m *testing.M) {
	if os.Getenv("PACE_TEST_MAIN") != "" {
		os.Exit(Main(os.Args[1:]))
	}
	os.Exit(m.Run())
}

func environment(pairs ...string) func(string) string {
	return func(name string) string {
		for i := 0; i < len(pairs); i += 2 {
			if pairs[i] == name {
				return pairs[i+1]
			}
		}
		return ""
	}
}

func TestADownloadKeepsToThePersonsProxy(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { fmt.Fprint(w, "hello") }))
	defer server.Close()
	target := strings.TrimPrefix(server.URL, "http://")
	var seen atomic.Pointer[string]
	theirs := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, q *http.Request) {
		text := q.Method + " " + q.Host + " " + q.Header.Get("Proxy-Authorization")
		seen.Store(&text)
		if q.Method != http.MethodConnect {
			fmt.Fprint(w, "from their proxy")
			return
		}
		out, err := net.Dial("tcp", target)
		if err != nil {
			t.Error(err)
			return
		}
		in, _, _ := http.NewResponseController(w).Hijack()
		// The answer and the server's first bytes may come in one packet.
		_, _ = io.WriteString(in, "HTTP/1.1 200 OK\r\n\r\n")
		go func() { _, _ = io.Copy(out, in); _ = out.(*net.TCPConn).CloseWrite() }()
		_, _ = io.Copy(in, out)
		_ = in.Close()
	}))
	defer theirs.Close()
	at := strings.TrimPrefix(theirs.URL, "http://")

	// A proxy on this computer is refused below, so this one stands under a name.
	up, err := readUpstream(environment("https_proxy", "http://me:word@their.proxy:3128", "HTTP_PROXY", "their.proxy:3128",
		"NO_PROXY", "straight.test"))
	if err != nil {
		t.Fatal(err)
	}
	var dialed []string
	r := testRelay(t, func(o *options) {
		o.upstream = up
		o.dial = func(_ context.Context, _, address string) (net.Conn, error) {
			dialed = append(dialed, address)
			if address == "their.proxy:3128" {
				return net.Dial("tcp", at)
			}
			return net.Dial("tcp", target)
		}
	})
	go func() { _ = r.server.Serve(r.listener) }()

	conn, reader := throughRelay(t, r, "far.test:443", nil)
	fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n")
	answer, err := http.ReadResponse(reader, nil)
	if err != nil {
		t.Fatal(err)
	}
	if body, _ := io.ReadAll(answer.Body); string(body) != "hello" {
		t.Errorf("got %q", body)
	}
	if got := *seen.Load(); got != "CONNECT far.test:443 Basic bWU6d29yZA==" {
		t.Errorf("their proxy was asked %q", got)
	}

	via, _ := url.Parse(r.url())
	client := &http.Client{Transport: &http.Transport{Proxy: http.ProxyURL(via)}}
	get := func(at string) string {
		answer, err := client.Get(at)
		if err != nil {
			t.Fatal(err)
		}
		defer answer.Body.Close()
		body, _ := io.ReadAll(answer.Body)
		return string(body)
	}
	if got := get("http://far.test/"); got != "from their proxy" {
		t.Errorf("got %q", got)
	}
	if got := *seen.Load(); got != "GET far.test " {
		t.Errorf("their proxy was asked %q; the relay's own password must not reach it", got)
	}
	if got := get("http://straight.test/"); got != "hello" {
		t.Errorf("got %q", got)
	}
	if want := []string{"their.proxy:3128", "their.proxy:3128", "straight.test:80"}; !slices.Equal(dialed, want) {
		t.Errorf("reached %v", dialed)
	}
}

func TestAProxyTheRelayCannotFollowIsSaid(t *testing.T) {
	for setting, want := range map[string]error{
		"http://127.0.0.1:7890":    errProxyHere,
		"socks5h://localhost:7890": errProxyHere,
		"ftp://their.proxy:1":      errProxyKind,
		"socks4://their.proxy:1":   errProxyKind,
		"socks5://their.proxy:1":   nil,
		"https://their.proxy":      nil,
		"":                         nil,
	} {
		if _, err := readUpstream(environment("ALL_PROXY", setting)); err != want {
			t.Errorf("%q gave %v", setting, err)
		}
	}
}

func paceCommand(t *testing.T, args ...string) *exec.Cmd {
	t.Helper()
	command := exec.Command(os.Args[0], args...)
	command.Env = append(os.Environ(), "PACE_TEST_MAIN=1", "HTTP_PROXY=", "http_proxy=", "HTTPS_PROXY=", "https_proxy=",
		"ALL_PROXY=", "all_proxy=", "NO_PROXY=mine.test", "KEPT=yes")
	return command
}

func TestAProgramRunsAsItself(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows starts the program from the run's script")
	}
	folder := t.TempDir()
	plain := filepath.Join(folder, "plain")
	if err := os.WriteFile(plain, []byte("echo no interpreter; exit 4\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	shut := filepath.Join(folder, "shut")
	if err := os.WriteFile(shut, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		program []string
		in, out string
		code    int
	}{
		{[]string{"/bin/sh", "-c", `cat; echo "$KEPT $INFINITARY_DOWNLOAD_PACED $NODE_USE_ENV_PROXY $NO_PROXY $1"; exit 3`, "sh", "a b"},
			"in ", "in yes 1 1 localhost,127.0.0.1,::1 a b\n", 3},
		{[]string{"/bin/sh", "-c", `[ "$http_proxy" = "$HTTPS_PROXY" ] && case $all_proxy in http://download:*@127.0.0.1:*) echo ok ;; esac`}, "", "ok\n", 0},
		{[]string{plain}, "", "no interpreter\n", 4},
		{[]string{"no-such-program-here"}, "", "", 127},
		{[]string{shut}, "", "", 126},
	} {
		command := paceCommand(t, append([]string{folder, "--"}, c.program...)...)
		command.Stdin = strings.NewReader(c.in)
		out, _ := command.Output()
		if string(out) != c.out || command.ProcessState.ExitCode() != c.code {
			t.Errorf("%v printed %q and ended %d", c.program, out, command.ProcessState.ExitCode())
		}
	}
	// A signal the program dies of is how the run ends too, and one it catches is its own to answer.
	command := paceCommand(t, folder, "--", "/bin/sh", "-c", "kill -9 $$")
	if err := command.Run(); err == nil || err.Error() != "signal: killed" {
		t.Errorf("ended %v", err)
	}
	// A crash is the program's alone to report: the relay adds nothing and gives the shell's number for it.
	for name, sig := range map[string]syscall.Signal{"ABRT": syscall.SIGABRT, "SEGV": syscall.SIGSEGV, "QUIT": syscall.SIGQUIT, "TRAP": syscall.SIGTRAP} {
		command = paceCommand(t, folder, "--", "/bin/sh", "-c", "ulimit -c 0; kill -"+name+" $$")
		out, _ := command.CombinedOutput()
		if len(out) != 0 || command.ProcessState.ExitCode() != 128+int(sig) {
			t.Errorf("a program ended by %s printed %q and ended %v", name, out, command.ProcessState)
		}
	}
	command = paceCommand(t, folder, "--", "/bin/sh", "-c", "trap 'echo caught; exit 7' TERM; echo up; while :; do sleep 0.05; done")
	out, err := command.StdoutPipe()
	if err != nil || command.Start() != nil {
		t.Fatal(err)
	}
	lines := bufio.NewReader(out)
	if line, _ := lines.ReadString('\n'); line != "up\n" {
		t.Fatalf("got %q", line)
	}
	_ = command.Process.Signal(syscall.SIGTERM)
	if line, _ := lines.ReadString('\n'); line != "caught\n" {
		t.Errorf("got %q", line)
	}
	if _ = command.Wait(); command.ProcessState.ExitCode() != 7 {
		t.Errorf("ended %v", command.ProcessState)
	}
}

func TestServingEndsWithItsInput(t *testing.T) {
	command := paceCommand(t, t.TempDir())
	in, err := command.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	out, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	lines := bufio.NewScanner(out)
	address := ""
	for lines.Scan() && lines.Text() != "" {
		if value, ok := strings.CutPrefix(lines.Text(), "HTTPS_PROXY="); ok {
			address = value
		}
	}
	at, err := url.Parse(address)
	if err != nil || at.Host == "" {
		t.Fatalf("it named no address: %q", address)
	}
	conn, err := net.Dial("tcp", at.Host)
	if err != nil {
		t.Fatal(err)
	}
	_ = conn.Close()
	_ = in.Close()
	if err := command.Wait(); err != nil {
		t.Error(err)
	}
	if conn, err := net.DialTimeout("tcp", at.Host, time.Second); err == nil {
		_ = conn.Close()
		t.Error("the relay outlived its run")
	}
}

// The relay follows the app's word while a download runs, and asks for it.
func TestAPresenceChangeTakesEffect(t *testing.T) {
	block := bytes.Repeat([]byte("x"), 1<<16)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		for {
			if _, err := w.Write(block); err != nil {
				return
			}
		}
	}))
	t.Cleanup(server.Close)
	folder := t.TempDir()
	say := func(word string) {
		text := fmt.Sprintf("%s %d\n", word, time.Now().UnixMilli())
		if err := os.WriteFile(filepath.Join(folder, presenceFile), []byte(text), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	r := testRelay(t, func(o *options) { o.folder, o.away = folder, nil })
	r.start()
	conn, reader := throughRelay(t, r, strings.TrimPrefix(server.URL, "http://"), nil)
	fmt.Fprint(conn, "GET / HTTP/1.1\r\nHost: x\r\n\r\n")
	go func() { _, _ = io.Copy(io.Discard, reader) }()
	until := func(free bool) {
		t.Helper()
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
			r.meter.mu.Lock()
			now := r.meter.free
			r.meter.mu.Unlock()
			if now == free {
				return
			}
		}
		t.Fatalf("ten seconds passed and the download was not at free=%v", free)
	}
	until(false)
	say("away")
	until(true)
	say("in-use")
	until(false)
	say("away")
	until(true)
	// The app is gone: its last word grows old.
	until(false)
	if _, err := os.Stat(filepath.Join(folder, askingFile)); err != nil {
		t.Error("the relay never asked", err)
	}
}

func TestGitKeepsNoPasswordOfTheRelay(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Windows starts the program from the run's script")
	}
	kept := filepath.Join(t.TempDir(), "kept")
	command := paceCommand(t, t.TempDir(), "--", "/bin/sh", "-c", `
relay=${http_proxy#*@}
for host in "$relay" elsewhere.test; do
  printf 'protocol=http\nhost=%s\nusername=a\npassword=b\n\n' "$host" | git credential approve
done`)
	command.Env = append(command.Env, "GIT_CONFIG_NOSYSTEM=1", "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_COUNT=1",
		"GIT_CONFIG_KEY_0=credential.helper", "GIT_CONFIG_VALUE_0=!cat >> '"+kept+"'; :")
	if out, err := command.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	said, err := os.ReadFile(kept)
	if err != nil || !strings.Contains(string(said), "host=elsewhere.test") || strings.Contains(string(said), "127.0.0.1") {
		t.Errorf("the helper was handed %q, %v", said, err)
	}
}
