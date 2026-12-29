# ⚠️ 同 apps/api/Dockerfile.prod：不写 `# syntax=`，避免每次构建都要够得着 docker.io。
#
# 前端生产镜像。**构建上下文是仓库根**，不是 apps/web：
#
#     docker build -f apps/web/Dockerfile -t fra-web .
#
# 🔴 **不能用 `pnpm deploy` 把依赖拍平。** 两个原因，任一都足够：
#   1. `packages/{ui,platform,i18n}` 是**源码包** —— 没有 build 脚本，
#      `exports` 直接指向 `src/*.ts(x)`，没有可发布的产物可供 deploy 收集
#   2. `apps/web/vite.config.ts` 的 alias 写死了
#      `path.resolve(import.meta.dirname, "../../packages/platform/src")` 这类**相对路径**，
#      deploy 会把依赖拍进 `bundle/node_modules`，那个相对布局就没了，构建直接找不到模块
# 所以保留 workspace 的原始目录结构，整仓 COPY。代价只是构建阶段镜像大一点，
# 多阶段之后丢弃，运行镜像里只有 dist + nginx。

# 钉 digest 的理由见 apps/api/Dockerfile.prod 顶部（issue #66）：
# 标签给人读，digest 是真相；升级时两者一起换，一次显式提交。
# 🔴 大版本跟 `.nvmrc` / CI 的 `node-version` 走（现在是 22），别单独升：Node 25 起不再自带 corepack，
# 下一行 `corepack: not found`（exit 127）。Dependabot 升过一次 25，PR 里 GHCR job 是 skipped，
# 合进 main 后镜像构建连红了好几天（2026-12-04 → 12-10）。`.github/dependabot.yml` 已挡住 node 的大版本
FROM node:22-bookworm-slim@sha256:83f487e0a63425e5b4d146fb5e5be574bcbe1b7b843d3ebafdd95eaf7767a7e5 AS builder
RUN corepack enable && corepack prepare pnpm@11.21.0 --activate
WORKDIR /repo

# 先只拷清单，命中 pnpm store 缓存
COPY pnpm-workspace.yaml pnpm-lock.yaml package.json turbo.json tsconfig.json ./
# pnpm 要按补丁文件的内容算依赖版本，缺了直接装不上（即使补的包 web 用不到）
COPY patches patches
COPY apps/web/package.json      apps/web/
COPY apps/docs/package.json     apps/docs/
COPY apps/mobile/package.json   apps/mobile/
COPY apps/miniprogram/package.json apps/miniprogram/
COPY apps/api/package.json      apps/api/
COPY apps/worker/package.json   apps/worker/
COPY apps/desktop/package.json  apps/desktop/
COPY packages/ui/package.json       packages/ui/
COPY packages/platform/package.json packages/platform/
COPY packages/i18n/package.json     packages/i18n/
# 🔴 `packages/platform` 依赖 `@admin/api`（workspace:*），漏拷这份清单，`--filter web...` 的裁剪范围里就没有它，
# 它自己的依赖（openapi-fetch / openapi-typescript-helpers）一个都不装（#233）。之前能构建过（推断，没在真镜像里验）是因为 web 只走到它不需要
# 运行时依赖的那几个导出 —— 哪天多 import 一个就当场炸，和根 CLAUDE.md「scoped install 才暴露」同一类
COPY packages/api/package.json      packages/api/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    pnpm config set store-dir /pnpm/store \
 && pnpm install --frozen-lockfile --filter web... --filter @admin/miniprogram... --filter @admin/mobile... --filter .

COPY . .

# 🔴 空串 = 同源相对路径，这是「一次构建、多环境复用」的唯一办法。
# `packages/platform/src/api-client/client.ts` 的
# `API_BASE = import.meta.env?.VITE_API_BASE ?? 'http://127.0.0.1:8088'`
# 是**构建期**写死的，socket.io 地址和富文本图片的绝对 URL 都拼它 ——
# 用默认值构建出来的产物只能连本机。
# `??` 是 nullish 合并，空串会被保留（写 `||` 就会退回默认值，别改）。
ARG VITE_API_BASE=""
# 提交号：`vite.config.ts` 读环境变量 `GIT_SHA`，写进 `version.json` 的 `commit` 和「关于」弹窗（#378）。
# 这里没有 .git（`.dockerignore` 挡掉了），不传就是 `commit: null`。CI 传 `github.sha`
ARG GIT_SHA=""
RUN --mount=type=cache,id=pnpm,target=/pnpm/store \
    printf 'VITE_API_BASE=%s\n' "$VITE_API_BASE" > apps/web/.env.production \
 && GIT_SHA="$GIT_SHA" pnpm --filter web build

FROM nginx:1.31-alpine@sha256:7fc0fb4af7bf006aeb31aea88069976060f8f0a0a86b667126742cc17f4e31ae AS runtime
ENV TZ=Asia/Shanghai
COPY --from=builder /repo/apps/web/dist /usr/share/nginx/html
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=3s --retries=3 \
    CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
