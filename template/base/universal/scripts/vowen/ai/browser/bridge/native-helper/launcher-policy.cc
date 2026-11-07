#include "launcher-policy.h"

#include <sys/acl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <cerrno>
#include <string>
#include <string_view>

namespace keel_browser {
namespace {

constexpr std::string_view kLauncherSuffix =
    "/Contents/MacOS/browser-bridge-host";
constexpr std::string_view kInstalledLauncher =
    KEEL_BROWSER_INSTALLED_LAUNCHER;

bool shouldRemoveEnvironmentEntry(std::string_view entry) {
  const auto separator = entry.find('=');
  const std::string_view name = entry.substr(0, separator);
  return name == "NODE_OPTIONS" || name == "NODE_PATH" ||
         name == "LD_PRELOAD" || name.starts_with("DYLD_");
}

bool pathComponentIsSecure(std::string_view component, bool target,
                           SecurePathType type) {
  struct stat metadata{};
  const std::string path(component);
  errno = 0;
  acl_t acl = acl_get_file(path.c_str(), ACL_TYPE_EXTENDED);
  acl_entry_t entry = nullptr;
  const bool aclUnavailable =
      acl == nullptr && errno != ENOENT && errno != ENOTSUP;
  const bool aclInvalid = acl != nullptr && acl_valid(acl) != 0;
  errno = 0;
  int entryStatus =
      acl == nullptr ? 1 : acl_get_entry(acl, ACL_FIRST_ENTRY, &entry);
  bool hasAcl = false;
  bool hasUnsafeAcl = false;
  while (entryStatus == 0) {
    hasAcl = true;
    acl_tag_t tag = ACL_UNDEFINED_TAG;
    if (acl_get_tag_type(entry, &tag) != 0 || tag != ACL_EXTENDED_DENY) {
      hasUnsafeAcl = true;
    }
    errno = 0;
    entryStatus = acl_get_entry(acl, ACL_NEXT_ENTRY, &entry);
  }
  hasUnsafeAcl = hasUnsafeAcl ||
                 (entryStatus < 0 && errno != EINVAL);
  if (acl != nullptr)
    acl_free(acl);
  if (::lstat(path.c_str(), &metadata) != 0)
    return false;
  const bool ownerIsSafe = target ? metadata.st_uid == getuid()
                                  : metadata.st_uid == 0 ||
                                        metadata.st_uid == getuid();
  if (aclUnavailable || aclInvalid || hasUnsafeAcl || (hasAcl && target) ||
      !ownerIsSafe ||
      (metadata.st_mode & (S_IWGRP | S_IWOTH)) != 0 ||
      S_ISLNK(metadata.st_mode)) {
    return false;
  }
  if (!target)
    return S_ISDIR(metadata.st_mode);
  if (type == SecurePathType::kDirectory)
    return S_ISDIR(metadata.st_mode);
  if (!S_ISREG(metadata.st_mode))
    return false;
  return type != SecurePathType::kExecutable ||
         (metadata.st_mode & S_IXUSR) != 0;
}

} // namespace

LauncherLayout launcherLayout(std::string_view executablePath) {
  if (!executablePath.starts_with('/') ||
      !executablePath.ends_with(kLauncherSuffix) ||
      executablePath.size() <= kLauncherSuffix.size()) {
    return {};
  }
  const std::string root(
      executablePath.substr(0, executablePath.size() - kLauncherSuffix.size()));
  return {
      root,
      std::string(executablePath),
      root + "/Contents/MacOS/node",
      root + "/Contents/Resources/native-host.generated.mjs",
  };
}

LauncherLayout installedLauncherLayout() {
  return launcherLayout(kInstalledLauncher);
}

bool isSecureRootPath(std::string_view target, SecurePathType type) {
  if (target.empty() || !target.starts_with('/') || target.ends_with('/') ||
      target.find("//") != std::string_view::npos ||
      target.find("/./") != std::string_view::npos ||
      target.find("/../") != std::string_view::npos || target.ends_with("/.") ||
      target.ends_with("/..")) {
    return false;
  }
  if (!pathComponentIsSecure("/", target == "/", type))
    return false;
  std::size_t end = 1;
  while (end < target.size()) {
    end = target.find('/', end);
    if (end == std::string_view::npos)
      end = target.size();
    const bool isTarget = end == target.size();
    if (!pathComponentIsSecure(target.substr(0, end), isTarget, type)) {
      return false;
    }
    ++end;
  }
  return true;
}

std::vector<std::string>
sanitizedLauncherEnvironment(char* const environment[]) {
  std::vector<std::string> output;
  if (environment == nullptr)
    return output;
  for (std::size_t index = 0; environment[index] != nullptr; ++index) {
    const std::string_view entry(environment[index]);
    if (entry.find('=') == std::string_view::npos ||
        shouldRemoveEnvironmentEntry(entry)) {
      continue;
    }
    output.emplace_back(entry);
  }
  return output;
}

} // namespace keel_browser
