# Aevra Agent Guide

- Architecture & contributor guide: `GUIDELINE.md`
- Detailed specs: `docs/specs/` (`02-security-model.md`, `03-mcp-protocol.md`, `06-workspaces-execution.md`)
- File line limits: `scripts/lib/source-policy.mjs` (`350` `.ts`/`.js`, `400` `.tsx`, `500` `.css`)
- Coding standards (judgement calls): `CODING_STANDARDS.md`
- Quality checks (run via `npm run` / `npx`, never bare `tsc`):
  - Fast static gate: `npm run format:check && npm run lint && npm run typecheck && npm run test:scripts`
  - Node tests & coverage: `npm run test:node` (`--noCheck`) and `npm run test:coverage:node` (`tsconfig.coverage.json` checks tests)
  - Web & extension: `npm --prefix apps/web-react test`, `npm run test:extension`, `npm run build:extension`
  - Benchmarks: `npm run benchmark:cache`, `npm run benchmark:control`
- Windows notes:
  - Run Vitest and Node test commands from exact-case `D:\my-repos\open-sources\aevra`.
  - Install Playwright Chromium once (`npx playwright install chromium`) before `test:node` or `test:ui-parity:only`.
- Multi-root tool hygiene: always pass explicit `cwd` on search/edit MCP calls.
