---
name: raywake-create
description: End-to-end Raywake generation workflow: choose a real model, read its schema, quote the exact input, obtain user approval, generate once, and follow the job.
---

# Create with Raywake

Use this workflow for any image, video, audio, music, voice-over, or 3D generation request.

1. Choose the job type with the user, then search with `search_models`. Use `query`, `category`, `modality`, and pagination; never invent a model ID.
2. Call `get_model` for the exact candidate and preserve its input schema exactly: required fields, field names, types, enums, defaults, and media URL fields.
3. Prepare inputs. Local files must go through `upload_file`; earlier uploads or website-added files can be found with `list_media`.
4. Call `quote` with the complete exact model input. A quote is free and time-limited.
5. Show the user the exact USD price, expiry, model, important inputs, and whether the amount is a usage-based maximum reservation. The user must approve that exact quote in chat before generation.
6. Only after approval, call `generate` once with the same model, same input, and the `quote_id`. Save the returned `idempotency_key` even if the call errors.
7. Continue with `get_job` using the `job_id`. Never start a replacement paid generation because a response was lost; retry only with the same `idempotency_key` and exact request.

If a quote expires, quote the same model and input again, show the new exact USD price, and get approval again. If balance is insufficient, say so plainly; the user adds balance at raywake.si themselves. Do not open, link, or offer a payment page.

Review states are terminal. Do not resubmit `needs_review`, `submission_unknown`, or `needs_reconciliation` jobs as new paid work.
