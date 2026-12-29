// migration-three-dialects 第 1 条的只读样例。仅从可信上游列出标签，不写本地引用。
import { execFileSync } from "node:child_process"

const versions = "apps/api/backend/alembic/versions"

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_NO_LAZY_FETCH: "1",
      GIT_NO_REPLACE_OBJECTS: "1",
      GIT_TERMINAL_PROMPT: "0",
    },
  })
}

function tags(output) {
  const refs = new Map()
  for (const line of output.trim().split("\n")) {
    const [oid, ref] = line.split("\t")
    if (ref?.startsWith("refs/tags/v")) refs.set(ref, oid)
  }
  return refs
}

function check(base, head, upstream) {
  if (!upstream || ![base, head].every((sha) => /^[a-f0-9]{40}$/.test(sha))) {
    throw new Error("请提供 base、head 完整 SHA 和发布仓库 URL")
  }
  if (git("rev-parse", "--is-shallow-repository").trim() !== "false") {
    throw new Error("浅克隆，缺少完整历史")
  }
  const changed = git(
    "diff",
    "--no-renames",
    "--name-only",
    "-z",
    `${base}...${head}`,
    "--",
    `:(top,glob)${versions}/*.py`
  )
    .split("\0")
    .filter(Boolean)
  if (!changed.length) return

  const remote = tags(
    git("ls-remote", "--refs", "--tags", "--", upstream, "refs/tags/v*")
  )
  if (!remote.size) throw new Error("上游没有版本标签")
  const local = tags(
    git("for-each-ref", "--format=%(objectname)%09%(refname)", "refs/tags")
  )
  for (const [ref, oid] of local) {
    if (remote.get(ref) !== oid) throw new Error(`标签冲突或上游缺失：${ref}`)
  }

  const released = new Map()
  for (const [ref, oid] of remote) {
    // 用远端标签对象 ID 解析附注标签；缺对象时 ls-tree 失败，不能当成空树。
    let paths
    try {
      paths = git(
        "ls-tree",
        "-rz",
        "--name-only",
        `${oid}^{commit}`,
        "--",
        versions
      )
    } catch {
      throw new Error(`无法读取发布树 ${ref}（${oid}），请检查历史对象是否完整`)
    }
    const tree = new Set(paths.split("\0"))
    for (const file of changed) {
      if (tree.has(file) && !released.has(file)) released.set(file, ref)
    }
  }
  for (const file of changed) {
    if (released.has(file)) {
      console.log(`已发布 ${released.get(file)} ${file}`)
      process.exitCode = 1
    } else {
      console.log(`${remote.size} 个发布树均未命中 ${file}`)
    }
  }
}

try {
  check(...process.argv.slice(2))
} catch (error) {
  console.error("无法判定：", error.message)
  process.exitCode = 2
}
