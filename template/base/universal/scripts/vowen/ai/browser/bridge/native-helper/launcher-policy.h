#ifndef KEEL_BROWSER_LAUNCHER_POLICY_H
#define KEEL_BROWSER_LAUNCHER_POLICY_H

#include <string>
#include <string_view>
#include <vector>

namespace keel_browser {

struct LauncherLayout {
  std::string bundleRoot;
  std::string hostPath;
  std::string nodePath;
  std::string scriptPath;
};

enum class SecurePathType { kDirectory, kExecutable, kRegularFile };

LauncherLayout launcherLayout(std::string_view executablePath);
LauncherLayout installedLauncherLayout();
bool isSecureRootPath(std::string_view target, SecurePathType type);
std::vector<std::string>
sanitizedLauncherEnvironment(char* const environment[]);

} // namespace keel_browser

#endif
