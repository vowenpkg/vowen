#include "authorization-policy.h"

#include <array>
#include <charconv>
#include <limits>
#include <vector>

namespace keel_browser {
namespace {

bool isLowerHex(std::string_view value) {
  if (value.size() != 64)
    return false;
  for (const char character : value) {
    if (!((character >= '0' && character <= '9') ||
          (character >= 'a' && character <= 'f'))) {
      return false;
    }
  }
  return true;
}

bool isRestrictedAscii(std::string_view value, std::size_t maximum) {
  if (value.empty() || value.size() > maximum)
    return false;
  for (const unsigned char character : value) {
    if (!((character >= 'a' && character <= 'z') ||
          (character >= 'A' && character <= 'Z') ||
          (character >= '0' && character <= '9') || character == '.' ||
          character == '-' || character == '_' || character == ':')) {
      return false;
    }
  }
  return true;
}

bool isValidUtf8(std::string_view value) {
  std::size_t index = 0;
  while (index < value.size()) {
    const auto first = static_cast<unsigned char>(value[index]);
    if (first <= 0x7f) {
      ++index;
      continue;
    }
    std::size_t continuationCount = 0;
    std::uint32_t codepoint = 0;
    if ((first & 0xe0) == 0xc0) {
      continuationCount = 1;
      codepoint = first & 0x1f;
    } else if ((first & 0xf0) == 0xe0) {
      continuationCount = 2;
      codepoint = first & 0x0f;
    } else if ((first & 0xf8) == 0xf0) {
      continuationCount = 3;
      codepoint = first & 0x07;
    } else {
      return false;
    }
    if (index + continuationCount >= value.size())
      return false;
    for (std::size_t offset = 1; offset <= continuationCount; ++offset) {
      const auto next = static_cast<unsigned char>(value[index + offset]);
      if ((next & 0xc0) != 0x80)
        return false;
      codepoint = (codepoint << 6) | (next & 0x3f);
    }
    const std::array<std::uint32_t, 4> minimum = {0, 0x80, 0x800, 0x10000};
    if (codepoint < minimum[continuationCount] || codepoint > 0x10ffff ||
        (codepoint >= 0xd800 && codepoint <= 0xdfff)) {
      return false;
    }
    index += continuationCount + 1;
  }
  return true;
}

bool containsControl(std::string_view value) {
  std::size_t index = 0;
  while (index < value.size()) {
    const auto first = static_cast<unsigned char>(value[index]);
    std::size_t continuationCount = 0;
    std::uint32_t codepoint = first;
    if ((first & 0xe0) == 0xc0) {
      continuationCount = 1;
      codepoint = first & 0x1f;
    } else if ((first & 0xf0) == 0xe0) {
      continuationCount = 2;
      codepoint = first & 0x0f;
    } else if ((first & 0xf8) == 0xf0) {
      continuationCount = 3;
      codepoint = first & 0x07;
    }
    for (std::size_t offset = 1; offset <= continuationCount; ++offset) {
      codepoint = (codepoint << 6) |
                  (static_cast<unsigned char>(value[index + offset]) & 0x3f);
    }
    if (codepoint <= 0x1f || (codepoint >= 0x7f && codepoint <= 0x9f) ||
        (codepoint >= 0x200b && codepoint <= 0x200f) ||
        (codepoint >= 0x2028 && codepoint <= 0x202e) ||
        (codepoint >= 0x2060 && codepoint <= 0x206f) || codepoint == 0xfeff) {
      return true;
    }
    index += continuationCount + 1;
  }
  return false;
}

std::vector<std::string_view> splitLines(std::string_view input) {
  std::vector<std::string_view> lines;
  std::size_t start = 0;
  while (start < input.size()) {
    const auto end = input.find('\n', start);
    if (end == std::string_view::npos)
      return {};
    lines.push_back(input.substr(start, end - start));
    start = end + 1;
  }
  return lines;
}

} // namespace

GrantParseResult parseGrant(std::string_view input) {
  if (input.empty())
    return {{}, GrantError::kEmpty};
  if (input.size() > kMaximumGrantBytes)
    return {{}, GrantError::kOversized};
  const auto lines = splitLines(input);
  if (lines.size() != 7 || lines[0] != kGrantHeader) {
    return {{}, GrantError::kInvalidShape};
  }
  if (!isLowerHex(lines[1]))
    return {{}, GrantError::kInvalidDigest};
  if (!isRestrictedAscii(lines[2], 128)) {
    return {{}, GrantError::kInvalidAction};
  }
  if (lines[3].empty() || lines[3].size() > 512) {
    return {{}, GrantError::kInvalidResource};
  }
  if (!isValidUtf8(lines[3]))
    return {{}, GrantError::kInvalidUtf8};
  if (containsControl(lines[3]))
    return {{}, GrantError::kInvalidResource};
  if (!isRestrictedAscii(lines[4], 128)) {
    return {{}, GrantError::kInvalidSession};
  }
  std::uint64_t revision = 0;
  const auto revisionResult = std::from_chars(
      lines[5].data(), lines[5].data() + lines[5].size(), revision);
  if (lines[5].empty() || revisionResult.ec != std::errc{} ||
      revisionResult.ptr != lines[5].data() + lines[5].size() ||
      revision > static_cast<std::uint64_t>(
                     std::numeric_limits<std::int64_t>::max())) {
    return {{}, GrantError::kInvalidRevision};
  }
  if (lines[6] != kExtensionOrigin) {
    return {{}, GrantError::kInvalidOrigin};
  }
  return {{std::string(lines[1]), std::string(lines[2]), std::string(lines[3]),
           std::string(lines[4]), revision, std::string(lines[6])},
          GrantError::kNone};
}

std::string authorizationReason(const Grant& grant) {
  return "Approve " + grant.action + " for " + grant.resource +
         "\nSession: " + grant.session + " r" + std::to_string(grant.revision) +
         "\nRequest: " + grant.digest;
}

const char* grantErrorCode(GrantError error) {
  switch (error) {
  case GrantError::kNone:
    return "KEEL_BROWSER_AUTH_OK";
  case GrantError::kEmpty:
    return "KEEL_BROWSER_AUTH_INPUT_EMPTY";
  case GrantError::kOversized:
    return "KEEL_BROWSER_AUTH_INPUT_OVERSIZED";
  case GrantError::kInvalidUtf8:
    return "KEEL_BROWSER_AUTH_INPUT_UTF8";
  case GrantError::kInvalidShape:
    return "KEEL_BROWSER_AUTH_INPUT_SHAPE";
  case GrantError::kInvalidDigest:
    return "KEEL_BROWSER_AUTH_INPUT_DIGEST";
  case GrantError::kInvalidAction:
    return "KEEL_BROWSER_AUTH_INPUT_ACTION";
  case GrantError::kInvalidResource:
    return "KEEL_BROWSER_AUTH_INPUT_RESOURCE";
  case GrantError::kInvalidSession:
    return "KEEL_BROWSER_AUTH_INPUT_SESSION";
  case GrantError::kInvalidRevision:
    return "KEEL_BROWSER_AUTH_INPUT_REVISION";
  case GrantError::kInvalidOrigin:
    return "KEEL_BROWSER_AUTH_INPUT_ORIGIN";
  }
  return "KEEL_BROWSER_AUTH_INPUT_INVALID";
}

bool validSigningChain(std::string_view authorizerIdentifier,
                       std::string_view authorizerTeam,
                       std::string_view brokerIdentifier,
                       std::string_view brokerTeam) {
  return authorizerIdentifier == kAuthorizerIdentifier &&
         authorizerTeam == kAppleTeam && brokerIdentifier == kBrokerIdentifier &&
         brokerTeam == kAppleTeam;
}

} // namespace keel_browser
