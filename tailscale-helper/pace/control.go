package pace

import "time"

const (
	// Floor is the slowest the relay ever holds a download, in bytes a second.
	Floor = 256 * 1024
	// firstSpeed is where a download starts while someone uses the computer.
	firstSpeed = 1 << 20
	// allowance is how much slower than its quiet time a timing connection may
	// come back before the download counts as filling the link.
	allowance = 40 * time.Millisecond
	// The quiet time is the best of the last quietSpans spans, so a path that
	// became longer for good, such as a VPN turned on, is learned again.
	quietSpan  = 30 * time.Second
	quietSpans = 4
	// lookAgain is how long the download stays at its speed before it tries for
	// more, once it knows what the link holds. One late answer can come from
	// anything, so after the first it looks again at lookSoon, then waits twice
	// as long after each look that finds no more.
	lookAgain = 30 * time.Second
	lookSoon  = 4 * time.Second
)

type bestOf struct {
	since time.Time
	best  time.Duration
}

// control decides the speed a download may have while someone uses the
// computer, from how long timing connections take. It keeps no clock and
// touches no network: every fact comes in with its call.
type control struct {
	speed float64
	// spans holds each server's own times: a download that takes parts from
	// several would otherwise be measured against an already full link.
	spans map[string][]bestOf
	// slow counts late timing connections in a row.
	slow int
	// tight counts, in a row, slightly late ones while the speed is not reached.
	tight int
	// full is what the link held when it was last full, 0 before that; the
	// download stays at two thirds of it and looks for more at times.
	full    float64
	looked  time.Time
	again   time.Duration
	looking bool
}

func newControl() control {
	return control{speed: firstSpeed, spans: map[string][]bestOf{}}
}

// quiet is the time a timing connection to a server takes with nothing in its
// way, as far as the last two minutes show.
func (c *control) quiet(server string) (time.Duration, bool) {
	var best time.Duration
	for i, span := range c.spans[server] {
		if i == 0 || span.best < best {
			best = span.best
		}
	}
	return best, len(c.spans[server]) > 0
}

func (c *control) learn(now time.Time, server string, took time.Duration) {
	for each, spans := range c.spans {
		for len(spans) > 0 && now.Sub(spans[0].since) >= quietSpan*quietSpans {
			spans = spans[1:]
		}
		if c.spans[each] = spans; len(spans) == 0 {
			delete(c.spans, each)
		}
	}
	spans := c.spans[server]
	last := len(spans) - 1
	if last < 0 || now.Sub(spans[last].since) >= quietSpan {
		c.spans[server] = append(spans, bestOf{now, took})
	} else if took < spans[last].best {
		spans[last].best = took
	}
}

// heard takes one timing connection that came back after took, while the
// download got flow bytes a second.
func (c *control) heard(now time.Time, server string, took time.Duration, flow float64) {
	c.learn(now, server, took)
	quiet, _ := c.quiet(server)
	over := took - quiet
	if over > allowance {
		c.slow++
		// One late answer alone is often Wi-Fi; two, or a very late one, is a queue.
		if c.slow >= 2 || over > 2*allowance {
			c.giveWay(now, flow)
		}
		return
	}
	c.slow = 0
	if flow < 0.8*c.speed {
		// Not even this speed is reached. A server at its own limit answers as
		// fast as ever; a full link that queues little answers a bit later.
		if over <= allowance/4 {
			c.tight = 0
		} else if c.tight++; c.tight >= 3 {
			c.giveWay(now, flow)
		}
		return
	}
	c.tight = 0
	switch hold := c.full * 2 / 3; {
	case c.full == 0:
		c.speed *= 1.5
	case now.Sub(c.looked) >= c.again:
		c.looking = true
		if c.again < lookAgain {
			c.speed *= 1.25
		} else {
			c.speed *= 1.12
		}
	case c.speed < hold:
		c.speed = min(hold, c.speed*1.5)
	}
}

// lost takes one timing connection that never came back.
func (c *control) lost(now time.Time, flow float64) {
	c.giveWay(now, flow)
}

// giveWay cuts the speed by a third of what the download really gets. What it
// got while it was looking for more is what the link holds.
func (c *control) giveWay(now time.Time, flow float64) {
	flow = min(c.speed, flow)
	if c.full == 0 || c.looking {
		held := c.full
		if c.again == lookAgain {
			// The link may hold less than it did. Early looks leave that open.
			held *= 0.85
		}
		if flow > c.full*1.25 {
			c.again = lookSoon
		} else {
			c.again = min(c.again*2, lookAgain)
		}
		c.full = max(Floor, flow, held)
		c.looked, c.looking = now, false
	}
	c.slow, c.tight = 0, 0
	c.speed = max(Floor, flow*2/3)
}

// returned is someone coming back to a computer whose download ran at flow.
func (c *control) returned(now time.Time, flow float64) {
	c.slow, c.tight = 0, 0
	if flow > 0 {
		// It ran at no speed of this control's, so what it got is what counts.
		c.speed, c.looking = flow, true
		c.giveWay(now, flow)
	}
}
