//go:build darwin || linux

// Package processcpu measures only an owned test process and its stable direct
// children. It never includes the external MySQL or a reaped load-client child.
package processcpu

import (
	"encoding/binary"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
)

type Sample struct {
	SelfSeconds float64         `json:"selfSeconds"`
	Children    map[int]float64 `json:"children"`
}

func Capture(expected int) (Sample, error) {
	sample := Sample{Children: map[int]float64{}}
	if runtime.GOOS == "darwin" {
		cmd := exec.Command("ps", "-axo", "pid=,ppid=,time=")
		output, err := cmd.Output()
		if err != nil {
			return sample, err
		}
		for _, line := range strings.Split(string(output), "\n") {
			fields := strings.Fields(line)
			if len(fields) != 3 {
				continue
			}
			parent, err := strconv.Atoi(fields[1])
			if err != nil {
				return sample, err
			}
			if parent != os.Getpid() {
				continue
			}
			pid, err := strconv.Atoi(fields[0])
			if err != nil {
				return sample, err
			}
			if pid == cmd.Process.Pid {
				continue
			}
			var seconds float64
			for _, part := range strings.Split(fields[2], ":") {
				value, e := strconv.ParseFloat(part, 64)
				if e != nil {
					return sample, e
				}
				seconds = seconds*60 + value
			}
			sample.Children[pid] = seconds
		}
	} else {
		files, err := filepath.Glob("/proc/self/task/*/children")
		if err != nil {
			return sample, err
		}
		ids := map[string]bool{}
		for _, file := range files {
			raw, e := os.ReadFile(file)
			if e != nil {
				if os.IsNotExist(e) {
					continue
				}
				return sample, e
			}
			for _, id := range strings.Fields(string(raw)) {
				ids[id] = true
			}
		}
		aux, err := os.ReadFile("/proc/self/auxv")
		if err != nil {
			return sample, err
		}
		word := strconv.IntSize / 8
		number := func(b []byte) uint64 {
			if word == 8 {
				return binary.NativeEndian.Uint64(b)
			}
			return uint64(binary.NativeEndian.Uint32(b))
		}
		hz := 0.0
		for offset := 0; offset+2*word <= len(aux); offset += 2 * word {
			if number(aux[offset:]) == 17 {
				hz = float64(number(aux[offset+word:]))
				break
			}
		}
		if hz <= 0 {
			return sample, fmt.Errorf("missing AT_CLKTCK")
		}
		for value := range ids {
			pid, err := strconv.Atoi(value)
			if err != nil {
				return sample, err
			}
			data, err := os.ReadFile(fmt.Sprintf("/proc/%d/stat", pid))
			if err != nil {
				return sample, err
			}
			end := strings.LastIndex(string(data), ") ")
			if end < 0 {
				return sample, fmt.Errorf("invalid proc stat")
			}
			fields := strings.Fields(string(data[end+2:]))
			if len(fields) < 13 {
				return sample, fmt.Errorf("short proc stat")
			}
			user, e := strconv.ParseFloat(fields[11], 64)
			if e != nil {
				return sample, e
			}
			system, e := strconv.ParseFloat(fields[12], 64)
			if e != nil {
				return sample, e
			}
			sample.Children[pid] = (user + system) / hz
		}
	}
	if len(sample.Children) != expected {
		return sample, fmt.Errorf("CPU sample requires %d owned children, found %d", expected, len(sample.Children))
	}
	var usage syscall.Rusage
	if err := syscall.Getrusage(syscall.RUSAGE_SELF, &usage); err != nil {
		return sample, err
	}
	sample.SelfSeconds = float64(usage.Utime.Sec+usage.Stime.Sec) + float64(usage.Utime.Usec+usage.Stime.Usec)/1e6
	return sample, nil
}

func Delta(before, after Sample) (float64, float64, error) {
	if len(before.Children) != len(after.Children) {
		return 0, 0, fmt.Errorf("child set changed during CPU window")
	}
	children := 0.0
	for pid, finish := range after.Children {
		start, ok := before.Children[pid]
		if !ok || finish < start {
			return 0, 0, fmt.Errorf("worker changed during CPU window")
		}
		children += finish - start
	}
	return after.SelfSeconds - before.SelfSeconds, children, nil
}
