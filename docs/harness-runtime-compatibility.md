# DeepSeek Harness runtime compatibility

The regular CI matrix checks the supported Node.js 24.22.3 and 26.13.1 lines on Linux, macOS and
Windows. A separate integration job mounts the production plugin into a real
Cordis context with the production AgentLoop prerequisites and Tool registry.

## Pinned Harness revisions

| Harness release | Immutable commit | Coverage |
|---|---|---|
| `dsh-v0.2.2-rc.4` | `3f321d32bfe382212a8ed8785c1d47a5a300aa23` | Cordis composition, Host service and Remote descriptor |
| `dsh-v0.2.2-rc.5` | `9c2670d3bce5275e0d1610272958121af87787bb` | Cordis composition, Host service and Remote descriptor |
| `dsh-v0.3.0-rc.3` | `181d6850adc0aee018af2e4d66def7f42f23e3be` | Current 0.3 Cordis composition, Remote descriptor, Tool registry contract and execution |
| `dsh-v0.3.0-rc.4` | `22a53e17f6b4c38096bfa655da76c46f2f9887b3` | Latest 0.3 release; Cordis composition, Remote descriptor, Tool registry contract and execution |

The workflow checks out each immutable upstream revision, installs its
workspace dependencies, builds its Host libraries, and runs
`scripts/run-harness-compatibility.mjs` with Node.js 24.22.3, matching the Harness engine requirement.

## Runtime contract exercised

For every revision, the smoke test verifies:

1. The actual Cordis context can mount AgentLoop dependencies and AgentLoop.
2. The plugin can register its service and `translate_text` tool in that
   context without relying on the unit-test fake.
3. The Typert Remote descriptor remains version 1 and exposes only
   `describe` and `translate`.
4. JSON mode sends only decoded JSON string values to the mocked provider while
   preserving keys, scalar values and document layout.
5. Invalid JSON is rejected before any provider request is made.

The 0.3.0-rc.3 and 0.3.0-rc.4 cases additionally read `translate_text` back
from the real Tool registry, check its parameter and canonical output schemas,
and execute the registered definition against the mocked provider.

Before mounting, the smoke test confirms that the checked-out root package version matches the matrix version. Each artifact records the full immutable Harness commit SHA alongside the version and Node.js runtime.

The provider is mocked deliberately. These are runtime/API compatibility tests,
not external-service availability or translation-quality tests. A passing
result applies only to the exact pinned revisions and exercised contract; it
does not establish compatibility with every Harness release or a full desktop
or web application boot. Each job emits a machine-readable
`harness-compatibility.json` artifact.
