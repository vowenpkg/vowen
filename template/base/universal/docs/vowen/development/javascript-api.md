# JavaScript API names

Use `camelCase` for public JavaScript functions, methods, option keys, and result properties. Apply the same spelling in runtime exports, TypeScript declarations, examples, and consumer tests. For example, expose `findMatches`, accept `maxDepth`, and return `matchCount`.

Keep implementation code in its language's conventions. Rust functions can use `snake_case`, and Go identifiers retain the capitalization required for Go exports. Map those names at the binding or JavaScript wrapper boundary. A JavaScript consumer should use the same public names and types whether the package selects a native backend or WebAssembly.

Preserve names required by an external API, protocol, ABI, or standard. Document that requirement beside the binding or in the repository's API documentation. Apply this guide to names the package controls.

## Map names at the binding boundary

The `napi` and `napi-derive` bindings convert Rust function names to JavaScript `camelCase` automatically. For example, a Rust function named `js_text_to_doc` becomes `jsTextToDoc`. Use `#[napi(js_name = "aqsMatch")]` when the JavaScript spelling needs an explicit mapping. Check both the runtime export and its generated declaration against the [binding naming conventions](https://napi.rs/docs/concepts/naming-conventions).

With `wasm-bindgen`, explicitly map a Rust function such as `aqs_match` with `#[wasm_bindgen(js_name = aqsMatch)]`. Keep the Rust identifier unchanged. The [exported `js_name` documentation](https://wasm-bindgen.github.io/wasm-bindgen/reference/attributes/on-rust-exports/js_name.html) describes this mapping. Check methods and object properties as well as top-level functions.

For C++ and Go producers, choose the JavaScript name in the binding registration or wrapper. For example, map an internal `aqs_match` or Go `AqsMatch` function to the public `aqsMatch` function. Convert option and result keys at the same boundary. Keep externally required native symbols intact and test the wrapper that consumers import.

Choose one public spelling for each operation. Update the binding configuration, wrapper, declarations, documentation, and consumer tests together when changing that spelling. Keep generated files reproducible by editing their source or generator.

## Verify the published API

Run consumer tests against the package's published entrypoints and declarations. Install the packed artifact into a temporary consumer project when package exports or generated files determine what users receive. Direct imports from implementation source do not check that packaging boundary.

Exercise each supported native and WebAssembly backend explicitly so an automatic fallback cannot hide a missing export. Run the same JavaScript calls against both. Check function and method names, accepted option keys, returned property names, and value types. For example, a test that calls `findMatches` with `maxDepth` should read `matchCount` from either backend without renaming it.

Compile representative TypeScript consumer calls against the published declarations. Confirm that the declared names and signatures match the runtime API. Include rejection cases for unsupported option or result names when those cases verify the public contract. Record repository-specific commands and any required external naming exceptions in `docs/repo/`.
