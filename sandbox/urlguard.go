package sandbox

import (
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"strings"
)

var errBlockedBrowserEndpoint = errors.New("blocked unsafe or private network endpoint (SSRF protection)")

var blockedBrowserCIDRs = func() []netip.Prefix {
	raw := []string{
		"0.0.0.0/8",
		"10.0.0.0/8",
		"100.64.0.0/10",
		"127.0.0.0/8",
		"169.254.0.0/16",
		"172.16.0.0/12",
		"192.0.0.0/24",
		"192.168.0.0/16",
		"198.18.0.0/15",
		"224.0.0.0/4",
		"240.0.0.0/4",
		"::/128",
		"::1/128",
		"fc00::/7",
		"fe80::/10",
		"ff00::/8",
	}
	out := make([]netip.Prefix, 0, len(raw))
	for _, s := range raw {
		if p, err := netip.ParsePrefix(s); err == nil {
			out = append(out, p)
		}
	}
	return out
}()

func isBlockedBrowserIP(addr netip.Addr) bool {
	addr = addr.Unmap()
	if !addr.IsValid() || addr.IsLoopback() || addr.IsPrivate() || addr.IsLinkLocalUnicast() ||
		addr.IsLinkLocalMulticast() || addr.IsMulticast() || addr.IsUnspecified() {
		return true
	}
	for _, p := range blockedBrowserCIDRs {
		if p.Contains(addr) {
			return true
		}
	}
	return false
}

// ValidateBrowserEndpoint validates scheme (`http` or `https`), rejects embedded userinfo,
// and blocks loopback/private/metadata targets unless `allowPrivate` is explicitly enabled.
func ValidateBrowserEndpoint(rawURL string, allowPrivate bool) (string, error) {
	trimmed := strings.TrimSpace(rawURL)
	if trimmed == "" {
		return "", errors.New("endpoint URL is required")
	}
	u, err := url.Parse(trimmed)
	if err != nil {
		return "", fmt.Errorf("invalid endpoint URL: %w", err)
	}
	if u.Scheme != "https" && u.Scheme != "http" {
		return "", errors.New("endpoint URL must use https:// or http://")
	}
	if u.User != nil {
		return "", errors.New("endpoint URL must not embed credentials in userinfo")
	}
	host := u.Hostname()
	if host == "" {
		return "", errors.New("endpoint URL missing host")
	}
	if !allowPrivate {
		lower := strings.ToLower(host)
		if lower == "localhost" || strings.HasSuffix(lower, ".localhost") || strings.HasSuffix(lower, ".internal") {
			return "", fmt.Errorf("%w: host %q is not permitted", errBlockedBrowserEndpoint, host)
		}
		if ip, parseErr := netip.ParseAddr(host); parseErr == nil {
			if isBlockedBrowserIP(ip) {
				return "", fmt.Errorf("%w: IP %s is restricted", errBlockedBrowserEndpoint, ip.String())
			}
		}
	}
	return u.String(), nil
}
