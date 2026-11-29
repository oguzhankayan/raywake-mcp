# Raywake for Claude

Create images, video, audio, music and 3D with more than 500 AI models from inside Claude. Claude searches the live Raywake catalog, reads a model's inputs, gets an exact price in US dollars and generates only after you approve that price. Results are paid from your Raywake balance; the plugin itself is free.

## What's inside

- **Raywake connector**: the hosted MCP server at `https://mcp.raywake.com/v1`. You sign in with your Raywake account (OAuth) the first time a tool is used; no API key is stored in the plugin.
- **Skills**:
  - `raywake-create`: the end-to-end workflow, from choosing a model to following the job.
  - `raywake-model-picker`: choosing a model for product shots, ads and social video, voice-over, music, 3D and edits.
  - `raywake-inputs`: turning your files, links and earlier results into model inputs safely.

## What it sends and what costs money

The plugin talks only to Raywake (`mcp.raywake.com`, and `raywake.si` for uploads). Your prompts and files go to Raywake to run the models you choose. Search, model details, quotes, uploads and job checks are free. Only `generate` spends your balance, and only for a quote you approved. The plugin cannot buy credits or open payment pages.

## Links

- Docs: https://raywake.si/docs/mcp
- Privacy: https://raywake.si/privacy
- Terms: https://raywake.si/terms
- Support: hello@raywake.com

## License

MIT
