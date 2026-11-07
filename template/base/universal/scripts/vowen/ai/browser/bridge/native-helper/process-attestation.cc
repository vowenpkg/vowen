#include "process-attestation.h"

#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <libproc.h>

#include <array>

namespace keel_browser {
namespace {

constexpr std::string_view kChromeRequirement =
    "identifier \"com.google.Chrome\" and anchor apple generic and "
    "certificate leaf[subject.OU] = \"EQHXZ8M8AV\"";
#ifndef KEEL_BROWSER_LOCAL_BROKER_IDENTIFIER
#define KEEL_BROWSER_LOCAL_BROKER_IDENTIFIER "dev.vowen.vowen.browser_bridge"
#endif

constexpr std::string_view kLocalBrokerRequirement =
    "identifier \"" KEEL_BROWSER_LOCAL_BROKER_IDENTIFIER "\"";

} // namespace

std::string_view chromeRequirement() { return kChromeRequirement; }

std::string_view localBrokerRequirement() { return kLocalBrokerRequirement; }

bool securityRequirementIsValid(std::string_view requirement) {
  CFStringRef value = CFStringCreateWithBytes(
      kCFAllocatorDefault, reinterpret_cast<const UInt8*>(requirement.data()),
      requirement.size(), kCFStringEncodingUTF8, false);
  if (value == nullptr)
    return false;
  SecRequirementRef compiled = nullptr;
  const OSStatus status =
      SecRequirementCreateWithString(value, kSecCSDefaultFlags, &compiled);
  CFRelease(value);
  const bool valid = status == errSecSuccess && compiled != nullptr;
  if (compiled != nullptr)
    CFRelease(compiled);
  return valid;
}

ProcessIdentity processIdentity(pid_t pid) {
  proc_bsdinfo info{};
  std::array<char, PROC_PIDPATHINFO_MAXSIZE> path{};
  const int infoSize =
      proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info));
  const int pathSize = proc_pidpath(pid, path.data(), path.size());
  if (infoSize != sizeof(info) || pathSize <= 0)
    return {};
  return {
      pid,
      static_cast<pid_t>(info.pbi_ppid),
      info.pbi_start_tvsec,
      info.pbi_start_tvusec,
      std::string(path.data(), static_cast<std::size_t>(pathSize)),
  };
}

bool processIdentityMatches(const ProcessIdentity& left,
                            const ProcessIdentity& right) {
  return left.pid > 1 && left.pid == right.pid &&
         left.parentPid == right.parentPid &&
         left.startSeconds == right.startSeconds &&
         left.startMicroseconds == right.startMicroseconds &&
         left.executablePath == right.executablePath;
}

bool processChainMatches(const ProcessIdentity& child,
                         const ProcessIdentity& parent,
                         const ProcessIdentity& grandparent) {
  return child.pid > 1 && parent.pid > 1 && grandparent.pid > 1 &&
         child.parentPid == parent.pid && parent.parentPid == grandparent.pid;
}

LiveProcessValidation classifyLiveProcessValidationStatus(
    std::int32_t status) {
  if (status == errSecSuccess)
    return LiveProcessValidation::kValid;
  if (status == errSecCSStaticCodeChanged)
    return LiveProcessValidation::kRestartRequired;
  return LiveProcessValidation::kInvalid;
}

std::int32_t liveProcessValidationStatus(pid_t pid,
                                         std::string_view expectedPath,
                                         std::string_view requirement) {
  const ProcessIdentity before = processIdentity(pid);
  if (before.pid <= 1 || before.executablePath != expectedPath)
    return errSecCSGuestInvalid;

  const std::int64_t processNumber = pid;
  CFNumberRef processValue =
      CFNumberCreate(kCFAllocatorDefault, kCFNumberSInt64Type, &processNumber);
  if (processValue == nullptr)
    return errSecAllocate;
  const void* keys[] = {kSecGuestAttributePid};
  const void* values[] = {processValue};
  CFDictionaryRef attributes = CFDictionaryCreate(
      kCFAllocatorDefault, keys, values, 1, &kCFTypeDictionaryKeyCallBacks,
      &kCFTypeDictionaryValueCallBacks);
  CFRelease(processValue);
  if (attributes == nullptr)
    return errSecAllocate;

  SecCodeRef guest = nullptr;
  const OSStatus guestStatus = SecCodeCopyGuestWithAttributes(
      nullptr, attributes, kSecCSDefaultFlags, &guest);
  CFRelease(attributes);
  if (guestStatus != errSecSuccess)
    return guestStatus;
  if (guest == nullptr)
    return errSecCSGuestInvalid;

  CFStringRef requirementValue = CFStringCreateWithBytes(
      kCFAllocatorDefault, reinterpret_cast<const UInt8*>(requirement.data()),
      requirement.size(), kCFStringEncodingUTF8, false);
  if (requirementValue == nullptr) {
    CFRelease(guest);
    return errSecAllocate;
  }
  SecRequirementRef compiledRequirement = nullptr;
  const OSStatus requirementStatus = SecRequirementCreateWithString(
      requirementValue, kSecCSDefaultFlags, &compiledRequirement);
  CFRelease(requirementValue);
  if (requirementStatus != errSecSuccess) {
    if (compiledRequirement != nullptr)
      CFRelease(compiledRequirement);
    CFRelease(guest);
    return requirementStatus;
  }
  if (compiledRequirement == nullptr) {
    CFRelease(guest);
    return errSecCSReqInvalid;
  }
  const OSStatus validationStatus =
      SecCodeCheckValidity(guest, kSecCSStrictValidate, compiledRequirement);
  CFRelease(compiledRequirement);
  CFRelease(guest);
  if (validationStatus != errSecSuccess)
    return validationStatus;
  if (processIdentityMatches(before, processIdentity(pid)))
    return static_cast<std::int32_t>(errSecSuccess);
  return static_cast<std::int32_t>(errSecCSGuestInvalid);
}

bool liveProcessSatisfies(pid_t pid, std::string_view expectedPath,
                          std::string_view requirement) {
  return classifyLiveProcessValidationStatus(
             liveProcessValidationStatus(pid, expectedPath, requirement)) ==
         LiveProcessValidation::kValid;
}

} // namespace keel_browser
