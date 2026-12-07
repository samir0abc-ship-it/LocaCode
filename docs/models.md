# Models

LocaCode never bundles weights. You choose what to download, and it tells you the truth about the
hardware before it fetches anything.

## Model Command Console

Type these in Chat. Every `/model` command is handled deterministically; a network command and a
download both require approval.

```
/model recommend                     Show models that fit this machine
/model search <query>                Search Hugging Face (network approval)
/model pull <repo|url> [flags]       Download a GGUF (approval + fit check)
/model import <path> [flags]         Register a GGUF you already have
/model list                          List catalog entries and install state
/model info <id>                     Details, offload profile, fit verdict
/model assign <id> [--tier --roles]  Assign a tier / role
/model verify <id>                   Re-check size, checksum and metadata
/model doctor [id]                   Diagnose an installed model
/model remove <id>                   Delete the local file (destructive approval)
```

Flags: `--quant`, `--tier`, `--roles`, `--context`, `--engine`, `--mirror`, `--force`.

## Why sizes are resolved at pull time

The curated catalog stores identifiers and metadata verified against the Hugging Face API, not a
constructed URL. When you pull, the resolver re-queries the registry, verifies the file name, size,
license and any published checksum, then records what it actually got. A guessed URL or a guessed
size is never written into the catalog.

## Fit checks

Before a download starts, LocaCode estimates:

- disk space for the file,
- RAM needed when offloaded,
- VRAM needed at the chosen context and quantization,
- whether the context window you asked for fits.

Failures come with a suggestion (usually "use a smaller quantization"). `--force` overrides, and the
result is recorded as a warning rather than hidden.

## Engines

- **llama-server** (recommended for real work): a local OpenAI-compatible server the app supervises.
- **embedded**: reserved; reports honestly when unavailable rather than faking a load.
- **remote**: any OpenAI-compatible endpoint you configure in Settings.
- **mock**: deterministic, offline, always available. Used by `--mock`, tests and CI.

## Update the catalog

```bash
npm run catalog:build
```

This queries real upstream metadata and writes the cached catalog. Do not hand-edit sizes or
checksums; if the metadata changes, regenerate.

## Licenses

Each entry records its license. You are responsible for complying with it. LocaCode does not
redistribute model files.
