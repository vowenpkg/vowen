#import <Foundation/Foundation.h>
#import <LocalAuthentication/LocalAuthentication.h>
#import <Security/Security.h>

#include <libproc.h>
#include <sys/acl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <array>
#include <atomic>
#include <cerrno>
#include <cstdio>
#include <memory>
#include <string>
#include <string_view>

#include "authorization-policy.h"
#include "launcher-policy.h"
#include "process-attestation.h"

@protocol KeelBrowserAuthorizationContext
@property(nonatomic, copy) NSString* localizedFallbackTitle;
@property(nonatomic) NSTimeInterval touchIDAuthenticationAllowableReuseDuration;
- (BOOL)canEvaluatePolicy:(LAPolicy)policy error:(NSError**)error;
- (void)evaluatePolicy:(LAPolicy)policy
       localizedReason:(NSString*)reason
                 reply:(void (^)(BOOL, NSError*))reply;
- (void)invalidate;
@end

namespace {

constexpr int kInputExit = 64;
constexpr int kCallerExit = 65;
constexpr int kUnavailableExit = 66;
constexpr int kDeniedExit = 67;
constexpr std::string_view kChromePath =
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
constexpr std::string_view kAuthorizerRequirement =
    "identifier \"dev.vowen.vowen.browser_bridge.authorizer\"";

struct SignedIdentity {
  NSString* identifier;
  NSString* team;
};

int fail(const char* code, int status) {
  std::fputs(code, stderr);
  std::fputc('\n', stderr);
  return status;
}

std::string processPath(pid_t pid) {
  std::array<char, PROC_PIDPATHINFO_MAXSIZE> buffer{};
  const int length = proc_pidpath(pid, buffer.data(), buffer.size());
  return length > 0
             ? std::string(buffer.data(), static_cast<std::size_t>(length))
             : std::string();
}

pid_t parentPid(pid_t pid) {
  proc_bsdinfo info{};
  const int length =
      proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, sizeof(info));
  return length == sizeof(info) ? static_cast<pid_t>(info.pbi_ppid) : -1;
}

bool isSecureInstalledExecutable(std::string_view path) {
  struct stat metadata{};
  const std::string ownedPath(path);
  errno = 0;
  acl_t acl = acl_get_file(ownedPath.c_str(), ACL_TYPE_EXTENDED);
  acl_entry_t entry = nullptr;
  const bool aclUnavailable =
      acl == nullptr && errno != ENOENT && errno != ENOTSUP;
  const bool aclInvalid = acl != nullptr && acl_valid(acl) != 0;
  errno = 0;
  const int entryStatus =
      acl == nullptr ? 1 : acl_get_entry(acl, ACL_FIRST_ENTRY, &entry);
  const bool hasAcl = entryStatus == 0;
  const bool aclIterationFailed = entryStatus < 0 && errno != EINVAL;
  if (acl != nullptr)
    acl_free(acl);
  return !path.empty() && !aclUnavailable && !aclInvalid &&
         !aclIterationFailed && !hasAcl &&
         ::lstat(ownedPath.c_str(), &metadata) == 0 &&
         metadata.st_uid == getuid() &&
         S_ISREG(metadata.st_mode) &&
         (metadata.st_mode & (S_IWGRP | S_IWOTH)) == 0 &&
         (metadata.st_mode & S_IXUSR) != 0;
}

SecStaticCodeRef staticCode(std::string_view path) {
  NSString* value = [[NSString alloc] initWithBytes:path.data()
                                             length:path.size()
                                           encoding:NSUTF8StringEncoding];
  if (value == nil)
    return nullptr;
  SecStaticCodeRef code = nullptr;
  const OSStatus status = SecStaticCodeCreateWithPath(
      (__bridge CFURLRef)[NSURL fileURLWithPath:value], kSecCSDefaultFlags,
      &code);
  return status == errSecSuccess ? code : nullptr;
}

SignedIdentity signedIdentity(std::string_view path,
                              std::string_view requirementSource) {
  SecStaticCodeRef code = staticCode(path);
  if (code == nullptr)
    return {nil, nil};
  NSString* requirementText =
      [[NSString alloc] initWithBytes:requirementSource.data()
                               length:requirementSource.size()
                             encoding:NSUTF8StringEncoding];
  SecRequirementRef requirement = nullptr;
  const OSStatus requirementStatus = SecRequirementCreateWithString(
      (__bridge CFStringRef)requirementText, kSecCSDefaultFlags, &requirement);
  if (requirementStatus != errSecSuccess || requirement == nullptr ||
      SecStaticCodeCheckValidity(code, kSecCSStrictValidate, requirement) !=
          errSecSuccess) {
    if (requirement != nullptr)
      CFRelease(requirement);
    CFRelease(code);
    return {nil, nil};
  }
  CFRelease(requirement);
  CFDictionaryRef information = nullptr;
  const OSStatus status = SecCodeCopySigningInformation(
      code, kSecCSSigningInformation, &information);
  CFRelease(code);
  if (status != errSecSuccess || information == nullptr)
    return {nil, nil};
  NSDictionary* dictionary = (__bridge NSDictionary*)information;
  NSString* team = dictionary[(__bridge NSString*)kSecCodeInfoTeamIdentifier];
  NSString* identifier = dictionary[(__bridge NSString*)kSecCodeInfoIdentifier];
  SignedIdentity result{[identifier copy], [team copy]};
  CFRelease(information);
  return result;
}

bool trustedCaller() {
  const pid_t brokerPid = getppid();
  const pid_t launcherPid = parentPid(brokerPid);
  const pid_t chromePid = parentPid(launcherPid);
  if (brokerPid <= 1 || launcherPid <= 1 || chromePid <= 1)
    return false;
  const auto layout = keel_browser::installedLauncherLayout();
  const auto brokerBefore = keel_browser::processIdentity(brokerPid);
  const auto launcherBefore = keel_browser::processIdentity(launcherPid);
  const auto chromeBefore = keel_browser::processIdentity(chromePid);
  const std::string selfPath = processPath(getpid());
  const std::string brokerPath = processPath(brokerPid);
  if (!isSecureInstalledExecutable(selfPath) ||
      !isSecureInstalledExecutable(brokerPath) ||
      brokerBefore.executablePath != layout.nodePath ||
      launcherBefore.executablePath != layout.hostPath ||
      chromeBefore.executablePath != kChromePath ||
      !keel_browser::processChainMatches(brokerBefore, launcherBefore,
                                           chromeBefore) ||
      !keel_browser::liveProcessSatisfies(brokerPid, layout.nodePath,
                                            keel_browser::localBrokerRequirement()) ||
      !keel_browser::liveProcessSatisfies(launcherPid, layout.hostPath,
                                            keel_browser::localBrokerRequirement()) ||
      !keel_browser::liveProcessSatisfies(chromePid, kChromePath,
                                            keel_browser::chromeRequirement())) {
    return false;
  }
  const auto brokerAfter = keel_browser::processIdentity(brokerPid);
  const auto launcherAfter = keel_browser::processIdentity(launcherPid);
  const auto chromeAfter = keel_browser::processIdentity(chromePid);
  if (!keel_browser::processIdentityMatches(brokerBefore, brokerAfter) ||
      !keel_browser::processIdentityMatches(launcherBefore, launcherAfter) ||
      !keel_browser::processIdentityMatches(chromeBefore, chromeAfter)) {
    return false;
  }
  const SignedIdentity self = signedIdentity(selfPath, kAuthorizerRequirement);
  const SignedIdentity broker =
      signedIdentity(brokerPath, keel_browser::localBrokerRequirement());
  const char* selfIdentifier = self.identifier.UTF8String;
  const char* selfTeam = self.team.UTF8String;
  const char* brokerIdentifier = broker.identifier.UTF8String;
  const char* brokerTeam = broker.team.UTF8String;
  return keel_browser::validSigningChain(
      selfIdentifier == nullptr ? "" : selfIdentifier,
      selfTeam == nullptr ? "" : selfTeam,
      brokerIdentifier == nullptr ? "" : brokerIdentifier,
      brokerTeam == nullptr ? "" : brokerTeam);
}

std::string readGrant() {
  std::string input;
  input.reserve(keel_browser::kMaximumGrantBytes);
  std::array<char, 512> buffer{};
  while (true) {
    const ssize_t count = ::read(STDIN_FILENO, buffer.data(), buffer.size());
    if (count == 0)
      return input;
    if (count < 0) {
      if (errno == EINTR)
        continue;
      return {};
    }
    input.append(buffer.data(), static_cast<std::size_t>(count));
    if (input.size() > keel_browser::kMaximumGrantBytes)
      return input;
  }
}

int authorize(const keel_browser::Grant& grant,
              id<KeelBrowserAuthorizationContext> context,
              dispatch_time_t deadline,
              ssize_t (*writeFrame)(int, const void*, size_t)) {
  NSString* reason = [NSString
      stringWithUTF8String:keel_browser::authorizationReason(grant).c_str()];
  if (reason == nil || reason.length > 512) {
    return fail("KEEL_BROWSER_AUTH_REASON_INVALID", kInputExit);
  }
  context.localizedFallbackTitle = @"";
  context.touchIDAuthenticationAllowableReuseDuration = 0;
  NSError* availabilityError = nil;
  if (![context
          canEvaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics
                      error:&availabilityError]) {
    [context invalidate];
    return fail("KEEL_BROWSER_AUTH_BIOMETRY_UNAVAILABLE", kUnavailableExit);
  }
  dispatch_semaphore_t semaphore = dispatch_semaphore_create(0);
  const auto approved = std::make_shared<std::atomic_bool>(false);
  const auto settled = std::make_shared<std::atomic_bool>(false);
  [context evaluatePolicy:LAPolicyDeviceOwnerAuthenticationWithBiometrics
          localizedReason:reason
                    reply:^(BOOL success, NSError* error) {
                      if (settled->exchange(true))
                        return;
                      approved->store(success && error == nil);
                      dispatch_semaphore_signal(semaphore);
                    }];
  const long waitStatus = dispatch_semaphore_wait(semaphore, deadline);
  [context invalidate];
  if (waitStatus != 0)
    return fail("KEEL_BROWSER_AUTH_BIOMETRY_TIMEOUT", kDeniedExit);
  if (!approved->load())
    return fail("KEEL_BROWSER_AUTH_BIOMETRY_DENIED", kDeniedExit);
  const auto approvedFrame = keel_browser::kApprovedFrame;
  const ssize_t written =
      writeFrame(STDOUT_FILENO, approvedFrame.data(), approvedFrame.size());
  return written == static_cast<ssize_t>(approvedFrame.size())
             ? EXIT_SUCCESS
             : fail("KEEL_BROWSER_AUTH_OUTPUT_FAILED", kDeniedExit);
}

} // namespace

int main() {
  @autoreleasepool {
    const std::string input = readGrant();
    const auto parsed = keel_browser::parseGrant(input);
    if (parsed.error != keel_browser::GrantError::kNone) {
      return fail(keel_browser::grantErrorCode(parsed.error), kInputExit);
    }
    if (!trustedCaller()) {
      return fail("KEEL_BROWSER_AUTH_CALLER_UNTRUSTED", kCallerExit);
    }
    return authorize(
        parsed.grant,
        (id<KeelBrowserAuthorizationContext>)[[LAContext alloc] init],
        dispatch_time(DISPATCH_TIME_NOW, 60 * NSEC_PER_SEC), ::write);
  }
}
