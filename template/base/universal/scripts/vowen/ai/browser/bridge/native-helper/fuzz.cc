#include "authorization-policy.h"

#include <cstddef>
#include <cstdint>
#include <string_view>

extern "C" int LLVMFuzzerTestOneInput(const std::uint8_t* data,
                                       std::size_t size) {
  const auto input = std::string_view(
      reinterpret_cast<const char*>(data), size);
  const auto result = keel_browser::parseGrant(input);
  if (result.error == keel_browser::GrantError::kNone) {
    static_cast<void>(keel_browser::authorizationReason(result.grant));
  } else {
    static_cast<void>(keel_browser::grantErrorCode(result.error));
  }
  return 0;
}
