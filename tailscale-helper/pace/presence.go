package pace

import (
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// The app and a relay meet in one folder (src/core/placed/downloadPresence.ts):
// a relay touches askingFile while it runs, and the app keeps writing
// presenceFile while that is fresh. Both sides read the same computer's clock.
const (
	askingFile   = "asking"
	presenceFile = "presence"
	// presenceKept is how old the app's word may be. An app that quit, froze or
	// never answered leaves an older one, or none, which counts as in use.
	presenceKept = 6 * time.Second
)

// nobodyThere reads the app's word. Only a whole, fresh "away" says so.
func nobodyThere(text string, now time.Time) bool {
	stamp, ok := strings.CutPrefix(text, "away ")
	if !ok {
		return false
	}
	stamp, ok = strings.CutSuffix(stamp, "\n")
	if !ok {
		return false
	}
	at, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil {
		return false
	}
	age := now.UnixMilli() - at
	return age >= 0 && age <= presenceKept.Milliseconds()
}

func readAway(folder string, now time.Time) bool {
	if folder == "" {
		return false
	}
	text, err := os.ReadFile(filepath.Join(folder, presenceFile))
	return err == nil && nobodyThere(string(text), now)
}

func ask(folder string, now time.Time) {
	if folder == "" {
		return
	}
	path := filepath.Join(folder, askingFile)
	if os.Chtimes(path, now, now) != nil {
		_ = os.WriteFile(path, nil, 0o600)
	}
}
