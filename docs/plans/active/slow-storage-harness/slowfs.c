// fsync latency injector for macOS (DYLD_INSERT_LIBRARIES). Test-harness only.
// SLOWFS_MS: delay per sync call; SLOWFS_MATCH: only delay fds whose path contains this.
// SLOWFS_STALL_FILE: while this file exists, sync calls block (simulated stall).
// SLOWFS_LOG: append "<epoch_ms> <op> <wait_ms> <path>" lines.
#include <unistd.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <sys/param.h>
#include <sys/time.h>
#include <pthread.h>
#define DYLD_INTERPOSE(_r,_e) __attribute__((used)) static struct{const void*r;const void*e;} _interpose_##_e __attribute__((section("__DATA,__interpose")))={(const void*)(unsigned long)&_r,(const void*)(unsigned long)&_e};
static pthread_mutex_t mu = PTHREAD_MUTEX_INITIALIZER;
static long now_ms(void){struct timeval tv;gettimeofday(&tv,NULL);return tv.tv_sec*1000L+tv.tv_usec/1000;}
static int matches(int fd, char *path){
  path[0]=0; if (fcntl(fd, F_GETPATH, path) == -1) return 0;
  const char *m=getenv("SLOWFS_MATCH"); return !m || strstr(path,m)!=NULL;
}
static void slow(int fd, const char *op){
  char path[MAXPATHLEN]; if(!matches(fd,path)) return;
  long start=now_ms(); const char *ms=getenv("SLOWFS_MS"); long d= ms?atol(ms):0;
  if (d>0) usleep((useconds_t)d*1000);
  const char *sf=getenv("SLOWFS_STALL_FILE");
  if (sf) while (access(sf,F_OK)==0) usleep(50000);
  const char *log=getenv("SLOWFS_LOG");
  if (log){pthread_mutex_lock(&mu);FILE*f=fopen(log,"a");if(f){fprintf(f,"%ld %s %ld %s\n",start,op,now_ms()-start,path);fclose(f);}pthread_mutex_unlock(&mu);}
}
int my_fsync(int fd){ slow(fd,"fsync"); return fsync(fd); }
int my_fcntl(int fd, int cmd, ...){
  va_list ap; va_start(ap,cmd); void *arg=va_arg(ap,void*); va_end(ap);
  if (cmd==F_FULLFSYNC) slow(fd,"fullfsync");
#ifdef F_BARRIERFSYNC
  if (cmd==F_BARRIERFSYNC) slow(fd,"barrierfsync");
#endif
  return fcntl(fd,cmd,arg);
}
DYLD_INTERPOSE(my_fsync, fsync)
DYLD_INTERPOSE(my_fcntl, fcntl)
