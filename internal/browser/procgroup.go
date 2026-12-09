package browser

import (
	"fmt"
	"os"
	"os/exec"
	"syscall"
)

// ProcGroup 屏蔽进程组管理的平台差异；具体实现由各平台文件里的 newProcGroup 工厂提供。
type ProcGroup interface {
	// Start 以独立进程组启动子进程，并在后台回收退出状态。
	Start(env []string, name string, args ...string) (*exec.Cmd, error)
	// Alive 报告子进程是否仍在运行。
	Alive(c *exec.Cmd) bool
	// Kill 终止子进程（Unix 上连同其进程组）。
	Kill(c *exec.Cmd)
}

// pgroup 是当前平台的进程组实现。
var pgroup ProcGroup = newProcGroup()

// baseGroup 放两个平台共用的 Start；attr 是各平台的进程属性（Windows 为 nil）。
type baseGroup struct{ attr *syscall.SysProcAttr }

func (g baseGroup) Start(env []string, name string, args ...string) (*exec.Cmd, error) {
	c := exec.Command(name, args...)
	c.Env = append(os.Environ(), env...)
	c.SysProcAttr = g.attr
	if err := c.Start(); err != nil {
		return nil, fmt.Errorf("start %s: %w", name, err)
	}
	go func() { _ = c.Wait() }()
	return c, nil
}
