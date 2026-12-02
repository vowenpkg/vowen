# Grafana MCP

`vowen-grafana` exposes read-only Grafana tools through the shared stdio launcher.
The server starts without credentials so clients can discover its tools.
Queries require runtime configuration.

Set these variables in the environment of the MCP client:

| Variable         | Value                                                             |
| ---------------- | ----------------------------------------------------------------- |
| `GRAFANA_URL`    | Grafana base URL, including any deployment subpath                |
| `GRAFANA_TOKEN`  | Grafana service-account token or an accepted gateway bearer token |
| `GRAFANA_ORG_ID` | Optional positive organization ID                                 |

Use a token with dashboard and datasource read permissions.
Short-lived gateway tokens must be refreshed in the server environment before reconnecting.
Keep credentials in environment variables or the OS keychain.
Do not put credentials in `.mcp.json`, generated client configuration, or `.env` files.
HTTPS is required except for loopback HTTP endpoints.
URLs cannot include credentials, query parameters, or fragments.

| Tool                     | Reads                                                   |
| ------------------------ | ------------------------------------------------------- |
| `search_dashboards`      | Dashboard titles and UIDs, with bounded pagination      |
| `get_dashboard`          | Dashboard definitions, panel expressions, and variables |
| `list_datasources`       | Datasource UIDs, names, types, and default status       |
| `query_prometheus`       | Instant PromQL results from Prometheus or Mimir         |
| `query_prometheus_range` | PromQL results across a time window                     |
| `search_traces`          | TraceQL search results from Tempo                       |
| `get_trace`              | A Tempo trace by its hexadecimal trace ID               |

Each query validates the datasource type before calling its proxy endpoint.
All requests use GET and fixed API paths.
The server does not expose arbitrary API requests or database queries.
Redirects are disabled, including redirects to login pages.
The gateway must honor `Accept-Encoding: identity`; compressed responses are rejected.
Errors include HTTP status codes without upstream response bodies or credentials.

Requests have a 20-second timeout and a 4MiB response limit.
Each tool call has a 30-second deadline, including datasource validation.
Dashboard search returns at most 100 results per page.
PromQL requests ask for at most 100 series.
Range queries permit seven days and 10,001 samples per series.
Trace searches permit 24 hours and 100 results.
Timestamps and PromQL steps use seconds.
Reduce the query window or scope when a response exceeds these limits.
