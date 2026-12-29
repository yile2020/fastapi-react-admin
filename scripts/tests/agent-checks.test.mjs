import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"

const agents = new URL("../../.agents/", import.meta.url)
const example = fileURLToPath(
  new URL("examples/check-released-migrations.mjs", agents)
)
const versions = "apps/api/backend/alembic/versions"

function fixture(t, shallow = false) {
  const root = mkdtempSync(path.join(tmpdir(), "fra-checks-"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const env = {
    ...process.env,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: path.join(root, "gitconfig"),
    GIT_AUTHOR_NAME: "Review",
    GIT_AUTHOR_EMAIL: "review@example.invalid",
    GIT_COMMITTER_NAME: "Review",
    GIT_COMMITTER_EMAIL: "review@example.invalid",
  }
  const gitIn =
    (cwd) =>
    (...args) =>
      execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim()
  const upstream = path.join(root, "upstream")
  const cwd = path.join(root, "pr")
  const origin = gitIn(upstream)
  const git = gitIn(cwd)
  mkdirSync(path.join(upstream, versions), { recursive: true })
  origin("init", "-q", "--initial-branch=main")
  for (const name of ["重加", "edit", "delete", "rename"]) {
    writeFileSync(path.join(upstream, versions, name + ".py"), name)
  }
  origin("add", ".")
  origin("commit", "-qm", "v1")
  origin("tag", "-a", "v1.0.0", "-m", "first release")
  writeFileSync(path.join(upstream, versions, "draft.py"), "draft")
  origin("add", ".")
  origin("commit", "-qm", "unreleased draft")
  origin("rm", "-q", versions + "/重加.py", versions + "/draft.py")
  origin("commit", "-qm", "v2")
  origin("tag", "v2.0.0")
  const url = pathToFileURL(upstream).href
  origin("clone", "-q", ...(shallow ? ["--depth=1"] : []), url, cwd)
  const base = git("rev-parse", "HEAD")
  const write = (name) =>
    writeFileSync(path.join(cwd, versions, name + ".py"), "new")
  write("new")
  const run = (remote = url, from = base) => {
    git("add", ".")
    git("commit", "-qm", "PR")
    return spawnSync(
      process.execPath,
      [example, from, git("rev-parse", "HEAD"), remote],
      {
        cwd,
        env,
        encoding: "utf8",
      }
    )
  }
  return { git, origin, run, write, root }
}

test("v1 有、v2 已删、PR 重加，连同修改、删除和改名的旧路径都报出", (t) => {
  const { git, run, write } = fixture(t)
  write("重加")
  write("edit")
  git("rm", "-q", versions + "/delete.py")
  git("mv", versions + "/rename.py", versions + "/renamed.py")
  const r = run()
  assert.equal(r.status, 1, r.stderr)
  for (const name of ["重加", "edit", "delete", "rename"]) {
    assert.ok(
      r.stdout.includes(`已发布 refs/tags/v1.0.0 ${versions}/${name}.py\n`),
      r.stdout
    )
  }
  assert.match(r.stdout, /2 个发布树均未命中 .*\/new\.py/)
})

test("只新增未发布迁移可通过，本地缺标签但能读上游对象也会检查该树", (t) => {
  const { origin, run, git } = fixture(t)
  origin("tag", "v2.0.1")
  const r = run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /3 个发布树均未命中 .*\/new\.py/)
  assert.equal(git("tag", "-l", "v2.0.1"), "")
})

test("曾在祖先提交中存在但发布前已删的迁移不误拦", (t) => {
  const { write, run } = fixture(t)
  write("draft")
  const r = run()
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /2 个发布树均未命中 .*\/draft\.py/)
})

function unknown(r, reason) {
  assert.equal(r.status, 2, r.stdout + r.stderr)
  assert.match(r.stderr, /无法判定/)
  assert.match(r.stderr, reason)
  assert.equal(r.stdout, "")
}

test("浅克隆不放行", (t) => {
  unknown(fixture(t, true).run(), /浅克隆/)
})

test("缺少 PR 基线不放行", (t) => {
  unknown(fixture(t).run(undefined, "a".repeat(40)), /git diff/)
})

test("标签可列出但缺历史对象时不放行", (t) => {
  const { origin, run } = fixture(t)
  origin("commit", "-qm", "later", "--allow-empty")
  origin("tag", "v3.0.0")
  unknown(run(), /无法读取发布树 refs\/tags\/v3\.0\.0/)
})

test("标签冲突不放行且不改本地标签", (t) => {
  const { origin, git, run } = fixture(t)
  origin("tag", "v2.0.1")
  git("tag", "v2.0.1", "HEAD~1")
  const before = git("show-ref", "--tags")
  unknown(run(), /标签冲突.*v2\.0\.1/)
  assert.equal(git("show-ref", "--tags"), before)
})

test("上游没有标签或不可访问时不放行", (t) => {
  const { git, root, run } = fixture(t)
  const empty = path.join(root, "empty.git")
  git("init", "-q", "--bare", empty)
  unknown(run(empty), /没有版本标签/)
  const other = fixture(t)
  unknown(other.run(path.join(other.root, "missing.git")), /ls-remote/)
})

// 本地模拟单文件 PR。只解析当前 frontmatter 的双引号列表，不模拟线上评审。
function matches(check, file) {
  const text = readFileSync(new URL(`checks/${check}.md`, agents), "utf8")
  return matchesFrontmatter(text, file)
}

function matchesFrontmatter(text, file) {
  const [, files] = /^---\nfiles:\n([\s\S]+?)\n---\n/.exec(
    text.replace(/\r\n/g, "\n")
  )
  const patterns = files
    .split("\n")
    .map((line) => JSON.parse(line.replace(/^  - /, "")))
  const match = (pattern) => path.posix.matchesGlob(file, pattern)
  return (
    patterns.some((p) => !p.startsWith("!") && match(p)) &&
    !patterns.some((p) => p.startsWith("!") && match(p.slice(1)))
  )
}

test("CRLF 换行的规则仍能解析包含和排除路径", () => {
  const text = '---\r\nfiles:\r\n  - "plugin/**"\r\n  - "!**/tests/**"\r\n---\r\n'
  assert.ok(matchesFrontmatter(text, "plugin/mcp/plugin.toml"))
  assert.equal(matchesFrontmatter(text, "plugin/tests/plugin.toml"), false)
})

test("迁移规则覆盖版本文件和 helper", () => {
  assert.ok(matches("migration-three-dialects", versions + "/重加.py"))
  assert.ok(
    matches(
      "migration-three-dialects",
      "apps/api/backend/utils/data_migration.py"
    )
  )
})

test("单改 MCP、另一个插件或新增插件清单都触发公共契约，无关文件不触发", () => {
  const trigger = (file) =>
    matches("public-contract-compat", "apps/api/backend/plugin/" + file)
  for (const plugin of ["mcp", "workflow", "open", "future"]) {
    assert.ok(trigger(plugin + "/plugin.toml"), plugin)
  }
  for (const file of [
    "mcp/README.md",
    "mcp/sub/plugin.toml",
    "open/sdk/tests/client.js",
  ]) {
    assert.equal(trigger(file), false, file)
  }
})
