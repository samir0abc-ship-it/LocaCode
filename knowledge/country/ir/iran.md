---
country: ir
title: Iran — offline-first software constraints
last_verified: 2026-12-07
source: https://ofac.treasury.gov/sanctions-programs-and-country-information/iran-sanctions
source_2: https://www.gov.uk/government/collections/uk-sanctions-iran
---

# Iran — offline-first software constraints

Not legal advice. This file records engineering constraints only, and every claim must be
re-verified against the dated official sources above before it is used.

## Summary

Build so the product works with no mandatory cloud dependency: local models, local storage and
offline installers. Treat foreign package registries, payment APIs and hosted services as
optional and unverified until a dated source confirms availability for the specific user.

## Constraints

- Prefer offline-first architecture: bundled installers, local GGUF models, local SQLite/files.
- Do not assume npm, PyPI, Docker Hub or GitHub are reachable; support mirrors and local caches.
- Payment, banking and identity integrations are high-risk assumptions; verify per provider.
- Do not advise or implement circumvention of sanctions, export controls or local law.
- Any hosted API must be optional, with a local fallback path that is tested.
- Logs, telemetry and crash reporting stay off by default.

## Recommended approach

- Ship a full offline mode that never calls the network unless the user explicitly opts in.
- Keep model downloads manual, checksum-verified and mirror-configurable.
- Document which features degrade offline and show that state in the UI.
- Ask the user before enabling any remote provider, and store keys in the OS keychain.

## Risk

Sanctions and connectivity rules change frequently. Availability claims without a dated source are
not evidence. Legal and payment questions require qualified local counsel.
