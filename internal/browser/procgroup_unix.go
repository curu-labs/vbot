//go:build !windows

package browser

import (
	"os/exec"
	"syscall"
)

func procGroupAttr() *syscall.SysProcAttr { return &syscall.SysProcAttr{Setpgid: true} }

func procAlive(c *exec.Cmd) bool {
	return c != nil && c.Process != nil && syscall.Kill(c.Process.Pid, 0) == nil
}

func killProcGroup(c *exec.Cmd) {
	if c != nil && c.Process != nil {
		_ = syscall.Kill(-c.Process.Pid, syscall.SIGKILL)
	}
}
