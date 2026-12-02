# C++ coverage

The `cpp` lane measures C, C++, Objective-C, and Objective-C++ production sources with Clang source coverage.
Vowen runs the member's instrumented executors through its coverage budget ledger.
The member owns its build commands, test orchestrator, production source inventory, and coverage reports.

## Prepare the toolchain

Call `ensureLlvmCoverageTools(repoRoot)` from `.vowen/scripts/cover/llvm-toolchain.mts` during the prepare phase.
The external-tools registry pins the official LLVM archive and verifies its integrity.
The helper requires matching versions of Clang, Clang++, llvm-profdata, and llvm-cov from that archive.
Preparation and archive downloads occur outside the instrumented execution deadline.

The registry supports macOS arm64, Linux x64 and arm64, and Windows x64 and arm64.
A host without an archive fails preparation with an explicit error.
The helper does not select system LLVM or build LLVM from source.
Platform smoke tests remain necessary before declaring a member supported on a new host.

## Instrument production targets

Configure a separate coverage build directory with the returned compiler paths.
Set `CMAKE_C_COMPILER` and `CMAKE_OBJC_COMPILER` to `clang` when those languages are enabled.
Set `CMAKE_CXX_COMPILER` and `CMAKE_OBJCXX_COMPILER` to `clangxx` when those languages are enabled.
Keep the member's SDK and deployment target settings.

Include `.vowen/scripts/cover/llvm-coverage.cmake` after declaring the project.
Set `VOWEN_LLVM_COVERAGE_VERSION` to the verified helper result.
Set `VOWEN_LLVM_COVERAGE_PROFILE` to an absolute scratch path containing `%m` and `%p`.
Call `vowen_enable_llvm_coverage(target)` for each production target and executable that contributes coverage.
The function instruments compilation and linking without changing ordinary build targets.

Record `createLlvmCoverageManifest` after building and before running tests.
Persist its object and source hashes outside the empty profile directory.
Run the member's test orchestrator against these instrumented outputs.
Use fresh profile directories for each run.
Do not remove production sources or change test deadlines to improve the result.

## Export and aggregate

Call `exportLlvmCoverage` from `.vowen/scripts/cover/llvm-report.mts` during the report phase.
Pass the prepared manifest, matched tools, execution profiles, instrumented objects, merged profile path, and declared source roots.
The report verifies prepared object and source hashes before merging profiles.
LLVM 22.1.8 omits binary IDs from Mach-O profiles.
Its binary-ID checks do not establish object identity on macOS.
Each root names its required production translation units through `requiredSources`.
The helper exports all objects together and disables remote debuginfod lookups.
It rejects duplicate records, overlapping roots, missing sources, failed tools, and roots without measurable lines.
Empty header records remain valid when their root has executable lines.

Return one LCOV report for each declared root through the existing C++ delegate manifest.
Vowen divides summed covered units by summed total units across enabled languages.
Go contributes statements; JavaScript, Rust, and C++ contribute lines.
The cumulative executable coverage report retains each component count and unit.
Type coverage remains separate.
Set `cover.cumulativeCoverageThreshold` to enforce a minimum cumulative percentage on complete runs.
Scoped runs report partial coverage and do not publish a complete cumulative result.
