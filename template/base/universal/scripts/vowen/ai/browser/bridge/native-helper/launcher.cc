#include <mach-o/dyld.h>
#include <fcntl.h>
#include <sys/param.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include <array>
#include <cerrno>
#include <csignal>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <ctime>
#include <string>
#include <string_view>
#include <vector>

#include "launcher-lifecycle.h"
#include "launcher-policy.h"
#include "process-attestation.h"

extern char** environ;

namespace {

constexpr std::string_view kChromePath =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
constexpr std::string_view kAttestedFrame =
    "KEEL_BROWSER_PARENT_ATTESTED/1\n";

volatile sig_atomic_t childPid = -1;

bool allowsStagedSmokeLauncher() {
  const char* smoke = std::getenv("KEEL_BROWSER_BRIDGE_SMOKE");
  const char* smokePath =
      std::getenv("KEEL_BROWSER_BRIDGE_SMOKE_FAILURE_PATH");
  return smoke != nullptr && std::string_view(smoke) == "1" &&
         smokePath != nullptr && std::string_view(smokePath).starts_with('/');
}

void recordFailure(const char* code) {
  const char* smoke = std::getenv("KEEL_BROWSER_BRIDGE_SMOKE");
  const char* smokePath =
      std::getenv("KEEL_BROWSER_BRIDGE_SMOKE_FAILURE_PATH");
  const std::string target =
      smoke != nullptr && std::string_view(smoke) == "1" && smokePath != nullptr
          ? smokePath
          : KEEL_BROWSER_LAST_FAILURE_PATH;
  const auto separator = target.find_last_of('/');
  if (separator == std::string::npos || separator == 0 ||
      !keel_browser::isSecureRootPath(
          target.substr(0, separator),
          keel_browser::SecurePathType::kDirectory)) {
    return;
  }
  std::time_t now = std::time(nullptr);
  struct tm utc {};
  std::array<char, 32> timestamp{};
  if (now == static_cast<std::time_t>(-1) ||
      gmtime_r(&now, &utc) == nullptr ||
      std::strftime(timestamp.data(), timestamp.size(), "%Y-%m-%dT%H:%M:%SZ",
                    &utc) == 0) {
    return;
  }
  const std::string body =
      "{\"code\":\"" + std::string(code) +
      "\",\"parentPid\":" + std::to_string(getppid()) +
      ",\"pid\":" + std::to_string(getpid()) +
      ",\"source\":\"launcher\",\"timestamp\":\"" + timestamp.data() +
      "\",\"version\":1}\n";
  if (body.size() > 1024)
    return;
  std::string temporary = target + ".XXXXXX";
  std::vector<char> temporaryPath(temporary.begin(), temporary.end());
  temporaryPath.push_back('\0');
  const int descriptor = mkstemp(temporaryPath.data());
  if (descriptor < 0)
    return;
  bool written =
      fcntl(descriptor, F_SETFD, FD_CLOEXEC) == 0 &&
      fchmod(descriptor, S_IRUSR | S_IWUSR) == 0;
  std::size_t offset = 0;
  while (written && offset < body.size()) {
    const ssize_t count =
        write(descriptor, body.data() + offset, body.size() - offset);
    if (count < 0 && errno == EINTR)
      continue;
    if (count <= 0) {
      written = false;
      break;
    }
    offset += static_cast<std::size_t>(count);
  }
  written = written && fsync(descriptor) == 0;
  if (close(descriptor) != 0)
    written = false;
  if (!written || rename(temporaryPath.data(), target.c_str()) != 0)
    unlink(temporaryPath.data());
}

int fail(const char* code) {
  recordFailure(code);
  std::fputs(code, stderr);
  std::fputc('\n', stderr);
  return 70;
}

std::string executablePath() {
  std::array<char, MAXPATHLEN> raw{};
  std::uint32_t size = raw.size();
  if (_NSGetExecutablePath(raw.data(), &size) != 0)
    return {};
  std::array<char, MAXPATHLEN> resolved{};
  if (::realpath(raw.data(), resolved.data()) == nullptr)
    return {};
  if (std::string_view(raw.data()) != std::string_view(resolved.data())) {
    return {};
  }
  return std::string(resolved.data());
}

void forwardSignal(int signal) {
  const pid_t target = static_cast<pid_t>(childPid);
  if (target > 1)
    kill(target, signal);
}

bool installSignalForwarding() {
  struct sigaction action{};
  action.sa_handler = forwardSignal;
  sigemptyset(&action.sa_mask);
  return sigaction(SIGTERM, &action, nullptr) == 0 &&
         sigaction(SIGINT, &action, nullptr) == 0 &&
         sigaction(SIGHUP, &action, nullptr) == 0;
}

bool restoreChildExitSignal() {
  struct sigaction action{};
  action.sa_handler = SIG_DFL;
  sigemptyset(&action.sa_mask);
  sigset_t childExit;
  sigemptyset(&childExit);
  sigaddset(&childExit, SIGCHLD);
  return sigaction(SIGCHLD, &action, nullptr) == 0 &&
         sigprocmask(SIG_UNBLOCK, &childExit, nullptr) == 0;
}

bool blockForwardedSignals(sigset_t* previous) {
  sigset_t blocked;
  sigemptyset(&blocked);
  sigaddset(&blocked, SIGTERM);
  sigaddset(&blocked, SIGINT);
  sigaddset(&blocked, SIGHUP);
  return sigprocmask(SIG_BLOCK, &blocked, previous) == 0;
}

void restoreChildSignals(const sigset_t& previous) {
  struct sigaction action{};
  action.sa_handler = SIG_DFL;
  sigemptyset(&action.sa_mask);
  sigaction(SIGTERM, &action, nullptr);
  sigaction(SIGINT, &action, nullptr);
  sigaction(SIGHUP, &action, nullptr);
  sigprocmask(SIG_SETMASK, &previous, nullptr);
}

const char* attestParentChainFailure(
    const keel_browser::LauncherLayout& layout, const std::string& self) {
  const auto nodeBefore = keel_browser::processIdentity(getppid());
  const auto launcherBefore =
      keel_browser::processIdentity(nodeBefore.parentPid);
  const auto chromeBefore =
      keel_browser::processIdentity(launcherBefore.parentPid);
  if (nodeBefore.executablePath != layout.nodePath)
    return "KEEL_BROWSER_LAUNCHER_PARENT_NODE_PATH_UNTRUSTED";
  if (launcherBefore.executablePath != self)
    return "KEEL_BROWSER_LAUNCHER_PARENT_HOST_PATH_UNTRUSTED";
  if (chromeBefore.executablePath != kChromePath)
    return "KEEL_BROWSER_LAUNCHER_PARENT_CHROME_PATH_UNTRUSTED";
  if (!keel_browser::processChainMatches(nodeBefore, launcherBefore,
                                           chromeBefore)) {
    return "KEEL_BROWSER_LAUNCHER_PARENT_CHAIN_UNTRUSTED";
  }
  if (!keel_browser::liveProcessSatisfies(nodeBefore.pid, layout.nodePath,
                                            keel_browser::localBrokerRequirement())) {
    return "KEEL_BROWSER_LAUNCHER_PARENT_NODE_UNTRUSTED";
  }
  if (!keel_browser::liveProcessSatisfies(launcherBefore.pid, self,
                                            keel_browser::localBrokerRequirement())) {
    return "KEEL_BROWSER_LAUNCHER_PARENT_HOST_UNTRUSTED";
  }
  const auto chromeStatus = keel_browser::liveProcessValidationStatus(
      chromeBefore.pid, kChromePath, keel_browser::chromeRequirement());
  if (keel_browser::classifyLiveProcessValidationStatus(chromeStatus) ==
      keel_browser::LiveProcessValidation::kRestartRequired) {
    return "KEEL_BROWSER_LAUNCHER_CHROME_RESTART_REQUIRED";
  }
  if (keel_browser::classifyLiveProcessValidationStatus(chromeStatus) !=
      keel_browser::LiveProcessValidation::kValid) {
    return "KEEL_BROWSER_LAUNCHER_PARENT_CHROME_UNTRUSTED";
  }
  const auto nodeAfter = keel_browser::processIdentity(nodeBefore.pid);
  const auto launcherAfter =
      keel_browser::processIdentity(launcherBefore.pid);
  const auto chromeAfter = keel_browser::processIdentity(chromeBefore.pid);
  if (!keel_browser::processIdentityMatches(nodeBefore, nodeAfter) ||
      !keel_browser::processIdentityMatches(launcherBefore, launcherAfter) ||
      !keel_browser::processIdentityMatches(chromeBefore, chromeAfter)) {
    return "KEEL_BROWSER_LAUNCHER_PARENT_IDENTITY_CHANGED";
  }
  return nullptr;
}

} // namespace

int main(int argc, char* argv[]) {
  const std::string self = executablePath();
  const auto layout = keel_browser::launcherLayout(self);
  const auto installed = keel_browser::installedLauncherLayout();
  if (argc == 2 && std::string_view(argv[1]) == "--attest-parent" &&
      allowsStagedSmokeLauncher()) {
    if (const char* failure = attestParentChainFailure(layout, self))
      return fail(failure);
    const ssize_t count =
        write(STDOUT_FILENO, kAttestedFrame.data(), kAttestedFrame.size());
    return count == static_cast<ssize_t>(kAttestedFrame.size()) ? EXIT_SUCCESS
                                                                : 70;
  }
  if (layout.bundleRoot.empty() || self != installed.hostPath ||
      !keel_browser::isSecureRootPath(
          self, keel_browser::SecurePathType::kExecutable) ||
      !keel_browser::isSecureRootPath(
          layout.bundleRoot, keel_browser::SecurePathType::kDirectory) ||
      !keel_browser::isSecureRootPath(
          layout.nodePath, keel_browser::SecurePathType::kExecutable) ||
      !keel_browser::isSecureRootPath(
          layout.scriptPath, keel_browser::SecurePathType::kRegularFile)) {
    return fail("KEEL_BROWSER_LAUNCHER_UNTRUSTED_PATH");
  }
  if (argc == 2 && std::string_view(argv[1]) == "--attest-parent") {
    if (const char* failure = attestParentChainFailure(layout, self))
      return fail(failure);
    const ssize_t count =
        write(STDOUT_FILENO, kAttestedFrame.data(), kAttestedFrame.size());
    return count == static_cast<ssize_t>(kAttestedFrame.size()) ? EXIT_SUCCESS
                                                                : 70;
  }
  const auto chromeParent = keel_browser::processIdentity(getppid());
  if (chromeParent.executablePath != kChromePath)
    return fail("KEEL_BROWSER_LAUNCHER_CHROME_PATH_MISMATCH");
  const auto chromeStatus = keel_browser::liveProcessValidationStatus(
      getppid(), kChromePath, keel_browser::chromeRequirement());
  if (keel_browser::classifyLiveProcessValidationStatus(chromeStatus) ==
      keel_browser::LiveProcessValidation::kRestartRequired)
    return fail("KEEL_BROWSER_LAUNCHER_CHROME_RESTART_REQUIRED");
  if (keel_browser::classifyLiveProcessValidationStatus(chromeStatus) !=
      keel_browser::LiveProcessValidation::kValid)
    return fail("KEEL_BROWSER_LAUNCHER_CHROME_SIGNATURE_INVALID");

  std::vector<std::string> argumentStorage{
      layout.nodePath,
      "--no-global-search-paths",
      layout.scriptPath,
  };
  for (int index = 1; index < argc; ++index) {
    argumentStorage.emplace_back(argv[index]);
  }
  std::vector<char*> arguments;
  arguments.reserve(argumentStorage.size() + 1);
  for (auto& argument : argumentStorage)
    arguments.push_back(argument.data());
  arguments.push_back(nullptr);

  auto environmentStorage =
      keel_browser::sanitizedLauncherEnvironment(environ);
  std::vector<char*> environment;
  environment.reserve(environmentStorage.size() + 1);
  for (auto& entry : environmentStorage)
    environment.push_back(entry.data());
  environment.push_back(nullptr);

  sigset_t previousSignals;
  if (!restoreChildExitSignal() ||
      !blockForwardedSignals(&previousSignals) || !installSignalForwarding())
    return fail("KEEL_BROWSER_LAUNCHER_SIGNAL_SETUP_FAILED");
  const pid_t launched = fork();
  if (launched < 0) {
    sigprocmask(SIG_SETMASK, &previousSignals, nullptr);
    return fail("KEEL_BROWSER_LAUNCHER_FORK_FAILED");
  }
  if (launched == 0) {
    restoreChildSignals(previousSignals);
    ::execve(layout.nodePath.c_str(), arguments.data(), environment.data());
    fail(errno == ENOENT ? "KEEL_BROWSER_LAUNCHER_RUNTIME_MISSING"
                         : "KEEL_BROWSER_LAUNCHER_EXEC_FAILED");
    _exit(70);
  }
  childPid = launched;
  if (sigprocmask(SIG_SETMASK, &previousSignals, nullptr) != 0) {
    kill(launched, SIGKILL);
    waitpid(launched, nullptr, 0);
    return fail("KEEL_BROWSER_LAUNCHER_SIGNAL_SETUP_FAILED");
  }
  int waitStatus = 0;
  while (waitpid(launched, &waitStatus, 0) < 0) {
    if (errno == EINTR)
      continue;
    kill(launched, SIGTERM);
    return fail("KEEL_BROWSER_LAUNCHER_WAIT_FAILED");
  }
  childPid = -1;
  return keel_browser::launcherChildExitCode(waitStatus);
}
