# Aevra Coding Standards

Automated gates enforce formatting (`prettier`), LOC limits (`scripts/loc-lint.mjs`), unused symbols/exports (`lint:unused`), and strict TypeScript types (`npm run typecheck`, including `tsconfig.coverage.json` for test fixtures). Keep those checks passing rather than duplicating them as prose rules.

Reserve human/review judgement for:

- **Canonical contracts**: keep `docs/specs/` aligned whenever behavior, headers, overrides, or error messages change; never weaken MCP/extension security boundaries or parity contracts in `packages/admin-contracts/` and `packages/mcp-tools/`.
- **Reuse existing helpers**: prefer shared helpers (`canonicalJson`, `compareOrdinal`, `sendCachedJsonRpcResponse`, `readScopeKey`) over local copies in route/service modules.
- **Honest verification**: ensure test fixtures typecheck under `tsconfig.coverage.json` (not only `--noCheck` test runs) and keep benchmarks apples-to-apples over real transport paths.
