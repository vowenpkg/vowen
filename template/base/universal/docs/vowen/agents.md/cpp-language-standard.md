# C++ language standard

Prefer the newest published ISO C++ standard supported by the repository's
required compilers, standard libraries, and platform SDKs. Experimental drafts
are not the default. Verify support for the features used on every required
build target; accepting a compiler flag alone is insufficient.

Set the language standard explicitly. Keep C++ and Objective-C++ targets at the
same language level. With CMake, set `CXX_STANDARD_REQUIRED` and
`OBJCXX_STANDARD_REQUIRED` for the languages used so configuration cannot
silently select an older level. Avoid competing standard flags across targets.

## Repository constraints

Document an older standard in the repository's build guidance. Name the
required compiler, library, SDK, dependency, or deployment constraint and the
condition that permits an upgrade. Verify the constraint before retaining it.
Do not copy another repository's older baseline without a matching requirement.

Keep language selection separate from binary compatibility. An older glibc
deployment floor does not inherently require an older C++ language standard.
The selected compiler, standard library, linker, and sysroot must still produce
binaries compatible with that floor. Check linked symbol versions and test the
minimum supported runtime; newer library features can add runtime requirements.

Apply the same distinction to the minimum OS version and CPU instruction set.
See [portable microarchitecture](portable-microarch.md) for CPU baseline rules.
