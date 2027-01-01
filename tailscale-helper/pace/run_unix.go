//go:build !windows

package pace

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"os/exec"
	"os/signal"
	"syscall"
	"time"
)

// run starts the program in this process's own group with the caller's streams,
// passes signals on, and ends the way the program ended.
func run(program, env []string, ended func()) int {
	signals := make(chan os.Signal, 8)
	for _, sig := range []os.Signal{syscall.SIGINT, syscall.SIGTERM, syscall.SIGHUP, syscall.SIGQUIT} {
		// One the caller ignores stays ignored, in the program too.
		if !signal.Ignored(sig) {
			signal.Notify(signals, sig)
		}
	}
	child, err := start(program, env)
	if errors.Is(err, syscall.ENOEXEC) {
		// A script with no interpreter line, which a shell runs itself.
		path, _ := exec.LookPath(program[0])
		child, err = start(append([]string{"/bin/sh", path}, program[1:]...), env)
	}
	if err != nil {
		ended()
		var reason syscall.Errno
		if errors.Is(err, fs.ErrNotExist) || errors.Is(err, exec.ErrNotFound) {
			fmt.Fprintf(os.Stderr, "%s: No such file or directory\n", program[0])
			return 127
		}
		if errors.As(err, &reason) {
			err = reason
		}
		fmt.Fprintf(os.Stderr, "%s: %s\n", program[0], err)
		return 126
	}
	done := make(chan struct{})
	go func() {
		for {
			select {
			case sig := <-signals:
				_ = child.Process.Signal(sig)
			case <-done:
				return
			}
		}
	}()
	_ = child.Wait()
	close(done)
	ended()
	status := child.ProcessState.Sys().(syscall.WaitStatus)
	if !status.Signaled() {
		return status.ExitStatus()
	}
	sig := status.Signal()
	switch sig {
	case syscall.SIGHUP, syscall.SIGINT, syscall.SIGKILL, syscall.SIGTERM:
		signal.Reset(sig)
		if syscall.Kill(syscall.Getpid(), sig) == nil {
			// The signal ends this process; the status below is for one that does not.
			time.Sleep(time.Second)
		}
	}
	// Any other, such as a crash's, would make Go print a report of its own.
	return 128 + int(sig)
}

func start(program, env []string) (*exec.Cmd, error) {
	child := exec.Command(program[0], program[1:]...)
	if errors.Is(child.Err, exec.ErrDot) {
		child.Err = nil
	}
	child.Stdin, child.Stdout, child.Stderr = os.Stdin, os.Stdout, os.Stderr
	child.Env = env
	return child, child.Start()
}
