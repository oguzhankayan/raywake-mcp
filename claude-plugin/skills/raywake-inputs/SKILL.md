---
name: raywake-inputs
description: Turn the user's files, links and earlier Raywake results into model inputs safely - chat attachments, local files, public links, the in-chat upload panel and reused outputs.
---

# Prepare media inputs

Model inputs take URLs that Raywake owns or a public HTTPS link. Pick the first path that applies:

1. A file attached to the chat that the app can hand over: `import_chat_file`.
2. A file you can read in a code environment: follow the server's upload steps (`upload_media`, run the returned command, then `confirm_media`) and use the returned `url`.
3. No code environment, or the upload check fails: call `upload_media_widget` alone in that turn; the user adds files in a Raywake panel and their URLs arrive in your context.
4. A public HTTPS link from the user: `import_media`.
5. An earlier Raywake result to edit or animate: `reuse_output`.
6. A file the user added on the Raywake website: `list_media`.

Put the returned `url` unchanged into the field `get_model` defines, then quote.

Never put customer files on third-party hosts. Never shrink, re-encode or embed a file as base64 or a data URI to avoid uploading. If an upload is refused, tell the user the reason and ask for an allowed file; do not work around it. If an upload command fails, `cancel_media` that asset and use the upload panel.
