# Hardware

LocaCode adapts to the machine it runs on. Scanning is local; nothing is uploaded.

## Reference machine

The target reference build is an **RTX 4060 Ti 8 GB + 32 GB DDR5 + i5-14400F on Windows 11**. That
is the configuration the offload profiles and fit checks are tuned against.

## Tiers

| Tier | Meaning | Typical resident model |
| --- | --- | --- |
| `big` | Planning, coding and review. One at a time. | A larger MoE or dense coder model, quantized to fit VRAM + RAM |
| `small` | Research, summarization, compaction drafts, routing. CPU-only by default. | A ~4B instruct model at Q4 |
| `nano` | Tiny helper / fallback. | Sub-2B model |
| `embedder` | Embeddings for retrieval. CPU. | Small embedding GGUF |
| `custom` | Whatever your OpenAI-compatible endpoint serves. | User-defined |

## Rules the app enforces

- **One BIG model resident.** Loading a second BIG model requires unloading the first.
- **SMALL stays CPU-only by default.** That keeps VRAM for the BIG model and makes the dev-without-GPU
  path real.
- **Embeddings run on CPU.**
- **Native modules are loaded lazily**, so a machine without a GPU can still start the app.
- **Fit checks before download.** VRAM, RAM, disk and context are estimated before a model is
  fetched; the console suggests a smaller quantization or requires `--force`.

## Simulators

The Hardware panel can simulate profiles so the UI and recommendations can be exercised on any
machine:

- Reference: RTX 4060 Ti 8 GB / 32 GB / i5-14400F
- CPU only / 16 GB RAM
- RTX 4090 24 GB / 64 GB RAM
- Weak laptop / 8 GB RAM / no GPU
- Apple Silicon / 16 GB unified memory

Simulations change only the recommendation; they never pretend a model is installed.

## Degrading honestly

If the hardware cannot run a BIG model, LocaCode says so and offers two real options: stay on the
SMALL CPU path, or configure a remote OpenAI-compatible provider. It never silently pretends a model
is loaded. `--mock` always works, regardless of hardware.
