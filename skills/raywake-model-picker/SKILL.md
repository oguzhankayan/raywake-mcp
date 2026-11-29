---
name: raywake-model-picker
description: Choose the right Raywake model for product shots, ads and social video, voice-over or music, 3D assets, and editing existing images or videos without inventing models or prices.
---

# Pick a Raywake model

Never invent models, capabilities, input fields, or prices. Use `search_models` filters and featured or highly relevant catalog results, then verify the exact candidate with `get_model`. Prices come only from `quote` for the exact input; catalog starting prices are indicative.

## Match the job

- Product shots: search image models for product photography, studio, lifestyle, background, or catalog language. If the user has a product photo, prefer an image-editing or image-reference model whose schema accepts an image URL.
- Ads and social video: search video models for text-to-video, image-to-video, vertical or horizontal aspect, duration, motion, camera, product, or UGC-style language. Check duration and aspect-ratio fields before quoting.
- Voice-over or music: search audio or speech models. Match language, voice, duration, lyrics, instrumental/vocal, and output-format fields in `get_model`.
- 3D: search 3D, mesh, object, or model-generation terms. Check whether input is text, one image, or multiple views.
- Editing an existing image or video: first prepare the source with `upload_file` or reuse one from `list_media`, then choose an edit, restyle, inpaint, upscale, extend, reframe, or video-edit model whose schema accepts that media URL.

When several models fit, compare only facts returned by the catalog and schemas: modality, inputs, limits, duration, resolution, output count, and starting price. Present a short recommendation and ask which tradeoff the user prefers if the choice is material.

Do not name infrastructure or upstream model providers. Do not write fixed prices into the conversation as if they were final: the exact payable amount is the approved quote.
