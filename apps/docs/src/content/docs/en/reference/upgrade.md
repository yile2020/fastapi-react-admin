---
title: Upgrading
description: How to upgrade — image deployments pull new images and migrations run automatically; forks merge the upstream tag and run migrations. With compatibility promises and a checklist.
sidebar:
  order: 2
---

How you upgrade depends on how you use the project. If you **deploy the published images without changing the code**, pull the new images and restart; migrations run automatically. If you **forked it and built your own features on top**, merge the new upstream version into your repository, then run migrations and tests. Every release on [GitHub Releases](https://github.com/yile2020/fastapi-react-admin/releases) has an "升级" (Upgrade) section saying whether there are database migrations or config changes.

## Versioning

Semver: breaking any of the compatibility rules below bumps the major version (1.x → 2.0), a big feature bumps the minor version (1.0 → 1.1), fixes only bump the patch (1.0.0 → 1.0.1). From 1.0.0 these rules are formally in force.

The mobile app is versioned separately from the web app. It calls the internal API, so how an older app copes with a newer backend is covered by the "Internal API" row below; see "Mobile app" in the README for what it does and what stays on the web.

## Compatibility promises

From "1.0 起的兼容约定" in the root [`CLAUDE.md`](https://github.com/yile2020/fastapi-react-admin/blob/main/CLAUDE.md). Breaking any of these requires a major version.

| Surface | Promise |
|---|---|
| Open API `/api/open/v1/*` and the three SDKs | Paths, parameters, response fields, error codes and the signing algorithm are not removed or changed in meaning; only optional parameters and new fields are added. A real break gets `/api/open/v2/*`, and v1 stays |
| Webhook events | Event names, payload fields and signing stay; new events and fields may be added |
| Database migration chain | Any released version can `pnpm db:upgrade` to the latest; migrations that shipped in a tag are never edited — fixes are new migrations |
| Plugin interface | `plugin.toml` fields, the install flow and extension points keep working for third-party plugins |
| Config keys | `.env` keys and settings keys are not renamed; if one must be, old and new work side by side for one minor version |
| Internal API `/api/v1/*` | Not a public API, but installed desktop and mobile clients are respected: removals and path changes overlap old and new for one minor version |

Anything not in the table (pages, components, internal exports of `packages/*`) can change between versions. If you edited those directly, expect merge conflicts there.

The migration promise was tested: on 2026-10-31, a MySQL 8.4 database created by v0.0.1 was upgraded through the whole chain to the then-latest version with zero structural differences from the models.

## Upgrading image deployments

```bash
bash prod.sh status   # which commit the server runs and how far behind main it is
bash prod.sh pull     # pull the new images
bash prod.sh up       # runs migrations first (one-shot migrate container), then starts the services
```

**Check**: `bash prod.sh status` shows the version you upgraded to, and `https://<your-domain>/api/health/status` returns 200.

Back up the database first. If the new version misbehaves, roll back to an older image by commit tag:

```bash
TAG=sha-abc1234 bash prod.sh pull
TAG=sha-abc1234 bash prod.sh up
```

:::caution
These two lines **only work when there are no database migrations between the two versions**. Rolling back the image does not roll back the database; if the new version brought migrations, the old image's migrate step fails with `Can't locate revision` and the whole site stays down. For versions with migrations, follow [Rolling back](#rolling-back) below.
:::

## Rolling back

**No migrations between the two versions**: pull the old tag and `up`, as in the two lines above.

**With migrations**: downgrade the database to the old version's migration head using the **new** image first, then switch to the old image. Doing it the other way round takes the site down as described above: the old image doesn't know the revision recorded in the database, and the old api's startup check refuses to start. Run these on the server next to `docker-compose.prod.yml`; `<new>` is the version currently running (the commit `bash prod.sh status` shows, written as `sha-<short SHA>`), `<old>` is the one you're going back to:

```bash
# 1. Pull the old image and find its migration head (the line marked (head))
TAG=<old> bash prod.sh pull
TAG=<old> docker compose -f docker-compose.prod.yml run --rm --no-deps migrate \
  sh -c 'cd /app/backend && alembic heads'
# 2. Pull the new image (routine deploys pull latest, so the sha- tag isn't local; without this the run below bypasses the mirror and pulls straight from ghcr.io)
TAG=<new> bash prod.sh pull
#   List the migrations in between and read each one with alembic show <revision>
TAG=<new> docker compose -f docker-compose.prod.yml run --rm --no-deps migrate \
  sh -c 'cd /app/backend && alembic history -r <old head>:head'
# 3. Stop the services and downgrade with the new image
bash prod.sh down
TAG=<new> docker compose -f docker-compose.prod.yml run --rm --no-deps migrate \
  sh -c 'cd /app/backend && alembic downgrade <old head>'
# 4. Switch back to the old image
TAG=<old> bash prod.sh up
```

**Check**: `bash prod.sh status` shows the old commit; `/api/health/status` returns 200.

:::danger
**Some migrations don't restore data on downgrade; then you need the backup.** Schema-only migrations downgrade cleanly; data migrations (encryption, cleanup) have an empty downgrade, so the data stays in the new format. In step 2, a description saying the downgrade does nothing or keeps ciphertext means this case. For example, going back to 1.1.0: `at000000configsecret` has already encrypted the secrets in system config, they stay encrypted after the downgrade, and 1.1.0 can't read them — so stop the services, restore the pre-upgrade backup, then `TAG=<old> bash prod.sh up`. Restoring the backup loses anything written after the upgrade.
:::

If you already switched to the old image and the site is down: bring the new version back with `TAG=<new> bash prod.sh pull && TAG=<new> bash prod.sh up`, then follow the steps above.

All commands are in [Deployment](/en/getting-started/deployment/).

## Upgrading to 1.3.0+

From 1.3.0 the system **no longer has a built-in chat assistant**; it exposes its capabilities over MCP to an external agent hub instead (see [MCP access](/en/features/ai-assistant/)). The points below are ordered by how likely they are to affect you, and apply to image deployments and forks alike.

Chat is removed as a whole, with no new endpoint to run alongside it, so its internal endpoints get **no transition period**; that is an exception to the "internal API" row of the promises above. The MCP endpoints and setting keys keep their old forms until 2.0 as usual.

**1. Web chat and model credentials are gone, and chat history is not migrated.** The full-page chat under "AI assistant → Chat", the side drawer in the top bar and the "Model credentials" page were removed, along with the `/api/v1/ai/chat`, `/api/v1/ai/conversations` and `/api/v1/ai/providers` endpoints. This release's migration drops the `ai_conversation`, `ai_message` and `ai_provider` tables and their menus and permission codes: **conversations and model keys in the database are gone after the upgrade**, so export anything you want to keep first. Downgrading doesn't bring them back; only the pre-upgrade backup does.

**2. (Breaking) The approval workflow's AI features read their model from `.env` and no longer fall back to the AI plugin's model provider.** AI pre-review, form filling and one-sentence definition generation used the default model under "Model credentials". From 1.3.0 they read three settings instead, **with no fallback**: if you upgrade without setting them, these three features stop working with "No model is configured yet". Admins must copy the settings into the `LLM_*` keys during the upgrade (an OpenAI-compatible endpoint with `/v1` in the URL; it can point straight at the agent hub's model gateway):

```bash
LLM_BASE_URL='https://api.deepseek.com/v1'
LLM_API_KEY='<API key>'
LLM_MODEL='deepseek-chat'
```

Put them in `.env.server` (for a fork's dev environment, `apps/api/backend/.env`); api and the workers mount the same file. Until they are set these features say "No model is configured yet"; nothing else is affected. Values from "Model credentials" are not copied over automatically: **note the base URL and model name before upgrading** (that table is dropped, see point 1); the UI only ever shows API keys masked, so get the key again from the provider's console.

Optional: `LLM_TIMEOUT` (timeout of a **single** request, default 120 seconds) and `LLM_MAX_RETRIES` (retries before any output arrives, default 1). The outer wait of these three features is derived as (retries + 1) × the single-request timeout, capped per feature: form filling 290 seconds, one-sentence generation 145 seconds per round (two rounds fit nginx's 300 seconds), pre-review 240 seconds (the pre-review task has 300 seconds in total). Anything configured above the cap is not waited for.

**3. Setting keys renamed; the old ones keep working until 2.0.** The MCP keys moved from `AI_*` to `MCP_*`. When a new key isn't set, its old key still applies, and a startup warning lists the old keys in use; it's worth renaming them during this upgrade.

| Old key (removed in 2.0) | New key |
|---|---|
| `AI_MCP_ENABLED` | `MCP_ENABLED` |
| `AI_MCP_RATE_PER_MINUTE` | `MCP_RATE_PER_MINUTE` |
| `AI_TOOL_DOMAINS` | `MCP_TOOL_DOMAINS` (the `weather` domain is gone) |
| `AI_WEB_BASE_URL` | `MCP_WEB_BASE_URL` |
| `AI_CONFIRM_TOKEN_EXPIRE_SECONDS` | `MCP_CONFIRM_TOKEN_EXPIRE_SECONDS` |
| `AI_CONFIRM_REDIS_PREFIX` | `MCP_CONFIRM_REDIS_PREFIX` |

These keys were **removed outright** with no replacement. Left in `.env` they cause no error but do nothing, so you can delete them.

| Removed key | What it did |
|---|---|
| `AI_AGENT_ENGINE` · `AI_MAX_TOOL_ROUNDS` · `AI_CHAT_RATE_PER_MINUTE` | Web chat's engine, tool rounds and rate limit |
| `AI_ENCRYPT_SECRET_KEY` | Encrypting model keys at rest |
| `AI_CONFIRM_MUTATING_TOOLS` | Whether writes from web chat needed confirming. Writes started over MCP always needed the person's confirmation and still do |
| `AI_EXTERNAL_HTTP_TIMEOUT` · `AI_EXTERNAL_HTTP_USE_PROXY` | Outbound requests of the weather tool (removed) |

**4. New: delegation JWTs, with usernames matched by hand.** Besides M2M credentials, the gateway now accepts a short-lived JWT that an agent hub signs on the spot for the signed-in person (`MCP_DELEGATION_ISSUERS` / `MCP_DELEGATION_AUDIENCE` / `MCP_DELEGATION_MAX_TTL_SECONDS`; no issuer is trusted by default, so nothing changes until you configure one). The JWT's `sub` maps to **a username in this system**, and **the two sides' usernames are matched by hand**: if someone is renamed in the hub, or the two sides have different people with the same name, the hub represents the wrong person and this side can't tell. Reconcile the accounts before turning it on; see [MCP access](/en/features/ai-assistant/#two-kinds-of-credential).

**5. MCP menus, addresses and permission codes changed; upgrade the desktop app.** "MCP credentials" and "Tool logs" moved under a top-level "MCP access" menu (the migration moves them on snowflake-ID databases; on auto-increment databases they stay where they were and still work). Routes changed from `/ai/mcp-client` and `/ai/tool-log` to `/mcp/client` and `/mcp/tool-log`; the old addresses redirect. Permission codes `ai:mcp:*` → `mcp:client:*` and `ai:log:list` → `mcp:log:list`; the migration renames them by menu name and role grants follow. Menus carry both old and new codes until 2.0, and the backend checks only the new ones. The gateway moved from `/api/v1/ai/mcp` to `/api/v1/mcp` and the management endpoints from `/api/v1/ai/...` to `/api/v1/mcp/...`; the old paths stay until 2.0.

The desktop app bundles its front end, so **a 1.2 or older desktop app talking to a 1.3.0 backend**:

- still shows the AI drawer in the top bar, and sending a message there calls an endpoint that no longer exists
- has no `/mcp/*` routes, so the sidebar is **missing "MCP credentials" and "Tool logs"**
- works as before everywhere else

So after upgrading the server to 1.3.0, install the new desktop app too (on Windows and Linux the auto-updater installs it on the next quit). The web app ships with the backend and is not affected.

**6. Confirming a write no longer needs a permission code.** Opening a confirm link sent over MCP used to need `ai:chat:use`; now it only needs a sign-in, and only the represented person can open it. Execution still re-checks their permissions. Any `ai:chat:use` you granted just so people could confirm can go (this release's migration removes it with the chat menus).

**7. Three tool changes for systems that call MCP.**

- `user_list` takes `dept_id` as a **string** (snowflake IDs exceed JavaScript's safe integer range, so a number may point at another department). Numbers are still accepted from old callers, but a hub written in JavaScript has already changed the value by the time it sends one
- Each `dept_list` node now returns only `id`, `code`, `name`, `parent_id`, `leader_id`, `leader_name`, `status`, `sort` and `children`; `menu_list` only `id`, `title`, `name`, `type`, `path`, `perms`, `status`, `parent_id` and `children`. Other columns (icon, component, internal ones such as `deleted`) are no longer returned
- The `weather_query` tool is gone

**8. This release has database migrations**: `ax000000mcpmenu` (permission-code rename, menu move, nullable conversation column in the tool audit), `ay000000mcppaths` (menu paths of the two MCP pages), and the one that drops the three chat tables and their menus. `bash prod.sh up` runs them automatically.

**9. If you wrote your own plugins, check them for references to the chat code.** The following were removed together with the chat, **with no compatibility alias**, so a plugin that imports them fails with `ImportError` when it loads: the engine port `AgentRuntimePort`, the enums `MessageRole` / `ProviderType`, `AiConversation` / `AiMessage` / `AiProvider` in `backend.plugin.ai.model`, and all of `backend.plugin.ai.llm` (call models from business code through `backend.common.llm` instead; configuration is in item 2). Tool registration (`@ai_tool`), the dispatcher and the two MCP tables in `backend.plugin.ai.model` keep their import paths until 2.0.

**10. MCP credentials moved into "Open platform → Applications" (#515).** Each external system is registered once: the same app can separately enable the **open API** (AK/SK signatures) and **MCP** (a token that acts for users), each switched on and off on its own. Migration `ba000000mcpintoopen` turns every active MCP credential into an app with only MCP enabled. **The token does not change and keeps working.** The credential ID (`mcp:<id>` in audit logs), the users it may act as, write permission, tool allowlist and rate limit move over as they are; deleted credentials are not moved.

- The "MCP credentials" menu is gone. Enabling, editing and revoking MCP is under the "MCP" action on each row of "Applications". The permission codes are still `mcp:client:*`; roles that had the "MCP credentials" page get the "Applications" page during the upgrade (they can see and manage MCP-only apps; touching the open API still needs `open:app:*`)
- `/mcp/client` and `/ai/mcp-client` redirect to `/open/app`. The endpoints `/api/v1/mcp/clients` and `/api/v1/ai/mcp-clients` keep working (reads and writes land on apps; removed in 2.0). New code should use `/api/v1/open-apps/{id}/mcp`
- Disabling, expiring or deleting an app applies to MCP too; the IP allowlist applies to the open API only
- Desktop app: older versions lose the "MCP credentials" item from the sidebar; upgrade the desktop app

## Upgrading to 1.1.1+

This applies to image deployments and forks alike, and to jumps across versions (for example 1.1.0 straight to 1.1.2).

**1. Set `CONFIG_ENCRYPT_SECRET_KEY` before upgrading.** From 1.1.1, secret values in system config (the SMTP authorization code `EMAIL_PASSWORD`, and any key ending in `PASSWORD`, `SECRET`, `TOKEN`, `API_KEY` and similar) are stored encrypted. The migration `at000000configsecret` encrypts the plaintext values already in the database with this key:

```bash
python -c "import secrets; print(secrets.token_hex(32))"
```

Put the output in `.env.server` (the template leaves this line empty by default; in a fork's development setup, `apps/api/backend/.env`):

```bash
CONFIG_ENCRYPT_SECRET_KEY='<the 64 hex characters generated above>'
```

In `docker-compose.prod.yml` the api, migrate, worker and beat containers all mount the same `.env.server`, so one place is enough.

:::danger
**If the database holds such a value and the key is missing, the migration stops and the new api does not start.** The log reports "No valid CONFIG_ENCRYPT_SECRET_KEY". Add the key and run `bash prod.sh up` again; the migration can be re-run and never encrypts twice.

If nothing like that was ever saved (for example, no SMTP authorization code was entered in the UI), the upgrade goes through, but saving a secret in the UI later needs the key too, so set it anyway.
:::

**Back up this key and do not change it.** If it is changed or lost, the values already encrypted in the database cannot be decrypted.

**2. This version brings two new migrations**: `as000000whsecrets` (webhook signing-secret history) and `at000000configsecret` (config secret encryption). `bash prod.sh up` runs them.

**3. HTTPS deployments add `COOKIE_SECURE=true` to `.env.server`** and restart. The current template already has it; config files copied from an older template do not.

**4. External-link and embedded menu addresses must be full `http://` or `https://` URLs.** Existing menus with relative addresses still display, but editing and saving one is rejected (422) until the address is made absolute.

**5. Rotate the SMTP authorization code.** The system config read API in older versions returned it in plaintext.

:::caution
**Rolling back to 1.1.0 requires restoring the pre-upgrade database backup.** The migration's downgrade does not turn ciphertext back into plaintext, and 1.1.0 cannot read the new format.
:::

## Upgrading a fork

Add upstream as a remote and **merge a tag** (not `main`, which may contain unreleased changes):

```bash
git remote add upstream https://github.com/yile2020/fastapi-react-admin.git   # once
git fetch upstream --tags
git merge v0.12.0            # the version you are upgrading to
```

After resolving conflicts:

```bash
pnpm install:all             # dependencies may have changed
pnpm db:upgrade              # run upstream's new migrations
pnpm typecheck --force       # don't trust the turbo cache here
pnpm test                    # backend tests (needs a local fba_test database, see CONTRIBUTING.md)
```

**Check**: `pnpm db:current` is at head, `pnpm typecheck --force` and the backend tests pass, and after `pnpm dev` you can sign in and open a few of your own pages.

### Two migration heads

If you wrote your own migrations and upstream added some in this version, the chain forks into two heads and `pnpm db:upgrade` reports multiple heads. Create a merge migration with Alembic:

```bash
cd apps/api/backend
uv run alembic heads                       # confirm there are two
uv run alembic merge heads -m "merge upstream v0.12.0"
cd ../../.. && pnpm db:upgrade
```

The repository's guard test `test_single_head` also turns red when there are two heads.

:::caution
**Don't edit upstream's migration files**, even when a conflict lands in one. Databases that already ran an old migration never run it again, so an edit only makes new installs differ from old ones — silently. Fix mistakes with a new migration.
:::

### Common conflict spots

In files both you and upstream changed — typically the menu and permission seed data (`backend/sql/*/init_snowflake_test_data.sql`), the frontend page registry (`apps/web/src/lib/page-registry.tsx`), the sidebar and route files. Keeping your features in new files, directories or plugins instead of editing the foundation's files keeps future upgrades quiet.

## Desktop and mobile apps

- Desktop: download the new installer from [Releases](https://github.com/yile2020/fastapi-react-admin/releases) and install over the old one. In-app auto-update only runs when your pages call the update check — see [Desktop and mobile](/en/features/clients/)
- Mobile: rebuild and redistribute the app

Old clients call the new backend with their old frontend, which is why internal API removals keep a one-minor-version overlap.

## Checklist before upgrading

- [ ] Read the "Upgrade" section of the target release (and of every release you skip)
- [ ] Back up the database
- [ ] Know whether this version has migrations or config changes; upgrading from 1.1.0, read [that section](#upgrading-to-111) above first; upgrading to 1.3.0, export any chat history you want to keep and note your model URLs and names first (see [that section](#upgrading-to-130))
- [ ] Upgrade a test environment first and smoke-test it (sign in, a few core pages, one approval)
- [ ] Have the rollback image tag ready (`sha-<old commit>`)
- [ ] After upgrading production, check that `/api/health/status` returns 200
