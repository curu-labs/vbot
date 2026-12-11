package takeover

import (
	"sync"
	"time"
)

const DefaultIdleTimeout = 3 * time.Minute

type Lease struct {
	BotID       string `json:"bot_id"`
	ConnID      string `json:"conn_id"`
	TargetURL   string `json:"target_url,omitempty"`
	Active      bool   `json:"active"`
	TakenAtMs   int64  `json:"taken_at_ms"`
	LastTouchMs int64  `json:"last_touch_ms"`
	// LeaseUntilMs is when the lease lapses without another touch.
	LeaseUntilMs int64 `json:"lease_until_ms"`
}

// Coordinator tracks active human desktop takeovers per Bot (`0007-desktop-takeover.md`).
// While a Bot's desktop is taken over by the user (e.g. completing SSO login or verification
// in a visible UI), `browser_*` tools immediately yield to the user without blocking Shell/File/Memory work.
type Coordinator struct {
	idleTimeout time.Duration
	mu          sync.Mutex
	leases      map[string]*Lease // botID -> active lease
}

func NewCoordinator(idleTimeout time.Duration) *Coordinator {
	if idleTimeout <= 0 {
		idleTimeout = DefaultIdleTimeout
	}
	return &Coordinator{
		idleTimeout: idleTimeout,
		leases:      make(map[string]*Lease),
	}
}

func (c *Coordinator) Status(botID string) Lease {
	c.mu.Lock()
	defer c.mu.Unlock()
	if l, ok := c.leases[botID]; ok && l != nil {
		return *l
	}
	return Lease{BotID: botID, Active: false}
}

func (c *Coordinator) IsTakenOver(botID string) bool {
	if c == nil || botID == "" {
		return false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	l := c.leases[botID]
	if l == nil {
		return false
	}
	if time.Since(time.UnixMilli(l.LastTouchMs)) > c.idleTimeout {
		delete(c.leases, botID)
		return false
	}
	return true
}

func (c *Coordinator) Acquire(botID, connID, targetURL string, now time.Time) Lease {
	nowMs := now.UnixMilli()
	if connID == "" {
		connID = "desktop-ui"
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	l := &Lease{
		BotID:       botID,
		ConnID:      connID,
		TargetURL:   targetURL,
		Active:      true,
		TakenAtMs:   nowMs,
		LastTouchMs: nowMs,
	}
	l.LeaseUntilMs = nowMs + c.idleTimeout.Milliseconds()
	c.leases[botID] = l
	return *l
}

func (c *Coordinator) Touch(botID, connID string, now time.Time) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	l := c.leases[botID]
	if l == nil || (connID != "" && l.ConnID != connID) {
		return false
	}
	l.LastTouchMs = now.UnixMilli()
	l.LeaseUntilMs = l.LastTouchMs + c.idleTimeout.Milliseconds()
	return true
}

func (c *Coordinator) Release(botID, connID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	l := c.leases[botID]
	if l == nil {
		return false
	}
	if connID != "" && l.ConnID != connID {
		return false
	}
	delete(c.leases, botID)
	return true
}

// ReapIdle expires leases with no keyboard/mouse activity for `> idleTimeout` (`0007` §2.3).
func (c *Coordinator) ReapIdle(now time.Time) []string {
	c.mu.Lock()
	defer c.mu.Unlock()
	var expired []string
	cutoff := now.Add(-c.idleTimeout).UnixMilli()
	for botID, l := range c.leases {
		if l.LastTouchMs <= cutoff {
			expired = append(expired, botID)
			delete(c.leases, botID)
		}
	}
	return expired
}
