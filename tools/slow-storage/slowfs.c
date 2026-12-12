// fsync latency injector for Linux (LD_PRELOAD). Test harness only: the Linux twin of the
// macOS injector in docs/plans/active/slow-storage-harness/slowfs.c.
// SLOWFS_MS: delay per fsync/fdatasync call. SLOWFS_MATCH: only delay fds whose path contains
// this. SLOWFS_STALL_FILE: while this file exists, sync calls block (simulated stall).
// SLOWFS_LOG: append "<epoch_ms> <op> <wait_ms> <path>" per delayed call.
// Build: cc -shared -fPIC -O2 -o slowfs.so slowfs.c -ldl
#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static int (*real_fsync)(int);
static int (*real_fdatasync)(int);

__attribute__((constructor)) static void resolve(void) {
  real_fsync = (int (*)(int))dlsym(RTLD_NEXT, "fsync");
  real_fdatasync = (int (*)(int))dlsym(RTLD_NEXT, "fdatasync");
}
static long now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_REALTIME, &t);
  return t.tv_sec * 1000L + t.tv_nsec / 1000000L;
}
static void pause_ms(long ms) {
  struct timespec t = {ms / 1000, (ms % 1000) * 1000000L};
  while (nanosleep(&t, &t) == -1 && errno == EINTR) {}
}
static void slow(int fd, const char *op) {
  int saved = errno;
  char link[64], path[PATH_MAX];
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  ssize_t n = readlink(link, path, sizeof path - 1);
  path[n < 0 ? 0 : n] = 0;
  const char *match = getenv("SLOWFS_MATCH");
  if (match && !strstr(path, match)) { errno = saved; return; }
  long start = now_ms();
  const char *ms = getenv("SLOWFS_MS");
  long delay = ms ? atol(ms) : 0;
  if (delay > 0) pause_ms(delay);
  const char *stall = getenv("SLOWFS_STALL_FILE");
  if (stall) while (access(stall, F_OK) == 0) pause_ms(50);
  const char *log = getenv("SLOWFS_LOG");
  if (log) {
    // One O_APPEND write per line, so concurrent threads and processes never interleave.
    char line[PATH_MAX + 96];
    int length = snprintf(line, sizeof line, "%ld %s %ld %s\n", start, op, now_ms() - start, path);
    int out = open(log, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0600);
    if (out >= 0) {
      if (write(out, line, length > (int)sizeof line - 1 ? (int)sizeof line - 1 : length) < 0) {}
      close(out);
    }
  }
  errno = saved;
}
int fsync(int fd) {
  slow(fd, "fsync");
  if (!real_fsync) resolve();
  return real_fsync(fd);
}
int fdatasync(int fd) {
  slow(fd, "fdatasync");
  if (!real_fdatasync) resolve();
  return real_fdatasync(fd);
}
