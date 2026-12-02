# Conversational editing examples

Read `docs/vowen/agents.md/prose-style-and-doctrine.md` for conversational policy and surface formatting.
Follow `docs/vowen/agents.md/reporting-in-ste100.md` when writing guidance conflicts.
The examples below illustrate edits. Their measurements are fictional.

## Replace a preamble with the finding

Before: "Thanks for flagging this! I took a look and it seems like there might be an issue with the cache."

After: "The cache key uses a timestamp that the filesystem rounds to two seconds. Distinct writes can therefore produce the same key."

## Replace an unsupported adjective with evidence

Before: "This should be significantly more performant."

After: "The local benchmark measured 700ms for the parser across 12 runs. The previous build measured 900ms with the same input."

## Explain a requested change

Before: "Same here."

After: "Use `get(object, key)` here because it handles inherited keys."

## Make an upstream request collaborative

Before: "I expect the following behavior: add support for protocol version 2 and update the transport types."

After: "Could this package support protocol version 2? This support would let clients use the new transport types."

<details>
<summary><b>Possible implementation</b> - update the protocol and transport types</summary>

One option is to update the protocol types first. The transport types could then use the new protocol types.

</details>

## Keep evidence inside a GitHub fold

```markdown
The cache-key change reduces parser time in this local benchmark.

<details>
<summary><b>Benchmark result</b> - parser time falls from 900ms to 700ms</summary>

The parser took 700ms across 12 runs with the same input.

| Build    | Measured time |
| -------- | ------------- |
| Previous | 900ms         |
| Current  | 700ms         |

</details>
```

Check the summary, opening sentence, and evidence against `.vowen/scripts/prose/pr-body-law.mts`.
Use the surface registry in `.vowen/scripts/prose/outbound-surfaces.mts` before applying GitHub formatting to another service.
