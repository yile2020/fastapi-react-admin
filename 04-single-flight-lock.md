# 单飞锁不只是一句 SET NX：一个 Webhook 投递任务里，被挡下的那一次去哪了

先说现场。

后台有一个 Webhook 投递任务：把到点的推送签好名、POST 给对方。它由两样东西触发：

- Celery beat **每 15 秒**派一次，兜底；
- 业务写了新事件、事务一提交，**立刻再踢一次**，让对方尽快收到。

前不久这个任务加了一道「每轮最多跑 60 秒」的预算（不然一个死端点能把 worker 占半小时）。预算一加，问题就冒出来了：**一轮能跑 60 秒，触发却是每 15 秒一次、再加上随时的踢**，好几轮经常同时在跑。

这篇讲我怎么给它加单飞锁，以及一个「只会写 SET NX」的版本会在哪几个地方静默地坏。每一条都能在源码或测试里找到出处。

---

## 一、同时跑几轮，到底坏在哪

第一反应是「会不会重复投递」。不会：每一行发之前要先在数据库里**抢占**，判据是那条 UPDATE 的行数，两个 worker 抢同一行，只有一个拿得到。

```python
# crud_webhook.py：抢占一行，rowcount 是 1 才算抢到（ready = 待发，或失败且到了重试时间）
result = await db.execute(
    update(OpenWebhookDelivery)
    .where(OpenWebhookDelivery.id == pk, ready)
    .values(status=WebhookDeliveryStatus.sending.value, updated_time=now)
)
return (result.rowcount or 0) == 1
```

真正坏的是另一件事。每一轮都会记一份「本轮哪个端点已经失败 2 次，跳过它」，这份记录是**这一轮自己的局部变量**，别的轮看不见。

假设有个死端点，每次都要等满 15 秒超时：

| 同时在跑的轮数 | 这个端点在 60 秒里挨的超时 |
|---|---|
| 1 | 2 次（失败 2 次后本轮跳过） |
| 4 | 8 次 |

![不加锁时 4 轮重叠：同一个死端点挨 8 次超时](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/04-single-flight-1-overlap.png)

白耗的是 worker 的时间，而且端点的「连续失败次数」涨得更快，更早被自动停用。所以要的是：**同一时刻只跑一轮**。这就是单飞（single-flight）。

---

## 二、最朴素的版本：抢不到就走

多个 worker 进程，锁只能挂在共享的地方，这里用 Redis：

```python
lock = redis_client.lock('fba:open:webhook_deliver:running', timeout=ttl)
if not await lock.acquire(blocking=False):
    return  # 别人在跑，我走了
try:
    await deliver_pending()
finally:
    await lock.release()
```

这段代码测得过、看着也对。坏在 `return` 那一行。

**被挡下的那一次，往往正是「刚提交了新数据」的那一脚。** 新行的 id 最大，正在跑的那一轮按 id 往后翻，照理能翻到它 —— 但有三种情况翻不到：

- 这一遍的最后一页已经取完（返回不满一批，循环已经退出）；
- 已经进了第二遍「最近失败过的端点」，新行的端点是正常的，不在这一遍里；
- 60 秒预算用完了。

![抢不到就走：刚提交的新行要等 A 放锁后的下一次 beat](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/04-single-flight-2-lost-kick.png)

这时你这一脚一走，新推送就只能等下一次 beat —— 平白多等最多 15 秒。「提交后立刻踢一次」这个设计，在撞锁的时候被悄悄废掉了，没有任何报错。

---

## 三、留张便条：先登记，再抢锁

修法是被挡下的一方留一张「要补跑」的便条，持锁的一方跑完、放锁之后看一眼便条，有就再跑一轮。

关键在**顺序**。直觉的写法是「抢锁失败了，再登记」，它会丢：

| 时刻 | A（持锁） | B（来踢的） |
|---|---|---|
| 1 | 正在跑 | 抢锁 → 失败 |
| 2 | 跑完，放锁 | |
| 3 | 查便条 → 没有 → 结束 | |
| 4 | | 写便条（已经没人看了） |

B 的那一脚丢了。反过来，**先登记、再抢锁**：

- B 抢锁失败时，A 一定还没放锁，那 A 放锁之后查便条一定看得到；
- B 写便条时 A 已经放锁了，B 自己就能抢到锁，自己跑。

两种情况都不丢，最坏是多跑一轮。（唯一的例外是 A 已经在补最后一轮：便条留着不取，等下一个持锁的，也就是最多下一次 beat，见下面「补跑要有上限」。）

![先抢锁再登记会丢；先登记再抢锁，两种交错都不丢](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/04-single-flight-3-order.png)

```python
for round_no in range(1 + MAX_RERUNS):
    lock = redis_client.lock(SINGLE_FLIGHT_KEY, timeout=ttl)
    await redis_client.set(RERUN_KEY, '1', ex=ttl)      # 先登记
    acquired = await lock.acquire(blocking=False)       # 再抢锁
    if not acquired:
        return None if round_no == 0 else total         # 便条留着，对方会兑现
    await redis_client.delete(RERUN_KEY)                # 自己那张便条由这一轮兑现
    stats = await deliver_pending()
    # 放锁，再取走便条：取到了说明跑的期间有人来过 → 再来一轮
    if not await _release_and_take_rerun(lock, take=round_no < MAX_RERUNS):
        break
```

两个容易漏的细节：

- **拿到锁之后要先撕掉便条。** 不撕的话，自己进门前写的那张会让自己每次都白补一轮。
- **补跑要有上限**（这里是 3 轮）。一直有提交进来的时候，不能一直不放手；剩下的交给 beat。最后一轮不取走便条，留给下一个持锁的。

⚠️ 「先登记再抢锁」防的是一个极窄的时间窗口，我没找到能稳定构造出那个交错的测试，这一条目前是推理，不是实测。

---

## 四、锁自己出事的三条路

锁一旦出问题，它就从「防重复」变成「全卡死」。独立评审时被指出了三处，都是只有出错时才会走到的路径：

### 1. 这一轮跑到一半抛了异常

`finally` 里放了锁，异常往上冒 —— 可是「放锁后查便条」那一步在 `finally` 后面，**根本没跑到**。跑的期间来踢过的那一脚早已返回，它的便条没人兑现。

修法：出错也要放锁、也要查便条，查到了就另派一个任务。用 `BaseException` 接，任务级超时的 `CancelledError` 同样要放锁，不然挡到过期。

```python
try:
    stats = await deliver_pending()
except BaseException:
    if await _release_and_take_rerun(lock):
        await _kick_quietly()   # 另派一个任务兑现便条
    raise
```

### 2. 拿到锁之后，Redis 断了

最初的兜底只包住了「登记 + 抢锁」两步。抢到锁之后「撕便条」那一下如果碰上 Redis 抖动，异常直接冒出去：**这一轮一条都没投递，任务报错**，而这时 Redis 很可能已经恢复了。更糟的是放锁那一下也失败的情况：锁会一直挡到 TTL 过期（这里是两分多钟），这期间每一次踢都只写便条、不投递。

修法：这种情况下尽量放锁，然后不加锁照常投递。

### 3. 放锁本身失败

redis-py 的 `Lock.release()` 在锁已过期时抛 `LockNotOwnedError`，它是 `LockError` 的子类，大家一般都会接。但网络断了抛的是 `ConnectionError`，**不是 `LockError`**。只接后者，一轮**已经成功**的投递就会被报成任务失败，还盖掉原来的结果。

```python
async def _release_quietly(lock):
    try:
        await lock.release()
    except LockError:
        log.warning('单飞锁在本轮结束前已过期')
    except RedisError as e:
        log.warning(f'放锁失败（会在过期后自动释放）：{e!r}')
```

三条背后是同一个判断：**Redis 不可用时，宁可不加锁照常投递**。几轮重叠，最多是多试几次死端点；停发才是事故。锁是优化，不能让它变成整条链路的单点故障。

把主路径和这三条出错的路放在一起，就是整个函数：

![单飞锁的完整流程：先写便条、再抢锁、投递、放锁、取便条，以及三条出错路径](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/04-single-flight-4-flow.png)

---

## 五、测试里踩的一个坑：`await` 写成了串行

并发测试的第一版是这么写的：

```python
first = asyncio.create_task(deliver_pending_single_flight())
await asyncio.sleep(0.1)
return [await first, await deliver_pending_single_flight()]
```

看着像「两个同时跑」，其实列表里的 `await` 是**一个接一个**求值的：等第一个跑完，才开始第二个。那时锁早就放了，第二个当然抢得到。断言「另一个返回 None」红了，我还以为是锁写错了。

要真的并发，两个都先变成任务，再 `gather`：

```python
first = asyncio.create_task(deliver_pending_single_flight())
await asyncio.sleep(0.1)          # 确保第一轮已经持锁、正在跑
second = asyncio.create_task(deliver_pending_single_flight())
return list(await asyncio.gather(first, second))
```

![列表里的两个 await 是串行的；create_task 加 gather 才是真并发](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/04-single-flight-5-await.png)

最后一共 8 条测试，跑在真 Redis 上。每一处关键代码都单独撤回过一次，看对应的测试会不会红：不加锁、不补跑、拿到锁不撕便条、Redis 挂了不兜底、补跑上限放大、出错不另派任务、Redis 中途失败不放锁、放锁只接 `LockError`、最后一轮也取走便条 —— 9 处撤回，各有测试变红。

---

## 六、什么时候该想到单飞

三个条件同时满足：

1. **触发比执行快**：定时器、事件驱动、用户连点；
2. **同时做多份没有好处**，只浪费或互相干扰；
3. **跨进程 / 跨机器**，进程内的变量管不住，得把牌子挂在 Redis 或数据库这种共享的地方。

写的时候别只写 SET NX，多问三句：

- 被挡下的那一次，**丢了会怎样**？要不要留便条？
- 留便条和抢锁，**谁先谁后**？
- 持锁的一方抛了、Redis 断了、放锁失败了，**锁还会不会放**？

---

本文的代码来自开源中后台底座 [fastapi-react-admin](https://github.com/yile2020/fastapi-react-admin)，单飞锁在 [`webhook_delivery.py`](https://github.com/yile2020/fastapi-react-admin/blob/main/apps/api/backend/plugin/open/service/webhook_delivery.py) 的 `deliver_pending_single_flight`，测试在 `plugin/open/tests/test_webhook_single_flight.py`。
