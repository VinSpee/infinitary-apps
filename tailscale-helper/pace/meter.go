package pace

import (
	"sync"
	"time"
)

// burst is how much an idle download may catch up at once.
const burst = 64 * 1024

// meter shares one speed between every connection of a run. Each read is paid
// for after it arrives, and the next read waits until the speed has covered it.
type meter struct {
	mu      sync.Mutex
	free    bool
	speed   float64
	covered float64
	paid    float64
	at      time.Time
	carried int64
	changed chan struct{}
}

func newMeter(now time.Time) *meter {
	return &meter{speed: Floor, at: now, changed: make(chan struct{})}
}

func (m *meter) cover(now time.Time) {
	if passed := now.Sub(m.at).Seconds(); passed > 0 {
		m.covered += passed * m.speed
		m.at = now
	}
	m.covered = min(m.covered, m.paid+burst)
}

// set changes the speed from now on; free lets every read through at once.
func (m *meter) set(now time.Time, speed float64, free bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cover(now)
	m.speed = max(Floor, speed)
	if free != m.free {
		// Reads still waiting hold tickets counted on these, so neither goes back.
		m.free, m.covered = free, m.paid
	}
	close(m.changed)
	m.changed = make(chan struct{})
}

// pay counts n bytes that arrived and answers the ticket `left` waits on.
func (m *meter) pay(now time.Time, n int) float64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cover(now)
	m.carried += int64(n)
	if m.free {
		return 0
	}
	m.paid += float64(n)
	return m.paid
}

// left is how long a ticket still waits at the present speed, and what closes
// when that speed changes.
func (m *meter) left(now time.Time, ticket float64) (time.Duration, <-chan struct{}) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.cover(now)
	if m.free || m.covered >= ticket {
		return 0, nil
	}
	wait := time.Duration((ticket - m.covered) / m.speed * float64(time.Second))
	return max(wait, 100*time.Microsecond), m.changed
}

func (m *meter) total() int64 {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.carried
}

// wait holds one connection's next read until its last one is covered.
func (m *meter) wait(ticket float64, stop <-chan struct{}) {
	for {
		left, changed := m.left(time.Now(), ticket)
		if left == 0 {
			return
		}
		timer := time.NewTimer(left)
		select {
		case <-timer.C:
		case <-changed:
			timer.Stop()
		case <-stop:
			timer.Stop()
			return
		}
	}
}
