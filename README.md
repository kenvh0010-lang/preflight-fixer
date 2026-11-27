# Preflight Fixer

Browser-local validator and cleaner for CSV imports, Docker Compose configs, and UTC cron expressions. Input files stay in browser memory and never leave your machine.

Live tool: https://kenvh0010-lang.github.io/preflight-fixer/

## Included tools

- CSV RFC 4180 cleaner: repairs broken quotes, line endings, uneven columns, and common encoding artifacts.
- Docker Compose linter: flags root execution, privileged containers, exposed host sockets, and missing restart or memory limits.
- Cron debugger: validates 5-field expressions and computes the next 5 UTC execution timestamps.

## Local test

```bash
node --test test-preflight.mjs
```

No external npm dependencies required.
