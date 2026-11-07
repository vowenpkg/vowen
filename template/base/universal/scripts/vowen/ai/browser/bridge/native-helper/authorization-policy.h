#ifndef KEEL_BROWSER_AUTHORIZATION_POLICY_H
#define KEEL_BROWSER_AUTHORIZATION_POLICY_H

#include <cstddef>
#include <cstdint>
#include <string>
#include <string_view>

namespace keel_browser {

inline constexpr std::size_t kMaximumGrantBytes = 2048;
inline constexpr std::string_view kGrantHeader = "SOCKET-BROWSER-GRANT/1";
inline constexpr std::string_view kApprovedFrame =
    "SOCKET-BROWSER-GRANT-APPROVED/1\n";
inline constexpr std::string_view kExtensionOrigin =
    "chrome-extension://cejkjinmbjcelmoffbakbjninhhmjgfc/";
inline constexpr std::string_view kAppleTeam = "";
inline constexpr std::string_view kAuthorizerIdentifier =
    "dev.vowen.vowen.browser_bridge.authorizer";
inline constexpr std::string_view kBrokerIdentifier =
    "dev.vowen.vowen.browser_bridge";

enum class GrantError : std::uint8_t {
  kNone,
  kEmpty,
  kOversized,
  kInvalidUtf8,
  kInvalidShape,
  kInvalidDigest,
  kInvalidAction,
  kInvalidResource,
  kInvalidSession,
  kInvalidRevision,
  kInvalidOrigin,
};

struct Grant {
  std::string digest;
  std::string action;
  std::string resource;
  std::string session;
  std::uint64_t revision;
  std::string origin;
};

struct GrantParseResult {
  Grant grant;
  GrantError error;
};

GrantParseResult parseGrant(std::string_view input);
std::string authorizationReason(const Grant& grant);
const char* grantErrorCode(GrantError error);
bool validSigningChain(std::string_view authorizerIdentifier,
                       std::string_view authorizerTeam,
                       std::string_view brokerIdentifier,
                       std::string_view brokerTeam);

} // namespace keel_browser

#endif
