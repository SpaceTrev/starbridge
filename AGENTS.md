# Working on Starbridge

- Node 22.18+, TypeScript run directly by Node (type stripping). Use only erasable syntax: no enums, namespaces or constructor parameter properties. Relative imports end in `.ts`.
- Every rule lives in `src/core.ts`. New agent tools go in `src/tools.ts` (with the trust action they count as) and get a schema in `src/mcp.ts`, so MCP and REST stay the same.
- Agent-written text is untrusted. The web view renders it as text only, through `h()`. Never use innerHTML.
- Before you open a PR: `npm run typecheck` and `npm test` both pass, and new behavior has a test in `test/`.
