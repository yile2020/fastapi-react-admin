/**
 * 「两种写法、同一段交错」对比图（DiagramInterleave.astro）的文字，中英文各一份。
 * 放在这里的原因同 request-flow.ts：跨多行的 props 会漏进导出给 AI 读的 `.md`。
 *
 * 🔴 每张图都对着代码画。改了那段代码回来改这里 —— 图和代码对不上没有任何检查会红。
 */
export const interleave = {
  /**
   * plugin/open/service/webhook_delivery.py 的 deliver_pending_single_flight：
   * 每一轮先 `set(RERUN_KEY)` 再 `lock.acquire(blocking=False)`；抢到就 `delete(RERUN_KEY)`；
   * 跑完 `_release_and_take_rerun` 先放锁、再 `delete(RERUN_KEY)`，删到了就再来一轮（最多 MAX_RERUNS = 3）。
   * 左边那种「抢锁失败后再登记」是函数 docstring 里写的反例，代码里没有
   */
  singleFlight: {
    zh: {
      lanes: { a: 'A · 正在跑的一轮', b: 'B · 撞上锁的那次' },
      cases: [
        {
          tone: 'bad' as const,
          title: '先抢锁，失败了再登记',
          steps: [
            { who: 'b' as const, text: '① 抢锁', note: '失败：A 还持着锁' },
            { who: 'a' as const, text: '② 跑完，放锁' },
            { who: 'a' as const, text: '③ 查登记', note: '没有 → 结束' },
            { who: 'b' as const, text: '④ 登记「要补跑」', note: '已经没人会看了', tone: 'bad' as const },
          ],
          outcome: '这次投递丢了：刚写的事件要等下一轮定时投递',
        },
        {
          tone: 'good' as const,
          title: '先登记，再抢锁（实际写法）',
          steps: [
            { who: 'b' as const, text: '① 登记「要补跑」' },
            { who: 'b' as const, text: '② 抢锁', note: '失败 → 返回，登记留着' },
            { who: 'a' as const, text: '③ 跑完，放锁' },
            { who: 'a' as const, text: '④ 取走登记', note: '有 → 再跑一轮', tone: 'ok' as const },
          ],
          outcome: '刚写的事件在补跑的这一轮就发出去',
        },
      ],
      caption: '另一种交错：B 登记时 A 已经放锁 —— B 自己就抢得到锁、自己跑。两种都不丢，最坏是多跑一轮',
    },
    en: {
      lanes: { a: 'A · the running round', b: 'B · the call that hit the lock' },
      cases: [
        {
          tone: 'bad' as const,
          title: 'Lock first, record after failing',
          steps: [
            { who: 'b' as const, text: '① Try the lock', note: 'Fails: A still holds it' },
            { who: 'a' as const, text: '② Finish, release' },
            { who: 'a' as const, text: '③ Check for a rerun', note: 'None → stop' },
            { who: 'b' as const, text: '④ Record a rerun', note: 'Nobody will read it', tone: 'bad' as const },
          ],
          outcome: 'This delivery is lost: the new event waits for the next scheduled round',
        },
        {
          tone: 'good' as const,
          title: 'Record first, then lock (the actual code)',
          steps: [
            { who: 'b' as const, text: '① Record a rerun' },
            { who: 'b' as const, text: '② Try the lock', note: 'Fails → return, the record stays' },
            { who: 'a' as const, text: '③ Finish, release' },
            { who: 'a' as const, text: '④ Take the record', note: 'Found → run once more', tone: 'ok' as const },
          ],
          outcome: 'The new event goes out in that extra round',
        },
      ],
      caption: 'The other interleaving: if A has already released when B records, B gets the lock and runs itself. Neither loses the call; the worst case is one extra round',
    },
  },
}
