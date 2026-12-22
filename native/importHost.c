// The program Chrome starts for the Mafold Browser Import extension
// (browser-ext/; Chrome's "native messaging host" com.mafold.import). It only
// passes bytes on: what the extension says goes to the running Mafold app, and
// back. Mafold's own exe can't be it: it is one instance with a window, and
// Electron's run-as-node is fused off.
//
// The app copies it into a folder of its data and writes `door` beside it: the
// pipe's name and the key, a line each (extension/door.ts). No door, or nobody
// behind it: Mafold isn't open, and this ends, which is how the extension
// hears it. It ends too when either side goes.
//
// Built by scripts/build-import-host.mjs. Windows is what ships; the Unix half
// is for the e2e suite on Linux.

#define DOOR_MAX 1024
#define CHUNK 65536

#ifdef _WIN32

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <string.h>

static HANDLE pipe_h;

// One read or write on the pipe, waited for. The pipe is opened overlapped: on
// a plain handle a waiting read would hold every write back.
static BOOL pipe_io(BOOL writing, char *buf, DWORD n, DWORD *did) {
  OVERLAPPED o;
  ZeroMemory(&o, sizeof o);
  o.hEvent = CreateEventW(NULL, TRUE, FALSE, NULL);
  if (!o.hEvent) return FALSE;
  BOOL ok = writing ? WriteFile(pipe_h, buf, n, NULL, &o) : ReadFile(pipe_h, buf, n, NULL, &o);
  if (ok || GetLastError() == ERROR_IO_PENDING) ok = GetOverlappedResult(pipe_h, &o, did, TRUE);
  CloseHandle(o.hEvent);
  return ok;
}

static BOOL write_all(HANDLE to, char *buf, DWORD n) {
  while (n) {
    DWORD did = 0;
    if (!(to == pipe_h ? pipe_io(TRUE, buf, n, &did) : WriteFile(to, buf, n, &did, NULL)) || !did) return FALSE;
    buf += did;
    n -= did;
  }
  return TRUE;
}

static DWORD WINAPI to_chrome(LPVOID unused) {
  (void)unused;
  static char buf[CHUNK];
  HANDLE out = GetStdHandle(STD_OUTPUT_HANDLE);
  DWORD n;
  while (pipe_io(FALSE, buf, sizeof buf, &n) && n)
    if (!write_all(out, buf, n)) break;
  ExitProcess(0);
}

int main(void) {
  static WCHAR path[32768];
  DWORD len = GetModuleFileNameW(NULL, path, 32700);
  WCHAR *slash = len ? wcsrchr(path, L'\\') : NULL;
  if (!slash) return 1;
  wcscpy(slash + 1, L"door");
  HANDLE f = CreateFileW(path, GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING, 0, NULL);
  if (f == INVALID_HANDLE_VALUE) return 2;
  static char door[DOOR_MAX + 1];
  DWORD n = 0;
  if (!ReadFile(f, door, DOOR_MAX, &n, NULL)) return 2;
  CloseHandle(f);
  door[n] = 0;
  char *key = strchr(door, '\n');
  if (!key) return 2;
  *key++ = 0;
  // Only a pipe on this computer, whatever the file says.
  if (strncmp(door, "\\\\.\\pipe\\", 9) != 0) return 2;
  // The server learns who this is, never acts as them.
  pipe_h = CreateFileA(door, GENERIC_READ | GENERIC_WRITE, 0, NULL, OPEN_EXISTING, FILE_FLAG_OVERLAPPED | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION, NULL);
  if (pipe_h == INVALID_HANDLE_VALUE) return 3;
  if (!write_all(pipe_h, key, (DWORD)strlen(key))) return 3;
  if (!CreateThread(NULL, 0, to_chrome, NULL, 0, NULL)) return 4;
  static char buf[CHUNK];
  HANDLE in = GetStdHandle(STD_INPUT_HANDLE);
  while (ReadFile(in, buf, sizeof buf, &n, NULL) && n)
    if (!write_all(pipe_h, buf, n)) break;
  ExitProcess(0);
}

#else

#include <poll.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static int pass(int from, int to) {
  static char buf[CHUNK];
  ssize_t n = read(from, buf, sizeof buf);
  for (ssize_t at = 0; at < n;) {
    ssize_t did = write(to, buf + at, (size_t)(n - at));
    if (did <= 0) return 0;
    at += did;
  }
  return n > 0;
}

int main(int argc, char **argv) {
  char path[4096], door[DOOR_MAX + 1];
  const char *slash = argc ? strrchr(argv[0], '/') : NULL;
  if (!slash || (size_t)snprintf(path, sizeof path, "%.*s/door", (int)(slash - argv[0]), argv[0]) >= sizeof path) return 1;
  FILE *f = fopen(path, "r");
  if (!f) return 2;
  size_t n = fread(door, 1, DOOR_MAX, f);
  fclose(f);
  door[n] = 0;
  char *key = strchr(door, '\n');
  if (!key) return 2;
  *key++ = 0;
  struct sockaddr_un a = {.sun_family = AF_UNIX};
  if (strlen(door) >= sizeof a.sun_path) return 2;
  strcpy(a.sun_path, door);
  int s = socket(AF_UNIX, SOCK_STREAM, 0);
  if (s < 0 || connect(s, (struct sockaddr *)&a, sizeof a)) return 3;
  if (write(s, key, strlen(key)) != (ssize_t)strlen(key)) return 3;
  struct pollfd p[2] = {{.fd = 0, .events = POLLIN}, {.fd = s, .events = POLLIN}};
  while (poll(p, 2, -1) > 0) {
    if (p[0].revents && !pass(0, s)) break;
    if (p[1].revents && !pass(s, 1)) break;
  }
  return 0;
}

#endif
