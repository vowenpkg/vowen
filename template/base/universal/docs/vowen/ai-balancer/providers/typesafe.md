# TypeSafe provider policy

**Reviewed:** September 17, 2026

This policy covers direct TypeSafe API use under its ordinary published terms.
It does not cover gateways, whether they use gateway-supplied credentials or
bring-your-own-key credentials. Those routes can have different agreements.

## Vowen use

The vowen permits authorized public and private inputs under ordinary TypeSafe
terms. Use the existing user and organization authorization for the task. This
policy adds no per-call approval. Send only the context that the judgment
needs. Exclude credentials, tokens, session cookies, authorization headers,
password or one-time-password fields, and other secret-bearing content from
the judgment input and context. The direct API still uses its credential in
the transport authentication header.

Enterprise zero data retention is an optional account guarantee. Public
documentation says that TypeSafe offers it. No account-specific zero-retention
entitlement was verified. Its absence does not block authorized use under the
ordinary terms.

TypeSafe Jev supplies typed judgments. It does not supply an LLM conversation.
Keep the question, closed candidates, and required context bounded. The LLM
conversation remains subject to the policy for its own provider and route. A
stored Jev judgment does not prove that TypeSafe deleted its input or output.

This policy does not establish implementation status. The
[AI balancer launch guide](../../ai-balancer.md) is authoritative for available
commands.

## Published evidence

| Topic                                  | Evidence and limit                                                                                                                                                                                                                                                                                                                   |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Training                               | The [privacy policy](https://typesafe.ai/legal/privacy-policy), updated November 19, 2025, says TypeSafe does not use inputs for training or fine-tuning. [MCA](https://typesafe.ai/legal/mca) section 4.1 also requires prior consent before customer data trains model weights. These statements do not establish zero retention.  |
| Retention                              | The privacy policy gives no fixed deletion deadline for prompts or outputs. [DPA](https://typesafe.ai/legal/data-processing) Schedule I, section 8 uses purpose-based retention for Customer Personal Data. The DPA does not cover all source code or all service data.                                                              |
| Telemetry and backups                  | MCA section 4.3 permits derived telemetry, including technical logs, hashes, statistics, and classifications. MCA section 10.3 permits confidential information in standard backups under confidentiality restrictions. Neither section supplies a fixed deletion deadline.                                                          |
| Hosting                                | The privacy policy describes United States hosting. No European Union residency option was verified.                                                                                                                                                                                                                                 |
| Subprocessors and controls             | DPA sections 3.1 and 3.2 cover subprocessor obligations and a 15-day objection period. Schedule I, section 11 refers to [Trust Center controls](https://trust.typesafe.ai/controls). The controls and [subprocessor](https://trust.typesafe.ai/subprocessors) pages returned application shells, so their details remain unverified. |
| Incidents                              | DPA section 5.2 requires notice within 72 hours after TypeSafe becomes aware of a Customer Personal Data incident.                                                                                                                                                                                                                   |
| Zero retention                         | TypeSafe's [legal documentation](https://docs.typesafe.ai/legal) says enterprise zero data retention is available by request. No current account entitlement was verified.                                                                                                                                                           |
| Performance information and benchmarks | MCA section 2.3(f) restricts publishing performance information or service benchmark results. Review the agreement before publishing an evaluation.                                                                                                                                                                                  |

## Unknowns

No reviewed public source gives fixed retention periods for prompts, outputs,
service logs, caches, or backups. Current subprocessor names and detailed Trust
Center controls were not verified. Account-specific zero retention and current
SOC 2 Type 2 completion were not verified.

## Sources

- [Privacy policy](https://typesafe.ai/legal/privacy-policy), updated November 19, 2025
- [Data processing addendum](https://typesafe.ai/legal/data-processing), updated April 24, 2026
- [Legal documentation](https://docs.typesafe.ai/legal)
- [Master Customer Agreement](https://typesafe.ai/legal/mca), updated August 27, 2026
- [Trust Center controls](https://trust.typesafe.ai/controls)
- [Trust Center subprocessors](https://trust.typesafe.ai/subprocessors)

Recheck these sources when TypeSafe changes its terms, the route changes, or an
account-specific guarantee becomes relevant.
