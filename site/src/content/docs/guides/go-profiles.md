---
title: Record profiles from a Go service
description: Give a Go service the start and stop routes for CPU and memory profiles, and read its pprof figures correctly.
sidebar:
  order: 1.81
---

A Go service offers the [same routes](/guides/profiles/#the-routes) as a Node.js one, and the run and
its result work the same way. Its recordings are pprof files, which Beetle Lab recognises by itself.
Heap snapshots are not available for Go.

## The routes in Go

`profiles.go`, using only the standard library (Go 1.22 or later):

```go
package main

import (
	"bytes"
	"encoding/json"
	"net/http"
	"runtime"
	"runtime/pprof"
	"sync"
	"time"
)

type recording struct {
	cpu   bytes.Buffer
	timer *time.Timer
}

var (
	mu      sync.Mutex
	running = map[string]*recording{} // one of each kind at a time
)

// profileRoute serves POST /debug/{kind}/{action} for cpu-profile and heap-profile.
func profileRoute(w http.ResponseWriter, r *http.Request) {
	kind, action := r.PathValue("kind"), r.PathValue("action")
	switch {
	case kind != "cpu-profile" && kind != "heap-profile":
		http.NotFound(w, r)
	case action == "start":
		startProfile(w, r, kind)
	case action == "stop":
		stopProfile(w, kind)
	default:
		http.NotFound(w, r)
	}
}

func startProfile(w http.ResponseWriter, r *http.Request, kind string) {
	var body struct {
		MaxDurationMs int64 `json:"maxDurationMs"`
	}
	_ = json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&body)
	limit := min(time.Duration(body.MaxDurationMs)*time.Millisecond, time.Hour)
	if limit <= 0 {
		limit = 10 * time.Minute
	}
	mu.Lock()
	defer mu.Unlock()
	if running[kind] != nil {
		w.WriteHeader(http.StatusConflict)
		return
	}
	rec := &recording{}
	if kind == "cpu-profile" {
		// Fails when something else in the process is already profiling the CPU.
		if err := pprof.StartCPUProfile(&rec.cpu); err != nil {
			w.WriteHeader(http.StatusConflict)
			return
		}
	}
	// Ends by itself if the stop never arrives.
	rec.timer = time.AfterFunc(limit, func() { endProfile(kind, rec) })
	running[kind] = rec
	w.WriteHeader(http.StatusNoContent)
}

// endProfile ends the running recording once. With `only`, it ends that one and no later one.
func endProfile(kind string, only *recording) *recording {
	mu.Lock()
	defer mu.Unlock()
	rec := running[kind]
	if rec == nil || (only != nil && rec != only) {
		return nil
	}
	delete(running, kind)
	rec.timer.Stop()
	if kind == "cpu-profile" {
		pprof.StopCPUProfile()
	}
	return rec
}

func stopProfile(w http.ResponseWriter, kind string) {
	rec := endProfile(kind, nil)
	if rec == nil {
		w.WriteHeader(http.StatusConflict)
		return
	}
	body := &rec.cpu
	if kind == "heap-profile" {
		runtime.GC() // the heap profile is as of the last collection
		body = &bytes.Buffer{}
		if err := pprof.Lookup("heap").WriteTo(body, 0); err != nil {
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	_, _ = w.Write(body.Bytes())
}
```

Register it behind a setting that is off by default, on a port the internet cannot reach. `mux` is
your `*http.ServeMux`:

```go
if os.Getenv("PROFILES_ENABLED") == "true" {
	mux.HandleFunc("POST /debug/{kind}/{action}", profileRoute)
}
```

The recording is built in memory and returned by the stop call; nothing is written to disk. Do not
import `net/http/pprof` for this: importing it adds unprotected routes to the default mux.

What differs from Node.js:

- A CPU profile covers every goroutine, and only while it runs on a CPU. Time spent waiting, on a
  database for example, is not in it, and there is no idle figure. With several CPUs its total can be
  more than the length of the run.
- The memory profile is **all the heap in use** when the recording ends, including what the service
  allocated before the run. Beetle Lab reads `inuse_space`; the file also holds `alloc_space`,
  everything ever allocated, which `go tool pprof -sample_index=alloc_space` shows.
- Go samples memory from the start of the process, about every 512 KiB allocated, so the sampling
  size Beetle Lab sends cannot apply. For finer detail set `runtime.MemProfileRate = 32 * 1024` as
  the first line of `main`; it costs some CPU all the time the service runs.
- A profile names source files by their path where the service was built. Build with
  `go build -trimpath` to leave your folders out.
