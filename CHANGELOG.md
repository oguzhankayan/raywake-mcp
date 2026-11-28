# Changelog

## 1.0.0

First stable release. The server now speaks the full MCP protocol revision 2026-07-28 alongside every legacy revision (2025-03-26, 2025-06-18, 2025-11-25) on the same stdio connection, and adopts the SDK v2 (`@modelcontextprotocol/server` 2.x). Nothing about the money path changed: a paid generation still only ever starts from `generate` with a `quote_id`, exactly once per idempotency key.

- **Tasks** (2026-07-28 connections that declare the `io.modelcontextprotocol/tasks` extension): `generate` creates the job exactly as before — same quote, same single paid call — and answers with a task whose id is the job_id. Poll it with `tasks/get`; terminal states carry the same result `get_job` returns. `tasks/cancel` is a cooperative acknowledgement: the job keeps running on Raywake and the status message says so honestly, because it may still finish and be billed as quoted. Clients without the extension keep the 45-second blocking behaviour, byte-identical.
- **Skills** (`io.modelcontextprotocol/skills`): three embedded skills — `raywake-create` (the end-to-end workflow), `raywake-model-picker` (choosing a model by job) and `raywake-inputs` (uploading and reusing files) — served from the package for hosts that support them.
- **Elicitation for missing inputs**: when a client declares form elicitation and `quote` fails because a required input is missing or an enum value is invalid, the server asks for just those fields — a form built from the model's own schema, with enums and defaults — and re-quotes with the merged input. Never secrets, never payment data, never the price approval itself. Without the capability the error is exactly what it was.
- **Icons, output schemas, resource links, progress**: server and tools carry the Raywake icons by URL; every tool declares an output schema; job outputs and uploaded files surface as resource_link blocks; `generate`/`get_job` send monotonic progress notifications while waiting when the request carries a progress token.
- **Server instructions rewritten**: dense and search-friendly; what Raywake is, the quote-then-approval workflow and generate being the only paid tool now lead the first 512 characters.

## 0.2.0


- New `upload_file` tool: pass the path of a local image, video or audio file. It checks the file, uploads the unchanged bytes to your private Raywake files in one call and returns the `url` to put into a model's media input. Large files are streamed, never loaded into memory.
- New `list_media` tool: your uploaded files, newest first, with fresh links (needs `jobs:read`).
- Accepted files: JPEG/PNG/WebP up to 25 MB, MP4/MOV up to 200 MB, WebM up to 100 MB, MP3/WAV up to 50 MB, detected from the file's bytes. Per account: at most 3 unfinished uploads and 250 MB stored; files are kept 30 days.
- Path safety: by default only files in the home folder and the working folder are read, symlinks are resolved first, and hidden folders such as `~/.ssh`, `~/.aws` and `~/.config` are refused. New optional `RAYWAKE_UPLOAD_ROOTS` replaces the allowed folders.
- Tool descriptions and server instructions: upload local files with `upload_file` instead of third-party hosting, shrinking, re-encoding or base64; after an expired quote, quote the same input again and show the new USD price before generating.

## 0.1.0

- First release: nine tools for search, schemas, USD quotes, approved generation, jobs and wallet over stdio.
