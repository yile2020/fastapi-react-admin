---
title: Deployment
description: Deploy fastapi-react-admin with Docker Compose from images CI pushes to GHCR — three files on the server, migrations before start, one health URL, rollback by commit tag.
sidebar:
  order: 2
---

Production runs from Docker images that CI builds and pushes to GitHub Container Registry (GHCR) after every green `main` build. The server only needs Docker and three files: `docker-compose.prod.yml`, the `prod.sh` script and an `.env.server` with your settings. `prod.sh up` runs Alembic migrations first and starts the services only if they succeed.

## Production services

`docker-compose.prod.yml` starts the API, two Celery workers (`worker` for short tasks such as heartbeats and notification delivery, `worker-long` for long ones such as exports, AI pre-review and log pruning), a separate Celery beat (scheduler) and the web container (nginx serving the built frontend and proxying the API). The database and Redis are yours — point `.env.server` at them.

:::caution
In development the worker runs with an embedded beat (`celery worker -B`). Don't do that in production: with several replicas, every replica would run its own beat and each schedule would fire N times. Production runs exactly one beat container.
:::

## First-time installation

No repository clone is needed:

```bash
mkdir -p /srv/fastapi-react-admin && cd $_
base=https://raw.githubusercontent.com/yile2020/fastapi-react-admin/main
curl -fsSLO $base/docker-compose.prod.yml
curl -fsSL  $base/deploy/prod.sh -o prod.sh
curl -fsSL  $base/apps/api/deploy/backend/docker-compose/.env.server.example -o .env.server

# Fill in every CHANGE_ME, then hand the file to the container user (uid 1000)
vi .env.server
chown 1000:1000 .env.server && chmod 600 .env.server

# Machine-specific values go here; the compose file stays byte-identical to the repo
cat > .env <<'EOF'
FBA_ENV_FILE=./.env.server
FBA_WEB_BIND=127.0.0.1
FBA_WEB_PORT=8080
EOF

bash prod.sh pull

# Once, on a new database: create tables, load the initial data, set the admin password
# (without the variable it asks in the terminal)
FBA_INIT_ADMIN_PASSWORD='<strong password>' bash prod.sh init

bash prod.sh up
```

`FBA_WEB_BIND=127.0.0.1` keeps the web port reachable from the host only, with a reverse proxy on the same machine (nginx, Caddy) facing the internet. Drop the line if nothing sits in front and the port must be public (unset, it listens on every IPv4 and IPv6 address). The older form with the address inside `FBA_WEB_PORT` (as in `127.0.0.1:8080`) still works; `prod.sh` asks you to split it, and the next minor release drops it.

`prod.sh init` only runs on an empty database: if any table exists it refuses and deletes nothing. If you skip it, the migration step of `prod.sh up` stops and tells you to run it first — migrations only apply changes on top of an existing schema and can't build the whole schema from nothing.

`prod.sh` refuses to start if the config file is missing, readable by group or others, or still contains `CHANGE_ME`. TLS is left to whatever sits in front (a load balancer, Caddy, an nginx reverse proxy): the stack exposes one plain HTTP port.

Back up the database before the first deployment against an existing one.

## Checklist before going live

- [ ] Every `CHANGE_ME` in `.env.server` is replaced. With `ENVIRONMENT='prod'` the backend checks length and randomness and refuses to start on weak values
- [ ] `TOKEN_SECRET_KEY` is freshly generated (`python -c "import secrets;print(secrets.token_urlsafe(32))"`), not copied from another environment
- [ ] `CORS_ALLOWED_ORIGINS` is your real address; behind nginx or a load balancer, `TRUSTED_PROXIES` is set — otherwise rate limits and IP allow-lists see the proxy's address
- [ ] If you enter secrets such as the SMTP authorization code in the UI, `CONFIG_ENCRYPT_SECRET_KEY` is set (generate with `python -c "import secrets;print(secrets.token_hex(32))"` and back it up) — without it saving them fails. **Upgrading from 1.1.0 with such values already in the database and no key stops the migration** — see [Upgrading from 1.1.0](/en/reference/upgrade/#upgrading-to-111)
- [ ] If you use object storage, group bots or the open platform, their encryption keys are set (`STORAGE_ENCRYPT_SECRET_KEY`, `NOTIFICATION_ENCRYPT_SECRET_KEY`, `OPEN_SECRET_KEY`) — without them saving those settings fails instead of storing plaintext
- [ ] If you use the approval workflow's AI pre-review, form filling or definition generation, `LLM_BASE_URL` (including `/v1`), `LLM_API_KEY` and `LLM_MODEL` are set — without them these features say "No model is configured yet"
- [ ] There are enough database connections: each process holds up to `DATABASE_POOL_SIZE + DATABASE_POOL_MAX_OVERFLOW` (10 + 20 by default). Multiplied by the api workers plus the celery worker processes, that must stay below the database's `max_connections`, or requests fail with `too many clients` at peak load. Check before adding workers; lower these two values or raise the database limit if needed
- [ ] `DATA_CHANGE_CHAIN_KEY` is set (`python -c "import os;print(os.urandom(32).hex())"`) and kept apart from the database. It makes the data-change signature chain tamper-evident; left empty, anyone can recompute the signatures. **Don't change it once set**
- [ ] `NOTIFICATION_WEB_BASE_URL` is your real address, or links in emails and group messages point at `localhost:8888`
- [ ] The admin password is the strong one set during initialization, not the demo's `123456`
- [ ] The database is backed up before the first deployment against it, and scheduled backups exist
- [ ] TLS is provided by the reverse proxy or load balancer, and HTTP redirects to HTTPS
- [ ] With the reverse proxy on the same machine, `.env` sets `FBA_WEB_BIND=127.0.0.1`, so the plain-HTTP web port is only reachable by that proxy, not from outside
- [ ] External monitoring probes `/api/health/status`, not `/healthz`
- [ ] Log retention meets your compliance requirements. Login and operation logs are kept for 180 days by default, because China's Cybersecurity Law requires network logs to be kept for at least six months. To change it, edit the `days` argument of 清理历史日志 (prune old logs) under Scheduler → Task scheduling; data change records have their own retention setting under System config → Logs. An operation log row averages about 2 KB, so 10,000 rows a day for 180 days is roughly 4 GB; plan disk space accordingly
- [ ] You noted the current image tag (`sha-<commit>`) so you know what to roll back to

## Sign-in page extras

This is optional: a demo account and a "Contact us" link, neither shown by default. To show them, add these to `.env.server`, then run `bash prod.sh up`:

```bash
# Shown only when both are set. Sent as-is to visitors who are not signed in: use a public demo account only
DEMO_LOGIN_USERNAME='demo'
DEMO_LOGIN_PASSWORD='<demo account password>'
# http(s) only; _EN is optional and used when the UI language is not Chinese
LOGIN_CONTACT_URL='https://example.com/contact'
LOGIN_CONTACT_URL_EN='https://example.com/en/contact'
```

They are read from environment variables / `.env` only and cannot be changed on the Parameters page. Create the account in the system first; these settings only display it.

## Updates and rollback

```bash
bash prod.sh status   # which commit is running, and how far behind main it is
bash prod.sh pull
bash prod.sh up
```

Pushing new images does **not** update servers automatically — deploying is a deliberate step. Before jumping versions, read the target version's upgrade notes; upgrading from 1.1.0 needs `CONFIG_ENCRYPT_SECRET_KEY` set first, see [Upgrading](/en/reference/upgrade/#upgrading-to-111). Every image is also tagged `sha-<short SHA>` and `sha-<full SHA>`, so rolling back is a pull of an older tag, without waiting for a build:

```bash
TAG=sha-abc1234 bash prod.sh pull
TAG=sha-abc1234 bash prod.sh up
```

⚠️ Swapping the image like this only works when there are **no database migrations** between the two versions. Otherwise downgrade the database with the new image first, or the old image's migrate step fails and the whole site stays down — see [How do I roll back to an older version?](/en/reference/upgrade/#rolling-back).

## External monitoring

One URL: `https://<your-domain>/api/health/status`. It reports the API, database, Redis, scheduler (beat), worker and long-task worker (`worker_long`), and returns **200** only when all of them are healthy, **503** otherwise.

```json
{"status":"ok","services":{"api":{"status":"ok"},"database":{"status":"ok"},"redis":{"status":"ok"},"scheduler":{"status":"ok","last_seen_seconds":12},"worker":{"status":"ok","last_seen_seconds":31},"worker_long":{"status":"ok","last_seen_seconds":14}},"heartbeat_max_age_seconds":180}
```

:::caution
When upgrading from v1.1.3 or earlier, start the extra `worker-long` container (`bash prod.sh sync` brings in the new compose file). Without it, exports, AI pre-review and log pruning sit in their queue forever and `worker_long` reports `missing`.
:::

:::caution
Don't monitor `/healthz`. It is nginx answering `200` by itself and stays green with the API and database down. For the same reason, probing a path that doesn't exist through the domain returns `200` and `index.html` (the frontend's history fallback) — check the body, not just the status.
:::

### Central collection

Standard production Compose omits Alloy and leaves export off by default. To collect logs, traces and metrics, add these lines to `.env.server`, substitute an OTLP/gRPC address the API can reach and restart the API. The full-stack example with Alloy uses `fba_alloy:4317`.

```dotenv
GRAFANA_OTLP_ENABLE=true
GRAFANA_OTLP_GRPC_ENDPOINT=collector:4317
```

Set `GRAFANA_OTLP_ENABLE=false` to keep only local logs and metrics. Health checks do not test the collector. Review [legacy settings](/en/reference/upgrade/#otlp-export) before upgrading.

## Building your own images

Yes, when the server can't reach GHCR — it needs the full repository on that machine:

```bash
pnpm deploy:prod:build
pnpm deploy:prod
```

Use either `pull` or a local build, not both: otherwise which image `up` runs depends on which command last touched the local image cache.

## Further reading

- [`deploy/README.md`](https://github.com/yile2020/fastapi-react-admin/blob/main/deploy/README.md) — every command (in Chinese).
- [`deploy/AGENTS.md`](https://github.com/yile2020/fastapi-react-admin/blob/main/deploy/AGENTS.md) — the pitfalls behind these rules, and why automatic deployment was left out on purpose.
- [Desktop and mobile](/en/features/clients/) — installers are built by a separate release workflow.
