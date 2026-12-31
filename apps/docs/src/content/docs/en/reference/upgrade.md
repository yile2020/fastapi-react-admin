---
title: Upgrading
description: How to upgrade — image deployments pull new images and migrations run automatically; forks merge the upstream tag and run migrations. With compatibility promises and a checklist.
sidebar:
  order: 2
---

How you upgrade depends on how you use the project. If you **deploy the published images without changing the code**, pull the new images and restart; migrations run automatically. If you **forked it and built your own features on top**, merge the new upstream version into your repository, then run migrations and tests. Every release on [GitHub Releases](https://github.com/yile2020/fastapi-react-admin/releases) has an "升级" (Upgrade) section saying whether there are database migrations or config changes.

## Versioning

Semver: breaking any of the compatibility rules below bumps the major version (1.x → 2.0), a big feature bumps the minor version (1.0 → 1.1), fixes only bump the patch (1.0.0 → 1.0.1). From 1.0.0 these rules are formally in force.

From 1.3.0 the desktop and Android installers ship in the same Release with the same version as the web app. How an older client copes with a newer backend is covered by the "Internal API" row below; see "Mobile app" in the README for what the phone app does and what stays on the web.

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

## Upgrading to 1.7.0

Upgrading from 1.6.1 requires **no database migration**. Standard deployments need no new environment variables. To send logs, traces and metrics to a collector, explicitly set `GRAFANA_OTLP_ENABLE=true` before upgrading. See the compatibility rules below for existing endpoints and switches (#586).

### Mobile approvals

- In the app, WeChat Mini Program and H5, open a task or notification to fill in a custom form, confirm a step, send it back or record acceptance. The client checks the outcome if a submission is interrupted. Design and publish workflows on the web (#587).
- Search all four approval lists by title or summary. Turn on continuous processing to open the next matching task after a successful submission. New applications can autosave drafts. When working on an existing approval, you get a reminder if you leave the detail page with unsent changes. Exiting the WeChat Mini Program directly may skip the reminder and discard your edits (#605).
- When reassigning work or adding reviewers, you can find people beyond the first 20 matches. Click “Load more” on the web or scroll to the bottom on mobile. Your selections stay in place (#606).
- Each approval photo is checked before upload. The app can convert HEIC and compress large photos, WeChat can compress oversized JPEGs, and H5 warns about oversized images. Other attachments keep their original files. If WeChat cannot open a file, it suggests viewing it on a computer (#607, #599).
- WeChat can renew your session without accidentally deleting the new login record when it clears an old one (#594).

**The app and WeChat Mini Program have not yet been tested on physical devices for this release. Device testing is planned after release.**

### Interface and builds

- The app and Mini Program share more consistent buttons, lists and panels. Android panels move out of the keyboard’s way. The admin component sandbox lets you switch between web, app and Mini Program previews (#596).
- On the web, the spacing around role and data permission toolbars and between columns in the approval center and other split views follows your page margin preference (#588, #600, #609).
- Production WeChat builds check the AppID, HTTPS API address and main package size, and remove stale output on failure. Only supply `WEAPP_APPID` and `TARO_APP_API_BASE` when building your own production Mini Program. The build does not submit it for review or publish it (#604).
- All three READMEs now describe the server sponsors and the services each provides (#589).

### Upgrade and rollback

Back up the database and record the running commit. Follow [Upgrading image deployments](#upgrading-image-deployments). For both `bash prod.sh pull` and `bash prod.sh up`, set `TAG` to `sha-` followed by the full commit ID for v1.7.0. Check the commit with `bash prod.sh status` and verify that `/api/health/status` returns 200 and version `1.7.0`. Upgrade the server before clients so the people picker can load subsequent pages.

To return to 1.6.1, use `TAG=sha-23e49306a38fba0f1e25a6363431feda8ec50374` for both steps, restore the previous monitoring settings and recheck health and version. No database downgrade is needed. Roll clients back separately. **WeChat Mini Program users may need to sign in again after reverting from 1.7.0** because older versions may not recognize the new session format (#594). Android usually blocks in-place downgrades. Disable desktop auto-updates first if you need to pin a version.

### OTLP export

:::caution
If your deployment relies solely on the default `fba_alloy:4317` address for monitoring, **manually add `GRAFANA_OTLP_ENABLE=true` to the API’s mounted `.env.server` before upgrading to 1.7.0**. Otherwise the API will stop sending logs, traces and metrics to that address.
:::

Starting with 1.7.0, standard production deployments keep local logs, request IDs and `/metrics` by default. The updated full-stack example with Alloy continues to export, as do production deployments with only a nonempty `GRAFANA_OTLP_GRPC_ENDPOINT`. An endpoint alone does not enable export in development.

| Previous setup | Action |
|---|---|
| Your own receiver named `fba_alloy` used the default address | Set `GRAFANA_OTLP_ENABLE=true`. Otherwise the API warns at startup that export is off by default. |
| You maintain a copy of the full-stack Compose file | Explicitly enable export or copy `GRAFANA_ALLOY_DEPLOYED=true` from the updated `fba_server` service. |
| `GRAFANA_METRICS_ENABLE=false` | Production used to ignore this setting. It now disables both features. Set `GRAFANA_OTLP_ENABLE=true` to keep exporting and remove the old line if you also scrape metrics. |
| Empty `GRAFANA_METRICS_ENABLE=`, `GRAFANA_OTLP_ENABLE=` or `GRAFANA_ALLOY_DEPLOYED=` | Treated as unset. You can remove the line. |
| `GRAFANA_METRICS_ENABLE=true` for scraping only | The legacy switch still enables export too. Add `GRAFANA_OTLP_ENABLE=false`. |

If you only edited the mounted `.env.server`, restart the API. If you added the marker to `environment` in the full-stack Compose file, run `docker compose up -d fba_server` to recreate the container. `docker compose restart` keeps the existing container environment.

The new switch takes precedence over the legacy switch and endpoint. With export off, the API ignores incoming `X-Request-ID` and `traceparent` values and returns a new 32-character ID in `X-Request-ID`. A 500 response caused by an unhandled exception lacks this header. Use the `trace_id` in the response body in that case. With export on, verify a new log and span share a trace ID at the receiver and check the next metrics batch. See [monitoring settings](/en/features/monitoring/#settings).

## Upgrading to 1.6.1

Upgrading from 1.6.0 involves **no database migration and no configuration change**. Just switch images with `bash prod.sh pull` and `bash prod.sh up`, then verify as [above](#upgrading-image-deployments).

This release only changes the interface. Page spacing, card gaps and corner radii are consistent, adjacent elements line up, and long pages keep their bottom margin when scrolled to the end. The gaps between cards and between filters and tables follow the **Page padding** setting: 8 px by default, 16 px at most. If your fork has its own pages, check their layout after merging and run `pnpm arch:check`: the default `Card` padding went from 24 px to 16 px, and the check now has rules for the page shell, gaps and corner radii.

To go back to 1.6.0, set `TAG` to `sha-1e2dfdaa80efce8f27f6f26c95bf2a6073cb2010` on both `pull` and `up`. No database downgrade is needed. Desktop and Android clients that have already updated do not roll back with the server.

## Upgrading to 1.6.0

Upgrading from 1.5.0 runs **one database migration**. Review workflow drafts first, upgrade the server and web app together, then update installed clients. Update your bookmarks to the new [documentation site](https://docs-fra.qihanglabs.com/en/).

### Before migrating

1. Restrict writes to display corrections by a designated administrator. Pause other edits, publication and task processing. Record the deployed commit and database revision. Back up the database, verify that you can restore it and save unpublished drafts separately. In 1.5.0, drafts and published versions share display settings, so corrections also affect the start list.
2. With read access, call `GET /api/v1/sys/workflow/definitions/{pk}` on 1.5.0, using the definition ID for `pk`. Check `name`, `category`, `icon`, `description` and `sort` against published forms, routes and historical requests.
3. Under **Approvals → Workflow definitions → Basic info**, the old editor can change only the name, category and description among these five settings. Saving also submits the draft form and flow, so check that both are current. Use the old definition API for the icon and sort order. To change only display settings, use an account with edit access and send a `PUT` to the same path with **only the fields to change**. For example, send `{"sort": 0}` to reset only the sort order. Omitted fields stay unchanged. Do not send the whole response, `form` or `model`.
4. Skip writes if no correction is needed. Repeat the same `GET` and verify all five values, then stop all writes before migrating. **Postpone the upgrade if you cannot verify them.**

**Plan client rollback in advance.** Android normally blocks installing 1.5.0 (`versionCode` `1005000`) over 1.6.0 (`1006000`). If you need to uninstall and reinstall, save local data and settings first and prepare to sign in again. Windows and Linux AppImage clients check for and download updates automatically and install them on exit by default. To pin a version, set `"autoUpdate": false` in the client’s `config.json` in advance. Check for pending downloads separately and avoid manual update checks. Update macOS manually.

### Upgrade order

1. For [image deployments](#upgrading-image-deployments), set `TAG` to `sha-` followed by the full commit ID for v1.6.0 on both `bash prod.sh pull` and `bash prod.sh up`. The latter runs migrations first. For [a fork](#upgrading-a-fork), merge `v1.6.0`, run `pnpm db:upgrade` and test before deploying.
2. Verify that the database advanced from `bc000000dashboard` to `dde46e32c235`. For images, check the deployed commit with `bash prod.sh status`. Confirm that `/api/health/status` returns 200 with `version` set to `1.6.0`. Refresh the web app and update desktop and Android clients.
3. Test starting, processing and returning requests in the updated web app before enabling new workflows. Older clients may lack new fields or custom actions. Avoid saving new definitions in older editors. The mobile app and WeChat Mini Program direct users to the updated web app for tasks requiring custom buttons. [#573](https://github.com/yile2020/fastapi-react-admin/issues/573) tracks support on those clients. Mixed versions and physical devices have not been tested across all platforms.

### Workflow snapshots

The migration adds the five display settings and `return_policy` to `wf_definition_version`. Each existing version receives the **definition values at migration time**, including unpublished renames. Nullable settings retain nulls and a sort order of zero stays zero. Historical names cannot be reconstructed. Existing instance titles and form and route JSON snapshots stay intact, so a title may differ from the backfilled name. Both policies use `schemaVersion` 1.

- **Policy 1** applies to versions brought over on the first upgrade from 1.5.0, including in-flight requests and new requests started from those versions. Standard returns still use the current form path and previous approvals. A return into a previously visited branch may remain possible after a merge. Re-enabling a definition or republishing unchanged content keeps this policy.
- **Policy 2** applies to versions created in 1.6.0. Even publishing a name change alone creates a version. Standard returns and custom return buttons can target the initiator or a strict predecessor human step visited in this round and still on the current path. After a merge, targets inside the branches are unavailable.

### Access and verification

Review **System → Roles → Permissions → Approvals → Workflow definitions**. The migration adds no menus or grants. In the default role-menu mode, non-superusers need an enabled role with active menus and the applicable permission. Writes and POST validation also require staff access (`is_staff=true`). Grant permissions by responsibility.

| Permission | Purpose |
|---|---|
| `workflow:definition:list` | List and read definitions (GET), view versions and validate drafts |
| `workflow:definition:edit` | Save drafts (PUT) and use AI generation |
| `workflow:definition:add` | Create definitions |
| `workflow:definition:publish` | Publish, enable and disable definitions |
| `workflow:definition:del` | Delete definitions |

- **Approvals → Workflow definitions** (`/workflow/definition`). In the [designer](/en/features/approval-workflow/), click **+** on a connector and confirm the new step in the drawer. Browser trials create no instances, tasks or notifications.
- **Approvals → Approval center** (`/workflow/inbox`). Signed-in users can enter without definition permissions. The server determines visible fields and actions per request. Role-based tasks with custom buttons recheck active membership and department scope. Admin reassignment is authorized separately. Check the start list and form with a regular account. In an isolated environment, save a rename as a draft and confirm users still see the published name. After publishing, compare names and return targets on old and new requests.
- **Profile → Layout → Page padding** (`/profile?section=layout`). The browser stores [page padding](/en/features/workspace/) per account. Choose 8, 12 or 16 px, or set a custom value from 4 to 24 px in steps of 2 px. **Reset page padding** restores only this setting to 8 px.

### Rolling back to 1.5.0

Pause writes, back up the database and check the current revision. Review new definitions, custom buttons and in-flight tasks. Older code may be unable to read them or continue processing. Follow [Rolling back](#rolling-back) to stop services and run `alembic downgrade bc000000dashboard` with the **1.6.0** migration environment. Only after it succeeds, restore 1.5.0 services, follow the client rollback plan and verify the commit, health and pending tasks.

Downgrading drops the five display columns and the return policy column. It keeps the versions, instances and original JSON. **It does not convert new workflows to the old format.** Older code shares display settings across versions again and cannot enforce the new return policy. Restoring the pre-upgrade database from backup loses writes made after that backup.

**Upgrading again** copies the then-current settings and resets `return_policy` to 1 for every existing version. New requests started from those versions use policy 1. In-flight instances that retain `return_path` still restrict return targets to the recorded path and strict predecessors. Older code does not maintain that path. Before resuming work, check each instance processed during rollback, including its current step and available return targets.

## Upgrading to 1.5.0

Upgrading from 1.4.0 runs **one database migration**. Back up the database and record the current image commit before upgrading the server. Users keep their personal dashboards. Existing roles receive no new permissions automatically.

### Upgrade and verification

1. For [image deployments](#upgrading-image-deployments), pin the release by setting `TAG` to `sha-` followed by the full commit ID for v1.5.0 on both `bash prod.sh pull` and `bash prod.sh up`. The latter runs migrations first. For [a fork](#upgrading-a-fork), merge `v1.5.0` and run `pnpm db:upgrade`.
2. Verify that the database advanced from `bb000000mcpdirgrant` to `bc000000dashboard` and gained the `sys_dashboard_default` table. Check the deployed commit with `bash prod.sh status` and confirm that `/api/health/status` returns 200 with `version` set to `1.5.0`.
3. Update clients after the server. Desktop and Android builds take their version from the release tag. The 1.4.0 dashboard does not read published defaults. The 1.5.0 dashboard needs the new server endpoints. See [Compatibility promises](#compatibility-promises) for the scope of support for older clients. Mixed versions have not been tested on every client.

### Dashboard permissions

Under **System → Roles**, select the role used by the staff account. Open **Permissions → Dashboard**, select the buttons needed, save and ask the user to refresh.

| Permission | Code | Actions under Dashboard → Manage default layout |
|---|---|---|
| Edit the default layout | `sys:dashboard:edit` | Edit, save and preview the shared draft |
| Publish the default layout | `sys:dashboard:publish` | Preview and confirm publication of a saved draft |

The migration adds buttons only in Snowflake ID mode under an existing `Dashboard` menu. If you use auto-increment IDs or customized menus, check the parent and add any missing buttons in **Menus** before granting access. Previews reflect the current account’s permissions. Publishing grants no access to the underlying data.

**Layout priority** runs from a valid personal layout to the published default and then the built-in layout. Saving a draft affects no one else’s dashboard. Users without a personal layout see the new default on their next load. Everyone else keeps their card order, widths, visibility (even with all cards hidden) and shortcuts. Confirming **Dashboard → Custom → Restore defaults** removes only your own `dashboard.layout` and makes your dashboard follow the default again. See [Publishing a default layout](/en/features/workspace/#publishing-a-default-layout).

### Themes and sandbox

- Open **Profile → Theme → Theme preset** to choose **Default** or **Coastal pine** in light or dark mode. Returning to **Default** restores your accent and corner radius. Density stays independent.
- Under **Developer tools → Component sandbox**, open `/sandbox/components?c=query-grid` to preview themes locally on the customer filter and table example, inspect dependencies and copy the source. If the entry is missing, check `DEV_CONFIG_STATUS=1` and `DEV_SANDBOX_ENABLED=true` in **Config**.

### Rollback to 1.4.0

**Keep a copy of any draft, published layout and role grants you need.** Follow [Rolling back](#rolling-back) to pull both images and stop the services. In step 3, run `alembic downgrade bb000000mcpdirgrant` in `/app/backend` inside the **1.5.0** `migrate` container. Only after it succeeds, start the 1.4.0 images, check the commit and health status and switch clients back to the matching version.

Downgrading drops `sys_dashboard_default`, including the draft and published layout. In Snowflake ID mode it also removes both buttons and their role grants where the names and IDs still match the seed data. Personal preferences remain unchanged. A layout that a user cleared stays cleared. Restoring the pre-upgrade backup instead loses writes made since that backup.

## Upgrading to 1.4.0

Upgrading from 1.3.2 has **no database migrations and nothing you need to do**: follow [Upgrading image deployments](#upgrading-image-deployments). Forks merge `v1.4.0` as described in [Upgrading a fork](#upgrading-a-fork) below. Coming from an older version, read [Upgrading to 1.3.2](#upgrading-to-132), [Upgrading to 1.3.1](#upgrading-to-131) and [Upgrading to 1.3.0+](#upgrading-to-130) first.

This release lets the sign-in page show a demo account and a "Contact us" link; **neither is shown by default**. There are four new optional settings, in `.env.server` (`backend/.env` in development):

| Setting | What it does |
|---|---|
| `DEMO_LOGIN_USERNAME` · `DEMO_LOGIN_PASSWORD` | The demo account is shown only when both are set. It is sent as-is to visitors who are not signed in, so use a public demo account only |
| `LOGIN_CONTACT_URL` | Where "Contact us" points. Must start with `http://` or `https://`, otherwise the app refuses to start |
| `LOGIN_CONTACT_URL_EN` | Optional; used when the UI language is not Chinese |

See [Deployment](/en/getting-started/deployment/#sign-in-page-extras).

**Check**: `https://<your-domain>/api/health/status` returns 200 with `version` `1.4.0`.

**Rolling back to 1.3.2**: there are no migrations between the two, so switching back to the old image is enough; see [Upgrading image deployments](#upgrading-image-deployments).

## Upgrading to 1.3.2

Upgrading from 1.3.1 has **no database migrations, and no environment variables or settings to change**: follow [Upgrading image deployments](#upgrading-image-deployments). Forks merge `v1.3.2` as described in [Upgrading a fork](#upgrading-a-fork) below. Coming from an older version, read [Upgrading to 1.3.1](#upgrading-to-131) and [Upgrading to 1.3.0+](#upgrading-to-130) first.

This release moves the demo site to [fra.qihanglabs.com](https://fra.qihanglabs.com/sign-in); the previous address is being retired. Your own deployment is not affected. For clients that connect to the demo:

| Client | What to do |
|---|---|
| Phone app using the default address | Install the 1.3.2 package, whose default is the new address. Without it, change the address to `https://fra.qihanglabs.com` under **Server** at the bottom of the sign-in screen (or under **Server** in Settings if you are signed in) |
| Phone or desktop app where you typed the old demo address yourself | Upgrading doesn't change an address you entered; set it to `https://fra.qihanglabs.com`. On desktop use **Change server** on the sign-in page; if you are signed in, quit the app completely, reopen it and change it on the "Can't reach the server right now" page |

Clients check for new versions through GitHub Releases, not the demo site.

**Check**: `https://<your-domain>/api/health/status` returns 200 with `version` `1.3.2`.

**Rolling back to 1.3.1**: there are no migrations between the two, so switching back to the old image is enough; see [Upgrading image deployments](#upgrading-image-deployments).

## Upgrading to 1.3.1

Upgrading from 1.3.0 has **no database migrations, and no environment variables or settings to change**: follow [Upgrading image deployments](#upgrading-image-deployments). Forks merge `v1.3.1` as described in [Upgrading a fork](#upgrading-a-fork) below. Coming from an older version, read [Upgrading to 1.3.0+](#upgrading-to-130) first.

The rules for managing permissions are stricter. **Superusers are not affected.** If you granted any of these permission codes to someone else, check what changes for them:

| Who is affected | What changes |
|---|---|
| Non-superusers with `sys:role:*` | They can only manage roles whose permissions don't exceed their own. They can't add themselves to a role or remove themselves from one, or edit, disable or delete a role they hold. They can only add or remove users inside their own data scope, and can't change a superuser's roles. If their own data is filtered, they can't create a role that skips data filtering or turn filtering off on one |
| Non-superusers with `sys:menu:add` / `sys:menu:edit` | They can't change a menu's permission code, status or parent, or create a menu with a permission code (that includes every button). Title, icon, order and the rest can still be edited |
| Non-superusers with `data:rule:*` / `data:scope:*` | They can't add, edit or delete data rules and data scopes, only view them |

The MCP tools that change roles and menus follow the same rules. When one of these changes is needed, ask a superuser to make it; for someone who manages certain roles regularly, a superuser can grant them the missing menus and data scopes. The full rules are in [Delegated administration](/en/features/rbac/#delegated-administration).

**Don't narrow someone's data by adding another role**: data rules from several roles are combined, so change the role they already have. See [Data permissions](/en/features/data-permissions/).

**Check**: `https://<your-domain>/api/health/status` returns 200 with `version` `1.3.1`.

**Rolling back to 1.3.0**: there are no migrations between the two, so switching back to the old image is enough; see [Upgrading image deployments](#upgrading-image-deployments).

## Upgrading to 1.3.0+

From 1.3.0 the system **no longer has a built-in chat assistant**; it exposes its capabilities over MCP to an external agent hub instead (see [MCP access](/en/features/ai-assistant/)). This section covers upgrading from 1.2.0 and applies to image deployments and forks alike. Coming from an older version, read [Upgrading to 1.1.1+](#upgrading-to-111) and the release notes of every version you skip first.

Chat is removed as a whole, with no new endpoint to run alongside it, so its internal endpoints get **no transition period**; that is an exception to the "Internal API" row of the promises above. The MCP endpoints and setting keys keep their old forms until 2.0 as usual.

### Do these first

Skip one of these and something stops working after the upgrade, or the server doesn't start. Check which ones apply to you:

| Who is affected | If you do nothing | What to do |
|---|---|---|
| You use AI in approvals (pre-review, form filling, one-sentence definitions) | These three features stop with "No model is configured yet" | Set `LLM_BASE_URL`, `LLM_API_KEY` and `LLM_MODEL`, see item 1 |
| Your `.env` has `AI_*` settings | Removed keys silently do nothing; renamed keys stop working in 2.0 | Follow the two tables in item 2 |
| Your own or a third-party plugin imports the chat code | `ImportError` while loading plugins, **the backend doesn't start** | Change the imports as in item 3 |

**1. The approval AI features read their model from `.env`.** They used the default model under "Model credentials". From 1.3.0 they read only these three settings, **with no fallback**:

```bash
LLM_BASE_URL='https://api.deepseek.com/v1'
LLM_API_KEY='<API key>'
LLM_MODEL='deepseek-chat'
```

Put them in `.env.server` (for a fork's dev environment, `apps/api/backend/.env`); api and the workers mount the same file. The URL is an OpenAI-compatible endpoint with `/v1`, and can point straight at the agent hub's model gateway. The old values are not copied over and their table is dropped: **note the base URL and model name before upgrading**. The UI only shows API keys masked, so get the key again from the provider's console. If you don't use AI in approvals you can leave these unset; nothing else is affected.

Optional: `LLM_TIMEOUT` (timeout of a **single** request, default 120 seconds) and `LLM_MAX_RETRIES` (retries before any output arrives, default 1). The outer wait of these three features is derived as (retries + 1) × the single-request timeout, capped per feature: form filling 290 seconds, one-sentence generation 145 seconds per round (two rounds fit nginx's 300 seconds), pre-review 240 seconds (the pre-review task has 300 seconds in total). Anything configured above the cap is not waited for. `LLM_VERIFY_SSL` (default `True`) and `LLM_USE_PROXY` (default `False`) rarely need changing.

**2. Some setting keys were removed, others renamed.** These were **removed outright** with no replacement. Left in `.env` they cause no error and do nothing:

| Removed key | What it did |
|---|---|
| `AI_AGENT_ENGINE` · `AI_MAX_TOOL_ROUNDS` · `AI_CHAT_RATE_PER_MINUTE` | Web chat's engine, tool rounds and rate limit |
| `AI_ENCRYPT_SECRET_KEY` | Encrypting model keys at rest. **You still need it to roll back to 1.2.0**, so keep it until you're sure you won't |
| `AI_CONFIRM_MUTATING_TOOLS` | Whether writes from web chat needed confirming. Writes started over MCP always needed the person's confirmation and still do |
| `AI_EXTERNAL_HTTP_TIMEOUT` · `AI_EXTERNAL_HTTP_USE_PROXY` | Outbound requests of the weather tool (removed) |

The MCP keys moved from `AI_*` to `MCP_*`. When a new key isn't set, its old key still applies, and a startup warning lists the old keys in use; it's worth renaming them during this upgrade:

| Old key (removed in 2.0) | New key |
|---|---|
| `AI_MCP_ENABLED` | `MCP_ENABLED` |
| `AI_MCP_RATE_PER_MINUTE` | `MCP_RATE_PER_MINUTE` |
| `AI_TOOL_DOMAINS` | `MCP_TOOL_DOMAINS` (the `weather` domain is gone) |
| `AI_WEB_BASE_URL` | `MCP_WEB_BASE_URL` |
| `AI_CONFIRM_TOKEN_EXPIRE_SECONDS` | `MCP_CONFIRM_TOKEN_EXPIRE_SECONDS` |
| `AI_CONFIRM_REDIS_PREFIX` | `MCP_CONFIRM_REDIS_PREFIX` |

**3. The chat code that plugins could import is gone, with no alias.** Search your plugins for `backend.plugin.ai` and use this table:

| Import | In 1.3.0 |
|---|---|
| `backend.plugin.ai.llm` | Removed. Call models from business code through `backend.common.llm`; configuration is in item 1 |
| `AiConversation` / `AiMessage` / `AiProvider` in `backend.plugin.ai.model` | Removed, and so are the tables |
| `AiMcpClient` in `backend.plugin.ai.model` | Removed; credentials are part of open apps now (`OpenApp` in `backend.plugin.open.model`, `mcp_*` columns) |
| `MessageRole` / `ProviderType` in `backend.plugin.ai.enums`, `AgentRuntimePort` in `backend.plugin.ai.core.ports` | Removed |
| Tool registration (`ai_tool`), the dispatcher, `RunContext` and the like in `backend.plugin.ai.core`, and `AiToolInvocation` | Still work, removed in 2.0; new code imports from `backend.plugin.mcp` |

### Web chat removed

The full-page chat under "AI assistant → Chat", the side drawer in the top bar and the "Model credentials" page were removed, along with the `/api/v1/ai/chat/stream`, `/api/v1/ai/conversations` and `/api/v1/ai/providers` endpoints. A migration drops the `ai_conversation`, `ai_message` and `ai_provider` tables and their menus and permission codes: **conversations and model keys in the database are gone after the upgrade**, so export anything you want to keep first. Downgrading doesn't bring them back; only the pre-upgrade backup does.

### MCP menus and credentials

- **Credentials moved into "Open platform → Applications".** Each external system is registered once: the same app can separately enable the **open API** (AK/SK signatures) and **MCP** (a token that acts for users), each switched on and off on its own. A migration turns every MCP credential that wasn't deleted into an app with only MCP enabled. **The token does not change and keeps working**; the credential ID (`mcp:<id>` in audit logs), the users it may act as, write permission, tool allowlist and rate limit move over as they are
- **Disabling, expiring or deleting an app applies to MCP too**; the IP allowlist applies to the open API only
- **Menus**: the "MCP credentials" page is gone; enabling, editing and revoking is under the "MCP" action on each row of "Applications". "Tool logs" is under the top-level "MCP access". The old addresses `/ai/mcp-client` and `/mcp/client` redirect to `/open/app`, and `/ai/tool-log` to `/mcp/tool-log`
- **No grants to add by hand**: `ai:mcp:*` became `mcp:client:*` and `ai:log:list` became `mcp:log:list`, and role grants follow. Roles that had the "MCP credentials" page get "Applications" automatically (they can manage MCP-only apps; touching the open API still needs `open:app:*`)
- **Addresses**: the gateway moved from `/api/v1/ai/mcp` to `/api/v1/mcp` and the management endpoints from `/api/v1/ai/...` to `/api/v1/mcp/...`; the old paths stay until 2.0. New code manages MCP on an app through `/api/v1/open-apps/{id}/mcp`
- **Confirming a write no longer needs a permission code**: opening the confirm link only needs a sign-in, and only the represented person can open it. Execution still re-checks their permissions

Systems that call MCP should also check three tool changes:

- `user_list` takes `dept_id` as a **string** (snowflake IDs exceed JavaScript's safe integer range, so a number may point at another department). Numbers are still accepted from old callers, but a hub written in JavaScript has already changed the value by the time it sends one
- Each `dept_list` node now returns only `id`, `code`, `name`, `parent_id`, `leader_id`, `leader_name`, `status`, `sort` and `children`; `menu_list` only `id`, `title`, `name`, `type`, `path`, `perms`, `status`, `parent_id` and `children`
- The `weather_query` tool is gone

### Desktop and phone

**Upgrade the server first, then the clients.** The desktop app bundles its front end, so mixing versions looks like this:

| Combination | What happens |
|---|---|
| Desktop 1.2 or older with a 1.3.0 server | Sign-in and the other pages work as before; the AI drawer is still there but can't send messages; "MCP credentials" and "Tool logs" are missing from the sidebar |
| Desktop 1.3.0 with a 1.2.0 server | **Not supported**: Applications, tool logs, clearing messages and others need endpoints the old server doesn't have |

Desktop 1.2.0 on Windows and Linux checks for updates **by itself**: within a few hours of the release it downloads the new version and installs it on the next quit. If your server stays on the old version for now, set `"autoUpdate": false` in `config.json` on the client machines first.

1.3.0 is the first release with an Android installer for the phone app. The installer in the Release connects to the demo site by default; with your own deployment, change the server address on the sign-in screen, and it must be `https://`. See [Desktop and mobile](/en/features/clients/). Apps you built yourself earlier never called the endpoints removed here.

### Other changes

- **File statistics**: `GET /api/v1/sys/files/statistics` needs the `sys:file:list` permission. The file manager page is unaffected; accounts that call the endpoint directly without it get a 403
- **Data rules**: the metadata endpoints used while editing rules need `data:rule:list`, which roles with the data rules page already have
- **Passwords**: in production a new password needs at least 8 characters (a smaller value in system config counts as 8), can't exceed 72 bytes in UTF-8 and can't equal the current one. Existing passwords keep working
- **Port setting**: the old form with the address inside the port, `FBA_WEB_PORT=127.0.0.1:8080` in `.env`, still works, but `prod.sh` asks you to split it into `FBA_WEB_BIND=127.0.0.1` and `FBA_WEB_PORT=8080`; the next minor version drops it
- **Image names**: the old `fba-api` / `fba-web` images are no longer updated. Deployments already on `fra-*` are unaffected; if your compose file still has the old names, `prod.sh` stops and asks you to run `sync` first
- **No new containers, and the default port is the same**

These are new and optional; leave them unset and nothing changes:

| Feature | Settings |
|---|---|
| Passkey sign-in | `PASSKEY_RP_ID` and `PASSKEY_ORIGINS`, **both together**; in production the backend refuses to start with only one of them or with a non-https origin |
| Company account (OIDC) sign-in | `OAUTH2_OIDC_ISSUER`, `OAUTH2_OIDC_CLIENT_ID`, `OAUTH2_OIDC_CLIENT_SECRET`, plus `OAUTH2_OIDC_REDIRECT_URI` (defaults to a local address; set your own in production) |
| MCP delegation JWT | `MCP_DELEGATION_ISSUERS`, `MCP_DELEGATION_AUDIENCE`, `MCP_DELEGATION_MAX_TTL_SECONDS`. `sub` maps to a username in this system, so **reconcile the accounts on both sides by hand before turning it on**: two people with the same name means the wrong one is represented, and this side can't tell. See [two kinds of credential](/en/features/ai-assistant/#two-kinds-of-credential) |
| External review engine | `WORKFLOW_AI_REVIEW_ENGINE` (default `llm`, the model configured in this system) |

### Database migrations

There are 7, run in order by `bash prod.sh up`; all three databases use the same files:

| Migration | What it does | Downgrade |
|---|---|---|
| `aw000000m2mparentidx` | Adds an index to each of four link tables (user roles, role menus, role data scopes, data rules) | Clean |
| `av000000userpasskey` | Creates the passkey table | Drops it; added passkeys are lost |
| `ax000000mcpmenu` | Renames permission codes, moves menus; makes the conversation column of the tool audit nullable and updates existing rows | Restored |
| `ay000000mcppaths` | Changes two menu paths | Restored |
| `az000000dropaichat` | **Deletes data**: drops the three chat tables, their menus and grants | Recreates empty tables and menus only; data and role grants don't come back |
| `ba000000mcpintoopen` | **Moves data**: MCP credentials into open apps, then drops `ai_mcp_client` | Credentials move back |
| `bb000000mcpdirgrant` | Grants the "MCP access" directory to roles that have a page under it, such as "Tool logs" | Does nothing |

Creating indexes and altering tables briefly blocks writes to those tables, and `ax000000mcpmenu` takes longer with a large tool audit, so upgrade at a quiet time. If the database has MCP credentials but the open platform plugin was uninstalled, `ba000000mcpintoopen` stops with an error; reinstall the plugin and run it again.

The upgrade path was tested: on 2026-12-24, databases created by v1.2.0 on PostgreSQL and SQL Server 2019 (both with snowflake IDs) were upgraded to this version. All 7 migrations passed with zero structural differences from the models, and existing MCP tokens kept working. The upgrade from 1.2.0 has not been tested on MySQL, so try it on a test database first.

### Upgrade steps

For image deployments, on the server next to `docker-compose.prod.yml`:

```bash
# 1. Back up the database and keep a copy of .env.server; note the old commit shown by status for a rollback
bash prod.sh status
# 2. Update the deploy script and the compose file
curl -fsSL https://raw.githubusercontent.com/yile2020/fastapi-react-admin/main/deploy/prod.sh -o prod.sh
bash prod.sh sync
# 3. Edit .env.server as described in "Do these first"
# 4. Pull images, run migrations, start
bash prod.sh pull
bash prod.sh up
```

**Check**: `https://<your-domain>/api/health/status` returns 200 with `version` `1.3.0`; after signing in, "MCP access" and "Open platform → Applications" open; if you use AI in approvals, start one approval with AI pre-review. Forks merge `v1.3.0` as described in [Upgrading a fork](#upgrading-a-fork).

### Back to 1.2.0

Follow [Rolling back](#rolling-back) above. The migration head of 1.2.0 is `au000000aiproxydefault`; when you switch to the old image, put the pre-upgrade `.env.server` back too.

:::danger
**Only the database backup takes you fully back to where you were.** With a downgrade alone, 1.2.0 starts, sign-in works and MCP tokens still work (tested), but conversations, model keys and role grants on the "AI assistant" pages don't come back and have to be set up again. Passkeys added after the upgrade are lost too.
:::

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

- Desktop: download the new installer from [Releases](https://github.com/yile2020/fastapi-react-admin/releases) and install over the old one. From 1.2.0 the Windows and Linux builds check for updates on a schedule and install on the next quit; on macOS download by hand — see [Desktop and mobile](/en/features/clients/)
- Mobile: from 1.3.0, download the Android installer from Releases and install over the old app, or check for updates in the app; if you distribute your own build, rebuild it

Old clients call the new backend with their old frontend, which is why internal API removals keep a one-minor-version overlap.

## Checklist before upgrading

- [ ] Read the "Upgrade" section of the target release (and of every release you skip)
- [ ] Back up the database
- [ ] Know whether this version has migrations or config changes; upgrading from 1.1.0, read [that section](#upgrading-to-111) above first; upgrading to 1.3.0, export any chat history you want to keep, note your model URLs and names and check your own plugins first (see [that section](#upgrading-to-130))
- [ ] Upgrade a test environment first and smoke-test it (sign in, a few core pages, one approval)
- [ ] Have the rollback image tag ready (`sha-<old commit>`)
- [ ] After upgrading production, check that `/api/health/status` returns 200
