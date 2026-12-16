import { expect, test } from "../fixtures/base"
import { uniqueCode } from "../utils/ids"

/**
 * 消息通知中心（铃铛 + 未读红点）。
 *
 * 这一整块此前没有任何 E2E。它的两条硬约束都写在
 * `pages/notification/AGENTS.md` 里，而**两条的失败方式都是静默的**：
 *
 * 1. **红点必须能靠 REST 拿到正确值，不能只靠 socket。** 只靠推送的话，
 *    断线期间到达的通知在红点上**永远看不见**，界面上没有任何异常
 *    ——`use-presence.ts` 的哲学就是「连不上不报错、不影响业务」。
 * 2. **未读数取数失败时角标要显示 `!`**，不能什么都不显示 —— 后者和
 *    「一条未读都没有」长得一模一样（硬纪律 9）。
 *
 * 第一条的测法是**时序**上的：通知在页面存在之前就发出去了，那一刻的 socket
 * 事件根本没有接收方，所以页面加载后能看到正确的未读数，只可能来自 REST。
 * 不需要真的去断网。
 */

type Me = { id: string }

test.describe("消息通知中心", () => {
  // 🔴 **必须 serial。** `playwright.config.ts` 是 `fullyParallel: true`，同一个文件里的
  // 用例会被分到不同 worker 并行跑；而这三条断言的是 admin 的**未读数**——一个
  // 全局单值。并行时第三条造的 2 条通知会把第一条的 `toHaveText("1")` 顶成 "3"。
  //
  // ⚠️ 本地跑不出来：非 CI 时 `workers: 1`，顺序执行天然没有这个问题，
  // 只有 CI 上才会红（同 `data-permission.spec.ts` 那条 serial 的理由）。
  test.describe.configure({ mode: "serial" })

  // admin 在 fba_test 里是共用账号，未读数是全局状态：每条测试开头先 read-all
  // 清零，结束时也清一次，把这条测试对别人的影响收干净。
  test.beforeEach(async ({ api }) => {
    await api.put("/api/v1/sys/notifications/read-all")
  })

  test.afterEach(async ({ api }) => {
    await api.put("/api/v1/sys/notifications/read-all")
  })

  test("🔴 通知在页面加载之前就发出去了，红点照样是对的（走 REST，不是靠推送）", async ({
    authedPage: page,
    api,
  }) => {
    const me = (await api.get("/api/v1/sys/users/me")) as Me
    const title = `E2E通知-${uniqueCode("N")}`

    // 页面还不存在的时候就发 —— 这一刻的 socket 事件没有任何接收方
    await api.post("/api/v1/sys/notifications/send", {
      title,
      content: "端到端测试用，读完即焚",
      category: 0,
      link: null,
      recipient_ids: [me.id],
    })

    await page.goto("/dashboard")
    // 未读数只可能来自登录后那一次 unread-count 请求
    await expect(page.getByTestId("notification-badge")).toHaveText("1")

    await page.getByTestId("notification-bell").click()
    await expect(page.getByTestId("notification-panel")).toBeVisible()
    // 按文本挑，不按顺序 —— 下拉里混着已读的历史通知，顺序不是这条测试要断言的东西
    await expect(page.getByTestId("notification-item").filter({ hasText: title })).toBeVisible()

    // 全部已读 → 红点消失（角标只在 total > 0 时渲染）
    await page.getByTestId("notification-mark-all").click()
    await expect(page.getByTestId("notification-badge")).toBeHidden()
  })

  test("🔴 未读数接口挂了要显示 `!`，不能悄悄不显示红点", async ({ authedPage: page }) => {
    // 只拦未读数这一个端点：通知列表、侧边栏菜单等等都要正常，
    // 否则分不清 `!` 是哪个请求失败带出来的
    await page.route(/\/api\/v1\/sys\/notifications\/unread-count/, (route) =>
      route.fulfill({ status: 502, contentType: "application/json", body: '{"msg":"boom"}' })
    )

    await page.goto("/dashboard")

    // 「什么都不显示」和「一条未读都没有」长得一模一样 —— 所以失败必须是
    // 一个**可见的**状态，而不是缺失状态（硬纪律 9）
    await expect(page.getByTestId("notification-badge-error")).toBeVisible()
    await expect(page.getByTestId("notification-badge")).toBeHidden()
  })

  test("列表页的「全部标为已读」跟红点是同一份真值", async ({ authedPage: page, api }) => {
    const me = (await api.get("/api/v1/sys/users/me")) as Me
    for (let i = 0; i < 2; i++) {
      await api.post("/api/v1/sys/notifications/send", {
        title: `E2E通知-${uniqueCode("N")}-${i}`,
        content: "端到端测试用",
        category: 1,
        link: null,
        recipient_ids: [me.id],
      })
    }

    await page.goto("/notification")
    // ⚠️ 这里不断言红点是 "2"。**公告也算进 admin 的未读数**，而 `notify-bot.spec.ts` /
    // `notice-*.spec.ts` 在别的 worker 里会发全员公告 —— 上面的 serial 只管得住本文件。
    // #455 那次 CI 就是 beforeEach 清零之后、断言之前，群机器人那条用例发了一条公告，
    // 红点成了 "3"。这条守的是「列表页标完，外壳里的红点跟着消失」；
    // 未读数本身对不对是第一条用例的事
    await expect(page.getByTestId("notification-badge")).toBeVisible()
    await expect(page.getByTestId("notification-list")).toBeVisible()

    // 列表页那个按钮走二次确认（一次点掉所有未读，不可撤销）
    await page.getByTestId("notification-mark-all-page").click()
    await expect(page.getByTestId("confirm-dialog")).toBeVisible()
    await page.getByTestId("confirm-ok").click()

    // 页面上的操作要让外壳里的红点跟着变 —— 两处读的是同一个 query，
    // 少了失效就会出现「列表全是已读、红点还挂着 2」这种自相矛盾的界面
    await expect(page.getByTestId("notification-badge")).toBeHidden()
  })

  // ─── 删除（#449）：只删点名发给我本人的 ────────────────────────────────────────

  /** 按标题从接口拿这一行的 ID（列表页的 testid 都带 ID） */
  async function idOf(api: { get: (p: string) => Promise<unknown> }, title: string): Promise<string> {
    const page = (await api.get(
      `/api/v1/sys/notifications?page=1&size=5&title=${encodeURIComponent(title)}`
    )) as { items: { id: string }[] }
    expect(page.items).toHaveLength(1)
    return page.items[0]!.id
  }

  test("🔴 消息中心删除一条：不默认选中；打开即已读；公告（全员共用的一行）没有删除按钮", async ({
    authedPage: page,
    api,
  }) => {
    const me = (await api.get("/api/v1/sys/users/me")) as Me
    const tag = uniqueCode("D")
    const mine = `E2E删除-${tag}-我的`
    const everyone = `E2E删除-${tag}-公告`
    await api.post("/api/v1/sys/notifications/send", {
      title: mine, content: "端到端测试用", category: 0, link: null, recipient_ids: [me.id],
    })
    // 公告：收件箱里是全员共用的一行，删了就是所有人一起看不到 —— 后端不让删，前端也不该给入口。
    // 🔴 用公告不用「手动全员发」：全员发的那一行谁都删不掉，每跑一次就在 fba_test 里永久多一条（#451 评审）；
    // 公告删掉时会把收件箱那一行一起撤回（`retract_by_source`），结尾删公告就收干净了
    const notice = (await api.post("/api/v1/sys/notices", {
      title: everyone, type: 1, status: 1, content: "<p>端到端测试用</p>",
    })) as { id: string }
    try {
      await deleteFlow()
    } finally {
      await api.del("/api/v1/sys/notices", { pks: [notice.id] })
    }

    async function deleteFlow() {
      const mineId = await idOf(api, mine)
      const everyoneId = await idOf(api, everyone)

      await page.goto(`/notification?title=${encodeURIComponent(`E2E删除-${tag}`)}`)
      const scope = page.locator('[data-tab="/_auth/notification"]')
      await expect(page.getByTestId("notification-badge")).toHaveText("2")
      await expect(scope.getByTestId(`open-notification-${everyoneId}`)).toBeVisible()
      // 🔴 不默认选中第一条（#507）：打开普通消息就标已读，默认选中 = 一进页面就静默标掉一条
      await expect(scope.getByTestId("notification-detail-empty")).toBeVisible()
      await expect(page.getByTestId("notification-badge")).toHaveText("2")

      // 不能删的行（全员共用的公告）：阅读区里没有删除按钮
      await scope.getByTestId(`open-notification-${everyoneId}`).click()
      await expect(scope.getByTestId("notice-reader").getByTestId("notice-reader-title")).toHaveText(everyone)
      await expect(scope.getByTestId(`notification-delete-${everyoneId}`)).toHaveCount(0)

      // 自己的那条：打开 = 已读（红点归零），阅读区里能删
      await scope.getByTestId(`open-notification-${mineId}`).click()
      await expect(scope.getByTestId("notification-detail-title")).toHaveText(mine)
      await expect(page).toHaveURL(new RegExp(`[?&]msg=${mineId}(&|$)`))
      await expect(page.getByTestId("notification-badge")).toBeHidden()
      await scope.getByTestId(`notification-delete-${mineId}`).click()
      await expect(page.getByTestId("confirm-dialog")).toBeVisible()
      await page.getByTestId("confirm-ok").click()

      await expect(scope.getByTestId(`open-notification-${mineId}`)).toBeHidden()
      await expect(scope.getByTestId(`open-notification-${everyoneId}`)).toBeVisible()
      // 删的就是正在读的那条：阅读区回到空态、`msg` 从地址栏拿掉
      await expect(scope.getByTestId("notification-detail-empty")).toBeVisible()
      await expect(page).not.toHaveURL(/msg=/)
    }
  })

  test("铃铛里悬停删除发给我的那条，红点跟着消失", async ({ authedPage: page, api }) => {
    const me = (await api.get("/api/v1/sys/users/me")) as Me
    const title = `E2E铃铛删除-${uniqueCode("D")}`
    await api.post("/api/v1/sys/notifications/send", {
      title, content: "端到端测试用", category: 0, link: null, recipient_ids: [me.id],
    })

    await page.goto("/dashboard")
    await expect(page.getByTestId("notification-badge")).toHaveText("1")
    await page.getByTestId("notification-bell").click()
    const item = page.locator("li").filter({ has: page.getByTestId("notification-item").filter({ hasText: title }) })
    // 🔴 没悬停时按钮透明，而且必须点不到：只有 `opacity-0` 的话，触屏上点那一行右上角就直接删了（#451 评审）
    await expect(item.getByTestId("notification-item-delete")).toHaveCSS("pointer-events", "none")
    await item.hover()
    await item.getByTestId("notification-item-delete").click()

    await expect(page.getByTestId("notification-item").filter({ hasText: title })).toBeHidden()
    await expect(page.getByTestId("notification-badge")).toBeHidden()
  })
})
