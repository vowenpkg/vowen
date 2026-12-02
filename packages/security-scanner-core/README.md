# Vowen package security scanner core

Shared Bun and Aube scanner logic. It submits exact npm package versions in
batches of up to 100 to the public PURL batch API with alerts enabled. It has
no API key and no runtime package dependencies.

Only an npm artifact record with no malware alert is treated as clear. Malware,
unknown or incomplete coverage, unsupported results, malformed responses, and
network failures return fatal advisories. Clear results are cached locally for
60 seconds; incomplete results and errors are never cached.

The anonymous PURL API path currently supports npm. This scanner evaluates the
malware alerts returned by that public endpoint; no alert means no _known_
malware alert, not proof that a package is safe. It does not claim
vulnerability, license, author, or enterprise policy coverage. Non-npm sources
and versions that are not exact semantic versions fail closed with an advisory.
