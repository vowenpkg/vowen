# Planned package intelligence API v1

Vowen plans two authenticated API v1 endpoints for checks and package summaries. These endpoints are planned and unreleased. Do not use them in a live consumer.

## Scope

The first release will accept explicitly versioned public npm and PyPI package URLs (PURLs). It will evaluate available package facts with the selected organization's default policy. The request selects an organization in its URL, and authorization must permit package listing for that organization.

The endpoints will not create scans or schedule scans. Missing data can produce `pending`, `unknown`, or `error` results. The API will not evaluate private uploads or scan stages. Keep private stage handling in its existing organization-owned scan flow.

The `checks` endpoint will return one decision for each input package. The `summaries` endpoint will also return resolved artifact facts and alert findings. Each summary artifact will include its own scores; the response will not combine scores across release files.

## Request

Send a JSON body with a `packages` array. Each entry has one versioned PURL. The API will preserve input order and return one result per entry, including repeated PURLs.

```http
POST /v1/orgs/example-team/packages/checks
Content-Type: application/json
```

Use `POST /v1/orgs/{org_slug}/packages/summaries` for artifact and alert details. It accepts the same request body.

```json
{
  "packages": [
    { "purl": "pkg:npm/example-package@1.2.3" },
    { "purl": "pkg:pypi/example-package@1.2.3" }
  ]
}
```

The current contract allows 1 to 100 entries. Each PURL can contain 1 to 2048 characters. The request body limit is 256 KiB. The body cannot select a different organization, repository, or label. It cannot request a scan or provide an artifact ID, upload, or hash.

## Authentication and policy

Authenticate each request with the supported Vowen session or token. Do not put an API key in an example, template, source file, or client bundle. The organization slug in the URL is explicit; do not infer an organization from a local default.

The response context identifies the organization and the revision of its default policy used for evaluation. The organization policy applies to public package facts. It does not make private organization artifacts public.

Responses will use `Cache-Control: private, no-store`. Do not cache organization decisions in a shared cache. The policy context builder has a 30-second cache for some Vowen-side flags that do not use the organization revision. The API does not promise immediate consistency for those flags.

## Decisions and incomplete data

Treat only a complete result with action `allow`, `warn`, or `monitor` as a completed policy evaluation. Treat `indeterminate` as unresolved. A result with action `block` remains blocking when other artifacts are incomplete.

An empty alert list does not prove that a package is safe. Check `status`, `coverage.complete`, `coverage.reason`, and `freshness.state` with the action. `unknown`, `pending`, `error`, `unsupported`, stale freshness, and incomplete coverage do not mean clean.

The response's `evaluatedAt` value records when the API evaluated available facts. `analysisAt` is null because the first release does not have a trustworthy analysis timestamp. Do not present `evaluatedAt` as a scan date or freshness guarantee.

## Checks and summaries

Use checks when a consumer needs a policy decision and reasons. Use summaries when it also needs artifact scores, alert identities, artifact attribution, or detail links. The fixtures use fictional package names and placeholder facts. They show response structure, not real package verdicts.

Do not build a duplicate HTTP client in a Vowen template. When the API is released, use the shared Vowen client or SDK. Until release and deployment, keep existing consumers on their current interfaces.
