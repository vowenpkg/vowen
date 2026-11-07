#include "launcher-lifecycle.h"

#include <sys/wait.h>

namespace keel_browser {

int launcherChildExitCode(int waitStatus) {
  if (WIFEXITED(waitStatus))
    return WEXITSTATUS(waitStatus);
  if (WIFSIGNALED(waitStatus))
    return 128 + WTERMSIG(waitStatus);
  return 70;
}

} // namespace keel_browser
