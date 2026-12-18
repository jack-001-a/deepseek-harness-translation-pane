# DeepSeek Harness runtime compatibility

This repository deliberately targets the current DeepSeek Harness 0.3 line.
The minimum accepted DSH version is `0.3.0-rc.4`; older 0.2.x releases and
`0.3.0-rc.3` are outside the support contract and are not tested.

The regular CI matrix checks the supported Node.js 24.22.3 and 26.13.1 lines
on Linux, macOS and Windows. A separate integration job mounts the production
plugin into one real, immutable Harness revision with the production Cordis,
AgentLoop prerequisites and Tool registry.

## Pinned Harness baseline

| Harness release | Immutable commit | Coverage |
|---|---|---|
| `dsh-v0.3.0-rc.4` | `22a53e17f6b4c38096bfa655da76c46f2f9887b3` | Cordis composition, AgentLoop, Remote descriptor, Tool registry schema and execution |

The baseline is the latest upstream release published on 2026-12-17. The
workflow checks out the exact commit above, installs its workspace
dependencies, builds its native system addon and Host libraries, and runs
`scripts/run-harness-compatibility.mjs` with Node.js 24.22.3.

The smoke-test script also hard-codes the expected version and commit. A
misconfigured workflow cannot silently produce a passing artifact for a
different or moving branch.

## Runtime contract exercised

The smoke test verifies:

1. The pinned root package version matches the declared DSH version.
2. The actual Cordis context mounts the AgentLoop test dependencies and
   AgentLoop without relying on the unit-test fake.
3. The plugin registers its `translationPane` service and `translate_text`
   tool in the real Tool registry.
4. The Typert Remote descriptor remains version 1 and exposes only
   `describe` and `translate`.
5. The registered tool exposes the expected parameter and output schemas,
   including the closed object contract and required fields.
6. Tool execution reaches the production service path and returns a
   translation from the mocked provider.
7. JSON mode sends only decoded string values to the mocked provider while
   preserving keys, scalar values and document layout.
8. Invalid JSON is rejected before any provider request is made.

The provider is mocked deliberately. These are runtime/API compatibility
tests, not external-service availability or translation-quality tests. A
passing result applies only to the exact pinned revision and exercised
contract; it does not establish compatibility with every future Harness
release or a full desktop/web application boot. The job emits a
machine-readable `harness-compatibility.json` artifact.
