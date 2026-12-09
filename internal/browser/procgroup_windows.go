//go:build windows

package browser

import (
	"os/exec"
	"syscall"
)

// shortcut: Windows build only needs to compile (the Xvnc/XFCE desktop is Linux-only); no real process-group handling, upgrade if Windows desktops are ever supported.
func procGroupAttr() *syscall.SysProcAttr { return nil }

func procAlive(c *exec.Cmd) bool { return c != nil && c.Process != nil && c.ProcessState == nil }

func killProcGroup(c *exec.Cmd) {
	if c != nil && c.Process != nil {
		_ = c.Process.Kill()
	}
}
