package pace

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

// marker tells a run started inside a paced one that its relay already stands.
const marker = "INFINITARY_DOWNLOAD_PACED"

// unusedAfter is how long a program runs before a relay it never spoke to is said.
const unusedAfter = 5 * time.Second

// Main is `infinitary-tailscale pace`, which resources/axi-bin/infinitary-load-run
// starts for `run --download`:
//
//	pace <folder> -- <program> [arguments]   runs the program through a relay
//	pace <folder>                            prints the variables a program needs and
//	                                         serves until its input closes, for Windows,
//	                                         where only Git Bash can start its programs
func Main(args []string) int {
	if len(args) == 0 || (len(args) > 1 && (args[1] != "--" || len(args) < 3)) {
		fmt.Fprintln(os.Stderr, "pace needs its folder, then -- and a program")
		return 2
	}
	r, err := open(args[0], os.Getenv)
	if err != nil {
		fmt.Fprintf(os.Stderr, "state: this download runs at full speed, since %s\n", err)
	}
	if len(args) == 1 {
		if err != nil {
			fmt.Println()
			return 0
		}
		defer r.close()
		began := time.Now()
		serve(r, os.Stdin, os.Stdout)
		r.sayUnused(began)
		return 0
	}
	env := os.Environ()
	if err == nil {
		defer r.close()
		env = r.environ(env)
	}
	began := time.Now()
	return run(args[2:], env, func() {
		if r != nil {
			r.sayUnused(began)
			r.close()
		}
	})
}

func open(folder string, env func(string) string) (*relay, error) {
	upstream, err := readUpstream(env)
	if err != nil {
		return nil, err
	}
	r, err := newRelay(options{folder: folder, upstream: upstream})
	if err != nil {
		return nil, fmt.Errorf("its relay could not start on this computer")
	}
	r.start()
	return r, nil
}

func (r *relay) variables(from []string) []string {
	address := r.url()
	// The person's own exceptions stay the relay's to keep: it goes straight to
	// those hosts, and a program that skipped it there would not give way.
	const loopback = "localhost,127.0.0.1,::1"
	out := []string{marker + "=1", "NODE_USE_ENV_PROXY=1", "no_proxy=" + loopback, "NO_PROXY=" + loopback}
	for _, name := range []string{"http_proxy", "https_proxy", "all_proxy"} {
		out = append(out, name+"="+address, strings.ToUpper(name)+"="+address)
	}
	return append(out, r.gitKeepsNothing(from)...)
}

// Git hands a proxy password that worked to the person's credential helper,
// which would keep a dead one in their keychain after every download. An empty
// helper for this relay's address alone clears the list there.
func (r *relay) gitKeepsNothing(from []string) []string {
	count := 0
	for _, pair := range from {
		if said, found := strings.CutPrefix(pair, "GIT_CONFIG_COUNT="); found && said != "" {
			n, err := strconv.Atoi(said)
			if err != nil || n < 0 {
				return nil
			}
			count = n
		}
	}
	return []string{
		fmt.Sprintf("GIT_CONFIG_COUNT=%d", count+1),
		fmt.Sprintf("GIT_CONFIG_KEY_%d=credential.http://%s.helper", count, r.listener.Addr()),
		fmt.Sprintf("GIT_CONFIG_VALUE_%d=", count),
	}
}

func (r *relay) environ(from []string) []string {
	own := r.variables(from)
	replaced := map[string]bool{}
	for _, pair := range own {
		name, _, _ := strings.Cut(pair, "=")
		replaced[name] = true
	}
	var out []string
	for _, pair := range from {
		if name, _, _ := strings.Cut(pair, "="); !replaced[name] {
			out = append(out, pair)
		}
	}
	return append(out, own...)
}

func serve(r *relay, in io.Reader, out io.Writer) {
	text := bufio.NewWriter(out)
	for _, pair := range r.variables(os.Environ()) {
		fmt.Fprintln(text, pair)
	}
	fmt.Fprintln(text)
	if text.Flush() == nil {
		_, _ = io.Copy(io.Discard, in)
	}
}

func (r *relay) sayUnused(began time.Time) {
	if r.used.Load() == 0 && time.Since(began) >= unusedAfter {
		fmt.Fprintln(os.Stderr, "state: this program sent nothing through the relay, so nothing it downloaded gave way")
	}
}

func onThisComputer(u *url.URL) bool {
	ip := net.ParseIP(u.Hostname())
	return u.Hostname() == "localhost" || (ip != nil && ip.IsLoopback())
}
