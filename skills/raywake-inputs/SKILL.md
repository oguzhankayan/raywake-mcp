---
name: raywake-inputs
description: Prepare user-owned local media as Raywake model inputs safely with upload_file and list_media, respecting allowed folders, file limits, and URL-only model inputs.
---

# Prepare media inputs

For a file on the user's computer, call `upload_file` with its path. Put the returned `url` unchanged into the model input field that `get_model` defines for image, video, or audio input. Then quote.

`upload_file` reads only files in the user's home folder or working folder, or folders explicitly configured with `RAYWAKE_UPLOAD_ROOTS`. Hidden and settings folders are never read. Accepted files are JPEG/PNG/WebP up to 25 MB, MP4/MOV up to 200 MB, WebM up to 100 MB, and MP3/WAV up to 50 MB.

Never upload customer files to third-party hosts. Never shrink, trim, convert, re-encode, or embed a file as base64 or a data URI to avoid uploading. Never pass a local path, data URI, or base64 content as a model input.

Use `list_media` to reuse an earlier upload or a file the user added on the Raywake website, and to get a fresh link when an older link expired. A public HTTPS link supplied by the user can be used directly when the model schema asks for a URL.

If `upload_file` refuses a file, tell the user the exact reason and ask for an allowed copy or location. Do not work around the refusal.
