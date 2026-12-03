# engine

To install dependencies:

```bash
bun install
```

To run:

```bash
bun src/index.ts
```

The engine requires `DATABASE_URL` pointing to migrated PostgreSQL and the same
`REDIS_URL`/`ENGINE_QUEUE` as the backend. See the root README for isolated local
setup, transaction behavior, limitations and real restart integration tests.
