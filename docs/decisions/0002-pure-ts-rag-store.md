# ADR 0002 — Pure-TypeScript RAG store first, SQLite/LanceDB behind an adapter seam

- Status: accepted
- Date: 2026-12-07

## Context

The architecture calls for SQLite + FTS5 and LanceDB embedded vectors. Both add native binaries.
The hard constraint is that the app must be fully developable and testable without a GPU and
without fragile native builds. Electron's bundled Node may not expose experimental `node:sqlite`
consistently across platforms.

## Decision

For v0.1 ship a dependency-free hybrid store:

- persistent JSON documents + per-project index under `.locacode/context/index.json`;
- BM25 keyword scoring implemented in TypeScript;
- cosine similarity over a deterministic local hash embedder for the mock/no-model path;
- optional embeddings through the CPU embedder when a real engine is loaded;
- a `RetrievalStore` interface so a SQLite FTS5 + LanceDB adapter can be added without touching
  the Context Pack assembler or tools.

## Consequences

- Zero native build requirements; tests and `--mock` work everywhere.
- Retrieval quality is below LanceDB on very large repos; mitigated by path/symbol boosts,
  incremental fingerprints, and chunk caps. This limitation is documented in the UI/docs.
- The seam keeps the production upgrade path open.
