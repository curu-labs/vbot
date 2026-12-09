//go:build windows

package browser

import "os/exec"

type windowsGroup struct{ baseGroup }

// shortcut: Windows build only needs to compile (the Xvnc/XFCE desktop is Linux-only); no real process-group handling, upgrade if Windows desktops are ever supported.
func newProcGroup() ProcGroup { return windowsGroup{} }

func (windowsGroup) Alive(c *exec.Cmd) bool {
	return c != nil && c.Process != nil && c.ProcessState == nil
}

func (windowsGroup) Kill(c *exec.Cmd) {
	if c != nil && c.Process != nil {
		_ = c.Process.Kill()
	}
}
