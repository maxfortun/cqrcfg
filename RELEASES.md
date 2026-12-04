# Releases

## v1.0.0-build.45 — 2026-12-04

- CORS support for the API via `@fastify/cors`, controlled by the new `CORS_ORIGINS` (comma-separated allowlist or `*`, default `*`) and `CORS_METHODS` (default `GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS`) environment variables. Only needed when a browser calls the API directly from another origin; the UI's `/api` proxy is same-origin and unaffected

## v1.0.0-build.44 — 2026-11-30

- Bulk update API: `POST /config/<base>/___bulk-update` updates properties across many configs in one request (max 100 paths). Each config is re-checked against the filters under the storage lock, value types are kept, and write permission is required on every path. The git backend makes one commit and push per request, with a message listing every file changed; other backends update one config at a time. Documented in `API_USAGE.md`
- Property search can update values (Web UI): an "update to" field on each property=value row turns the button into Update, with a confirmation dialog showing the number of entries and the new value, updates sent in batches of 50, and a progress bar
- Property search highlights matched fields in the editor and scrolls to the first match
- Sidebar divider is now draggable (width is remembered, double-click resets, arrow keys resize)

## v1.0.0-build.43 — 2026-11-24

- Faster config finding (Web UI): live, case-insensitive filter over the current list with match highlighting and counts (`/` focuses it, arrow keys and Enter navigate), natural sort order, compact rows with truncated names, and the server-side key/JSONPath/property filters collapsed under "Advanced search"
- Safer editing (Web UI): form fields keep their type (typing `123` into a string field no longer saves a number), number and JSON fields validate inline and block Save, unsaved changes are guarded when switching, creating or closing (plus a reload warning, an unsaved marker and Ctrl/Cmd+S), and browser dialogs are replaced by modals and toasts
- Visual polish (Web UI): environment badge beside the title, readable Connected status, header wraps on narrow screens, Promote is distinct from Delete, error and conflict banners now follow the light/dark theme, wider editor, and Preview is now a tab with Copy and Refresh
- Add `--primary` and `--danger-*` theme variables (existing custom themes keep working through fallbacks)
- Split the UI stylesheet into per-component files

## v1.0.0-build.42 — 2026-11-19

- Add config imports: `___import` tags (`source`, `priority`, `filter`) are resolved when a config is read via the API, with nested imports, circular import detection, per-source permission checks and importer change notifications
- Add `?raw=true` read option to return the stored config with `___import` tags unresolved
- Add `IMPORT_MAX_DEPTH` setting
- UI now loads configs with `?raw=true` (editor, JSONPath and key/value filters) so `___import` tags are shown and saved as stored rather than as resolved content
- Add config templates (Web UI): a new config is pre-filled from the nearest `___template` at its path or any ancestor, editable before saving
- Add a Preview button to the config editor showing the saved config with all imports resolved (read-only), with clear messages for circular import, missing source and no-access errors
- Add `IMPORT_EXAMPLES.md` with import usage examples

## v1.0.0-build.41 — 2026-08-05

- Add configurable nav bar colors via `UI_NAV_BG_COLOR` and `UI_NAV_TEXT_COLOR` environment variables (defaults: seagreen/white)
- Remove per-environment theme CSS files — environment distinction is now handled by nav bar color

## v1.0.0-build.40 — 2026-08-05

- Add ability to totally disable auth requirements

## v1.0.0-build.38 — 2026-07-14

- Add config promotion feature for copying configuration between branches/environments

## v1.0.0-build.37 — 2026-07-14

- Refactor path extraction logic in ConfigBrowser for cleaner code

## v1.0.0-build.36 — 2026-07-14

- Unify filter UI into a single section with Keys, JSONPath, and property/value filters
- All filter results now display in the same path list instead of a separate panel
- Add property/value filter UI with dynamic add/remove rows (leverages existing backend query parameter filtering)
- JSONPath and property filters are mutually exclusive — entering one disables the other
- Add JSONPath query support to the backend API (`?jsonPath=` parameter)

## v1.0.0-build.35 — 2026-07-06

- Display configured git branch in UI breadcrumb (only when GIT_BRANCH is set in .env)
- Switch git storage to the configured branch on startup if the local repo is on a different branch
- Log the active branch when git storage connects

## v1.0.0-build.34 — 2026-06-19

- Add DUMMY_VARIABLE to .env.example for testing environment loading

## v1.0.0-build.33 — 2026-06-17

- Merge external header claims with JWT payload (payload takes priority) instead of using one or the other
- Filter out any claims whose key starts with "error" (e.g. error, error_description)
- Remove debug logging from verifyToken

## v1.0.0-build.32 — 2026-06-17

- Skip claims from headers that contain an error response (e.g. invalid_token from userinfo) instead of merging them
- Remove debug console.log from claims extraction

## v1.0.0-build.31 — 2026-06-16

- Log accesstoken, idtoken, and userinfo headers (present/missing) before token verification

## v1.0.0-build.30 — 2026-06-16

- Include raw header value in claims header debug log for full visibility

## v1.0.0-build.29 — 2026-06-16

- Add debug logging throughout verifyToken and claims header extraction to trace invalid_token claims origin

## v1.0.0-build.28 — 2026-06-16

- Add token to auth debug log for easier troubleshooting of claims issues

## v1.0.0-build.27 — 2026-06-11

- Filter subtree queries to return only matching child nodes instead of checking a single exact-path node
- Update concurrency control and API response headers

## v1.0.0-build.26 — 2026-06-11

- Add `/whoami` API endpoint returning authenticated user claims
- Display username in proxy auth mode via `/whoami` instead of static "Proxy Auth" badge

## v1.0.0-build.25 — 2026-06-11

- Display username from proxy auth token instead of generic "Proxy Auth" badge

## v1.0.0-build.24 — 2026-06-11

- Add "Go to path" direct navigation in ConfigBrowser UI
- Merge upstream changes

## v1.0.0-build.23 — 2026-06-10

- Refactor logger imports and directory structure
- Add logger transports for pino integration (log4js, winston, generic transport handling)

## v1.0.0-build.22 — 2026-06-10

- Refactor ACL claim references and update documentation
- Add shutdown delay configuration
- Add health log level configuration and update endpoint

## v1.0.0-build.21 — 2026-06-09

- Enhance cache sync and remove file locking

## v1.0.0-build.20 — 2026-06-08

- Remove WebSocket-based client notifications (stream route, UI socket code, toast/warning UI)
- Add @dj-strmproc/node-libs dependency for generic log transport
- Retain server-side notification broker for cross-instance cache invalidation only

## v1.0.0-build.19 — 2026-06-08

- Add @fastify/websocket dependency and register plugin in UI server (required for WebSocket proxy to handle upgrades)

## v1.0.0-build.18 — 2026-06-08

- Fix missing leading slash in WebSocket base path URL construction

## v1.0.0-build.17 — 2026-06-08

- Route WebSocket through UI server's /ws proxy in proxy auth mode (fixes connection failures when mesh proxy doesn't support WS upgrades on API path)

## v1.0.0-build.16 — 2026-06-08

- Enable WebSocket connections in proxy auth mode (use configured auth header instead of query param)

## v1.0.0-build.15 — 2026-06-08

- Dummy Dockerfile change (test release)

## v1.0.0-build.14 — 2026-06-08

- Fix WebSocket stream auth to use shared JWKS resolution (was broken by missing config key)
- Fix Vite dev proxy for WebSocket connections (route through /ws prefix)
- Fix WebSocket subscription path double-prefixing (/config/config → /config)
- Forward cross-instance change events to local WebSocket clients for real-time sync

## v1.0.0-build.13 — 2026-06-08

- Enhance concurrency control and cache synchronization

## v1.0.0-build.12 — 2026-06-04

- Add Kafka SSL/TLS and SASL authentication support (plain, scram, oauthbearer)
- Auto-create Kafka topic on startup if it doesn't exist
- Replace KAFKA_GROUP_ID with KAFKA_GROUP_ID_PREFIX/SUFFIX for per-deployment consumer groups
- Update .gitignore to refine ignored files

## v1.0.0-build.11 — 2026-06-04

- Enhance health check endpoint with log level warning and status/storage type response

## v1.0.0-build.10 — 2026-05-28

- Add available endpoint listing to startup log output
- Remove unused files from repository

## v1.0.0-build.9 — 2026-05-27

- Clean up ACL normalization logic

## v1.0.0-build.8 — 2026-05-27

- Support ACL claims as array of JSON strings (normalize to objects)

## v1.0.0-build.7 — 2026-05-27

- Update ACL claim references to use `cqrcfg_acl`
- Update claims handling in auth middleware
- Remove local `cqrcfg` dependency from package.json

## v1.0.0-build.6 — 2026-05-23

- Include `logLevel` in startup log output for better diagnostics

## v1.0.0-build.5 — 2026-05-22

- Replace `console.*` calls with Pino structured logging throughout the codebase
- Add generic logger transport with documented logging system architecture
- Remove `@dj-strmproc/node-libs` from optionalDependencies

## v1.0.0-build.4 — 2026-05-21

- Add logging for authenticated user claims in authHook to improve JWT debugging

## v1.0.0-build.3 — 2026-05-21

- Add `RELEASES.md` changelog file
- Update create-release skill to generate changelog from git history
- Document `AUTH_TOKEN_HEADER` and `AUTH_BEARER_PREFIX` env vars in README

## v1.0.0-build.2 — 2026-05-21

- Add configurable auth token header (`AUTH_TOKEN_HEADER` env var)
- Add option to disable Bearer prefix requirement (`AUTH_BEARER_PREFIX` env var)

## v1.0.0-build.1 — 2026-05-21

- Update release process and request logging
- Initial stable build release
