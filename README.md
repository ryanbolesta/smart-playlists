# Smart Playlists

A Spotify-first web app for a small set of managed music playlists that stay useful without requiring people to learn a rule builder.

The current presets are:

- **Recently Liked** — songs liked in the last 30 days, kept in the order you found them.
- **Lost & Found** — older favorites, resurfaced using listening history and a diversity-aware ranking.

The interface and playlist concepts are intended to stay provider-neutral. Spotify is the first integration; the sync engine currently uses Spotify-specific saved-track and listening-history data.

An on-demand natural-language catalog playlist builder is available at `/builder` and above the presets on the connected dashboard. Describe a playlist, review and edit its rules, then explicitly create a private Spotify playlist. These playlists are created once, independently of the automatically synchronized presets.

## Current status

The private preview is live at [smart-playlists.ryanbolesta.chatgpt.site](https://smart-playlists.ryanbolesta.chatgpt.site). It currently includes:

- the interactive dashboard and first-connection preset selection flow;
- server-side Spotify OAuth with profile display;
- Recently Liked and Lost & Found playlist creation and synchronization;
- encrypted Spotify token storage and managed-playlist metadata in Cloudflare D1; and
- hourly background synchronization with transient-failure suppression and persistent-failure alerts.

## Run locally

### Prerequisites

- Node.js **22.13.0 or newer** (`node -v`)
- npm

### Start the app

```bash
cd /Users/ryanbolesta/Documents/Codex/2026-10-06/i-x20/smart-playlists
npm run install:ci
npm run dev
```

Then open [http://localhost:5173](http://localhost:5173).

To try the discovery builder directly, open [http://localhost:5173/builder](http://localhost:5173/builder). Sign in if prompted, describe a playlist, then edit the generated rules and click **Create playlist in Spotify**. Local creation requires Spotify credentials and an encryption key, plus a Spotify connection in the local database; the hosted connection is not copied locally. Refreshing or leaving the page discards the draft. After an uncertain creation error, check Spotify before starting again.

Build the production Worker with:

```bash
npm run build
```

### Test the catalog builder offline

With Node.js 22.13.0 or newer, run:

```bash
npm test
```

The tests use Node's built-in test runner and TypeScript stripping. They run locally without API credentials or network access. Interpreter tests exercise the real OpenAI SDK using mocked HTTP responses; they do not evaluate the accuracy of a live model.

## Catalog builder rule contract

The first version supports artist names, genre names, inclusive release-year ranges (including single years and decades), and a track limit of 1–100. The interpreter is instructed to supply a default of 30 tracks when the user does not specify a limit. Multiple artists or genres mean **any** of the values in that list; different filter categories combine with **and**. At least one artist, genre, or year range is required.

`lib/playlist-rules.ts` defines the shared Zod schemas and inferred TypeScript types. Unknown fields are rejected, and validation checks that the start year does not exceed the end year. Creation must use `playlistRuleSchema` to validate the confirmed rules again, even if the model's original draft was valid.

Interpretation has three outcomes: `ready` with a rule draft, `needs_clarification` with a question, or `unsupported` with a reason. Only `ready` can carry rules. `playlistInterpretationOutputSchema` describes the model-facing JSON shape without transformations; `playlistInterpretationSchema` additionally normalizes whitespace and checks business rules. Neither schema can determine whether a draft faithfully reflects the user's request; the live evaluation cases check that separately.

Exact play counts, lifetime “never listened” conditions, mood/similarity, audio-feature filters, and automatic synchronization are outside this version. They must be surfaced as unsupported criteria or clarification requests, without silently dropping the user's conditions.

`evals/playlist-requests.mjs` contains 13 synthetic natural-language cases and semantic expectations. The scorer compares rule fields, outcomes, and unsupported-criterion codes, ignoring playlist titles, explanation wording, and artist/genre list order. Cases include ambiguous descriptions, unsupported criteria, and attempts to override the interpreter's instructions. Offline tests also cover malformed model responses, refusals, incomplete generation, network failures, and sanitized API errors.

### Catalog creation

The review form offers **Liked Songs only**, **New songs only**, and **A mix of both**. New means not in Liked Songs, not never heard. The interpreter can infer `liked`, `new`, or `mixed` from the description, defaults to `mixed`, and the user can change it before creation. The old `catalog` value remains accepted for drafts already open during deployment.

The server reads all saved-track pages before applying these modes. It fails without creating a playlist if the library cannot be read completely within its 45-second deadline or 50,000-track bound. Membership compares Spotify track URIs, including relinked identities; separate editions can still be different tracks. For liked artist/year filters it filters saved tracks directly. For genre filters it intersects bounded Spotify genre-search results with the library, so it may miss saved tracks outside that search window. New results exclude saved identities before applying the limit. Mixed targets half liked (rounded up) and half new, then fills remaining slots from either pool. Library contents never enter an OpenAI request. Existing `user-library-read` permission is required; no new scope is introduced.

`POST /api/playlist-builder/create` requires sign-in, a same-origin request, a connected Spotify account with `playlist-modify-private`, and a valid rule object. It retrieves that user's encrypted token server-side and refreshes it when needed. It never calls OpenAI, queries listening history, or registers a preset sync job.

`lib/catalog-playlist.ts` compiles field-filter queries, scans pages of ten tracks round-robin across artist/genre combinations, validates artist names and album release years, removes duplicate track URIs and unavailable/local tracks, and stops at the requested limit or 50 search calls. Search also has a 30-second deadline checked before each request (a running request may take another 15 seconds). This is a bounded selection in Spotify search order, not an exhaustive or randomized catalog sample. Genre classification comes from Spotify search; reissues can have a newer album release year. Filter names containing quotes, backslashes, colons, or control characters are rejected instead of being interpreted as query syntax.

After finding at least one track, the server creates one private playlist and adds up to 100 tracks in one request. No empty playlist is intentionally created. Writes are never automatically retried. An uncertain write blocks another submission in the current component and reports an existing playlist link when known. There is no durable idempotency ledger yet: refreshing or submitting from another tab can create another playlist. Check Spotify after an uncertain result before trying again.

### OpenAI configuration and live evaluation

Configure `OPENAI_API_KEY` through the OpenAI Developers API-key setup workflow. Keep the key server-side in Sites runtime secrets; for local development it may be provided in your command environment or ignored `.env.local` file. Never use a `NEXT_PUBLIC_` variable for this key, commit it, or put it in the browser. `.env.example` contains names only.

`OPENAI_MODEL` is optional and defaults to `gpt-6-luna`. An override must support the Responses API with strict Structured Outputs. The interpreter uses the official `openai` SDK, a 20-second request timeout, a 2,048-output-token budget, and no automatic retries. It sends only the supplied user description, fixed interpretation instructions, and the rule schema. Response storage is disabled with `store: false`, and the app does not log raw prompts/provider responses. The interpreter has no Spotify or database access.

To evaluate the configured model, run:

```bash
npm run eval:playlists
```

This explicitly makes OpenAI API requests for the synthetic cases; normal API billing applies. It does not contact Spotify or use personal music data. It reads `.env.local` when present and exits with a failure status if any case fails. It stops early on missing/invalid credentials, API limits, or exhausted quota. In the December 2, 2026 check, all 13 cases passed with `gpt-6-luna`: 12 in the initial run, with the final case passing on a targeted retry after an API limit. This is a small regression suite, not a guarantee of model correctness or prompt-injection resistance.

### Interpretation endpoint

`POST /api/playlist-builder/interpret` uses the app's existing sign-in identity and accepts only:

```json
{ "prompt": "Give me 30 country songs from the 90s." }
```

It returns an object with a `result` containing one of the three interpretation outcomes. Invalid input returns 400; missing sign-in returns 401. Configuration, refusal, timeout, capacity, exhausted quota, and malformed-response errors have sanitized messages and machine-readable codes. Exhausted quota is distinguished from temporary rate limiting so clients do not encourage futile retries. Responses are marked `Cache-Control: no-store`. The endpoint produces rule drafts only; it does not create playlists or alter preset synchronization.

## Spotify configuration

Create a Spotify Developer app and register this exact redirect URI:

```text
https://smart-playlists.ryanbolesta.chatgpt.site/api/spotify/callback
```

Set the following values as hosted runtime variables, not in the repository:

```text
SPOTIFY_CLIENT_ID=
SPOTIFY_CLIENT_SECRET=
TOKEN_ENCRYPTION_KEY=
SPOTIFY_REDIRECT_URI=
```

`TOKEN_ENCRYPTION_KEY` must be a base64-encoded 32-byte key. It encrypts Spotify access and refresh tokens before they are stored in D1. `.env.example` documents the keys, while `.env*` files remain ignored.

The OAuth flow requests only the permissions required for this first release: read saved tracks, recent plays, and top tracks; read private playlists; and manage private playlists. It does not request playback control or permission to modify Liked Songs.

## Project map

```text
app/page.tsx                 Dashboard UI
app/api/spotify/             OAuth start and callback endpoints
lib/spotify.ts               OAuth configuration and token encryption
lib/playlist-rules.ts        Catalog rule types and runtime validation
lib/playlist-interpreter.ts  OpenAI interpretation and safe error handling
lib/playlist-rule-editor.ts  Draft-to-form conversion and edit validation
components/playlist-builder.tsx Description, clarification, and editable rule review
app/builder/page.tsx         Standalone discovery builder
app/api/playlist-builder/    Authenticated rule interpretation endpoint
tests/                      Offline validation, interpreter, and scorer tests
evals/playlist-requests.mjs   Natural-language interpreter evaluation cases
evals/run-playlist-evals.mjs  Opt-in live model evaluation runner
db/schema.ts                 D1 table definitions
drizzle/                     Generated SQLite migrations
.openai/hosting.json         Site identity and D1 binding
```

Most files under `components/ui/`, `build/`, and `scripts/` are framework or hosting-starter support files. They are not core Smart Playlists product logic.

## Migration history

Keep the existing applied migration filenames unchanged. The hosted D1 deployment runner treats those filenames as part of migration history.

When this project intentionally resets its D1 database, replace the old migration history with a single descriptive baseline migration (for example, `0000_initial_schema.sql`) that represents the then-current schema.

## Next milestones

1. Configure Spotify runtime credentials and complete one account connection.
2. Add provider-neutral connection and playlist models.
3. Add the next managed preset after its algorithm and Spotify data requirements are defined.
4. Introduce a provider adapter boundary before adding Apple Music.
5. Improve sync observability and user-facing recovery states.
## MCP plugin

Smart Playlists exposes its tools through a private, Sites-managed plugin. The
repository contains the server implementation; Sites manages plugin registration,
hosting, connection authentication, installation, and access permissions. There
is no separate plugin package to install from this repository.

| Repository file | Responsibility |
| --- | --- |
| `app/mcp/route.ts` | MCP discovery, tool listing, and call routing |
| `lib/playlist-capabilities.ts` | Read-only tool definition and capabilities response |
| `lib/playlist-rules.ts` | Shared executable rules and limits |
| `tests/mcp-capabilities.test.mjs` | Discovery, execution, and invalid-input tests |
| `.openai/hosting.json` | Site identity and the `mcp` capability declaration |

### Available tools

The existing `POST /mcp` endpoint exposes `get_playlist_capabilities` alongside
the scheduled sync tool. Clients discover it with `tools/list` and call it with
`tools/call`, using `{ "name": "get_playlist_capabilities", "arguments": {} }`.
The result includes structured capabilities and an equivalent JSON text block.

This read-only tool describes artist, genre, release-year, source, and size rules
using shared rule limits. It does not access Spotify, call OpenAI, save drafts,
or create playlists. Sites authenticates hosted MCP requests before forwarding
them.

`prepare_playlist_draft` accepts `{ "rule": { ... } }`, using the existing rule
fields (`version`, `name`, `source`, `artists`, `genres`, `releaseYears`, `limit`).
New drafts require `liked`, `new`, or `mixed`; the legacy `catalog` value is not
accepted. The tool validates rules and reads the owner from the authenticated
Sites request, never from arguments. It saves a versioned record in D1's
`playlist_drafts` table and returns `draftId`, validated `rule`, `revision` (initially 1), `reviewUrl`, and
`requiresConfirmation: true`. No Spotify or OpenAI call occurs.

Open the returned `/builder?draft=<id>` link while signed into the same account.
The server checks both draft ID and owner, revalidates stored rules, and fills
the existing editor. Missing and unowned drafts use the same unavailable message.
Anonymous visitors sign in before loading a draft, preserving the review link.
Only the existing **Create playlist in Spotify** action creates a playlist.

Each `prepare_playlist_draft` call creates a new draft; retries may create extra drafts. Drafts have
no expiry or cleanup workflow yet. Edits in the website are not persisted back
to the saved draft. Reopening loads the latest assistant-saved rules, but does not track a previous creation or
prevent another playlist being created after confirmation. Drafts never join
the preset sync schedule. Migration `0006_add_playlist_drafts.sql` adds the table
without changing existing data or migration history.

`tests/playlist-drafts.test.mjs` covers authenticated saving, invalid and hostile
inputs, ownership isolation, stored-rule validation, sanitized failures, and the
handoff into the editable form. To verify live drafting, ask the assistant to
prepare a 30-song mixed-source 1990–1999 country draft, open its review link,
and check the fields. Stop before confirming unless you want a Spotify playlist.

`tests/mcp-capabilities.test.mjs` exercises discovery and calls through the route,
including invalid arguments and consistency with the existing rule validator.

The other advertised tool, `sync_recently_liked_playlists`, updates both managed
presets. Despite its historical name, it is a mutating scheduled operation, not
a read-only connectivity check. Do not call it just to verify the plugin.

### Refine a draft through conversation

- `get_playlist_draft`: accepts `{ "draftId": "<UUID>" }` and returns the owner's
  validated rules, current revision, and the existing review URL. Only saved
  draft data is returned, never Spotify content or credentials.
- `update_playlist_draft`: accepts `{ "draftId": "<UUID>", "expectedRevision": 1,
  "rule": { ... } }`. Send the complete replacement rule, preserving fields the
  user did not ask to change. The same review link is retained.

First read the draft, then submit an update using the revision that was read.
The database update matches ID, owner, and revision in one SQL statement and
increments the revision atomically. A stale or competing update returns
`revision_conflict` without overwriting the winner. Read again and reconcile the
latest rules; do not simply swap in a newer revision and resend stale rules.
Missing and other-owner drafts return the same `draft_unavailable` error.
On `draft_update_failed`, read the draft before retrying because the write may
have completed even if its response was lost.

Migration `0007_add_playlist_draft_revision.sql` initializes existing drafts to
revision 1 without changing their rules. A new draft also starts at revision 1.
Website edits remain local to the form: refresh an already-open review page to
see an assistant update, discarding any unsaved form edits. Creation uses the
rules currently shown and confirmed, not a silent reload of the saved draft.
Updating a draft never modifies a previously created Spotify playlist.

To verify: prepare a draft, then ask "Make that 50 songs and new discoveries
only." Confirm the assistant reads and updates the same draft, receives the
next revision, and returns the same link. Reload that link and check the changed
fields. Do not click Create unless you want a Spotify playlist.

### Publish and connect

1. Run `npm test`, `npx tsc --noEmit --incremental false`, and the production build
   with the supported Node version. Commit the source changes.
2. Use the Sites publishing workflow for this existing Site. Preserve its
   `project_id`, access policy, and `"capabilities": ["mcp"]` declaration.
   Publishing includes synchronizing source, packaging the matching build, and
   deploying it; a push to GitHub alone does not deploy or refresh the plugin.
3. Confirm that the deployment succeeded. When an MCP-enabled Site is published,
   Sites provisions its private plugin or refreshes the existing plugin's tools
   by fetching the endpoint's tool list.
4. In ChatGPT or Codex, open **Plugins → Personal → Created by you → Smart
   Playlists** and install or connect it if needed. Reuse the Sites-provisioned
   plugin rather than creating a duplicate integration or local MCP configuration.

The checked-in Site ID belongs to this deployment. Cloning the repository does
not grant access to that Site, its credentials, or its plugin. An independent
deployment needs its own registered Site identity, runtime configuration, and
publication through Sites.

### Verify an actual assistant call

With the plugin enabled, ask:

> Call Smart Playlists' `get_playlist_capabilities` tool and explain what playlist
> rules it supports. Do not run any sync tools.

Confirm an actual tool-call activity appears, not just a prose answer. The tool
should receive `{}` and return supported filters, `liked`/`new`/`mixed` sources,
a maximum of 100 songs, and limitations such as no exact play counts. Its response
includes `structuredContent` and an equivalent JSON text content block. It must
not create a playlist, save a draft, or access Spotify.

This checks the complete assistant-to-hosted-server path. The local endpoint
tests verify protocol behavior but do not establish that the installed plugin
has refreshed or that hosted authentication works.

If only the old sync tool appears, try a new chat with the plugin enabled. If the
capabilities tool is still missing, confirm the correct Site's deployment succeeded
and the plugin is connected. The Sites `get_site` operation with
`include_mcp_connection: true` can report the provisioned plugin ID and connection
details; use those returned values rather than guessing an MCP URL. For a failed
call, record the tool name and sanitized error to distinguish a connection failure
from an application error. Never substitute the sync tool as a smoke test.

### Authentication and secrets

Sites authenticates hosted MCP requests and checks Site access before forwarding
them. The capabilities tool returns only application definitions and needs no
Spotify credentials. The drafting tool and review page enforce draft ownership
using the trusted caller identity supplied by Sites.

Keep Spotify credentials, OpenAI keys, repository access tokens, and connection
tokens out of Git, documentation, and tool responses. Configure runtime secrets
through the supported secret-management workflow. Do not return Spotify track
metadata, liked-song lists, or listening history to an AI client.
