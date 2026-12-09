//go:build !windows

package browser

import (
	"os/exec"
	"syscall"
)

type unixGroup struct{ baseGroup }

func newProcGroup() ProcGroup {
	return unixGroup{baseGroup{attr: &syscall.SysProcAttr{Setpgid: true}}}
}

func (unixGroup) Alive(c *exec.Cmd) bool {
	return c != nil && c.Process != nil && syscall.Kill(c.Process.Pid, 0) == nil
}

func (unixGroup) Kill(c *exec.Cmd) {
	if c != nil && c.Process != nil {
		_ = syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
	}
}
