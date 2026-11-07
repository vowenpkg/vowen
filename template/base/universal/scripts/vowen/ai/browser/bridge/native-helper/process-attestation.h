#ifndef KEEL_BROWSER_PROCESS_ATTESTATION_H
#define KEEL_BROWSER_PROCESS_ATTESTATION_H

#include <sys/types.h>

#include <cstdint>
#include <string>
#include <string_view>

namespace keel_browser {

struct ProcessIdentity {
  pid_t pid;
  pid_t parentPid;
  std::uint64_t startSeconds;
  std::uint64_t startMicroseconds;
  std::string executablePath;
};

enum class LiveProcessValidation {
  kInvalid,
  kRestartRequired,
  kValid,
};

ProcessIdentity processIdentity(pid_t pid);
std::string_view chromeRequirement();
std::string_view localBrokerRequirement();
bool securityRequirementIsValid(std::string_view requirement);
bool processIdentityMatches(const ProcessIdentity& left,
                            const ProcessIdentity& right);
bool processChainMatches(const ProcessIdentity& child,
                         const ProcessIdentity& parent,
                         const ProcessIdentity& grandparent);
LiveProcessValidation classifyLiveProcessValidationStatus(
    std::int32_t status);
std::int32_t liveProcessValidationStatus(pid_t pid,
                                         std::string_view expectedPath,
                                         std::string_view requirement);
bool liveProcessSatisfies(pid_t pid, std::string_view expectedPath,
                          std::string_view requirement);

} // namespace keel_browser

#endif
