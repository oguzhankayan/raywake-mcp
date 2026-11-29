---
name: raywake-create
description: End-to-end Raywake generation workflow for images, video, audio, music and 3D - choose a real model, read its schema, quote the exact input, get the user's approval, generate once and follow the job.
---

# Create with Raywake

Use this workflow for any image, video, audio, music, voice-over or 3D generation request.

1. Search with `search_models`; never invent a model ID. For an open-ended request, offer the models it marks featured.
2. Call `get_model` for the exact candidate and keep its input schema exactly: required fields, names, types, enums, defaults and media URL fields.
3. Prepare media inputs with the raywake-inputs skill.
4. Call `quote` with the complete input. A quote is free and expires.
5. Show the user the exact USD price, expiry, model and the important inputs. The user approves that quote in the chat before anything is generated.
6. Only after approval, call `generate` once with the same model, the same input and the `quote_id`.
7. Follow the job with `get_job`. Never start a replacement paid generation because a response was lost; retry `generate` only with the same quote and idempotency key.

If a quote expires, quote the same model and input again, show the new price and ask again. If the balance is too low, say so plainly: the user adds balance at raywake.si themselves. Do not open, link or offer a payment page.

`needs_review`, `submission_unknown` and `needs_reconciliation` are final states; do not resubmit them as new paid work.
