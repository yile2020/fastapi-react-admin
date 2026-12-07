# 时区到底该怎么做？我把中后台从数据库到前端体检了一遍，找出 6 个问题

先说两个现场。

**现场一**：一个在洛杉矶的同事，周一下午打开审批，让 AI 帮他填请假单：「明天请假」。AI 填的是**周三**。

**现场二**：新装的系统，用 MySQL。初始化出来的部门、菜单、用户，创建时间全都比真实时间**早 8 个小时**。

两个都不报错，界面上一切正常，只是时间不对。

这篇把一个中后台系统里「时间」经过的每一层拆开讲：数据库怎么存、后端怎么转、接口怎么传、前端怎么显示和回传。每一层都拿我自己项目的代码对照，再在 PostgreSQL / MySQL / SQL Server 三种库上实测。最后列出这次体检找到的 6 个问题和修法。

![一个时间从数据库到浏览器经过的四层，每一层存的是什么](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/05-timezone-1-layers.png)

---

## 一、先分清两组概念

时区的 bug 几乎都来自把下面两组概念混在一起。

**第一组：瞬间 vs 墙上时间。**

- **瞬间**：宇宙里的一个时刻，全世界是同一个。`2026-12-08T01:00:00Z` 就是一个瞬间。
- **墙上时间**：某个地方墙上挂钟显示的数字，比如 `2026-12-08 09:00:00`。不说是哪里的墙，它就不是一个确定的时刻。

**存储和传输用瞬间，只有给人看、让人填的时候才变成墙上时间。** 这是整篇的主线。

**第二组：服务端时区 vs 显示时区。**

| | 谁决定 | 管什么 |
|---|---|---|
| 服务端时区 | 一个配置项，我这里是 `DATETIME_TIMEZONE`，默认 `Asia/Shanghai` | 定时任务几点跑、日志时间戳、MySQL 怎么解释存进去的墙上时间 |
| 显示时区 | 每个用户自己的设置（`sys_user.timezone`） | **只**管前端怎么显示和怎么理解用户填的时间 |

服务端是单时区的：一个进程一个时区，不会按请求切换。展示是多时区的：每个人看到的都是自己时区的钟点。

后面会看到，**大多数时区 bug 只在「显示时区 ≠ 服务端时区」时才出现**。开发机、CI、绝大多数用户的两个时区都一样，所以这些 bug 平时完全看不见。

---

## 二、数据库：存瞬间，别存墙上时间

三种数据库的「带时区时间」类型差别很大：

| 数据库 | 类型 | 存了什么 |
|---|---|---|
| PostgreSQL | `timestamptz` | 一个瞬间（内部统一成 UTC） |
| SQL Server | `datetimeoffset` | 墙上时间 **+ 偏移**，每行自带 |
| MySQL | `DATETIME(6)` | **只有墙上时间**，不存偏移 |

我的项目用一个自定义列类型 `TimeZone` 盖住这三种差异：写入时把时间统一换成带时区的值，读出来保证是带时区的 `datetime`。MySQL 不存偏移，读回来只能按服务端时区去解释那串墙上时间。

为了确认它真的对，我用项目自己的列类型，在三种库上各写进去几条值再读出来，看读回来的瞬间和写进去的是不是同一个：

![三种数据库上的往返实测结果](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/05-timezone-2-databases.png)

结论很清楚：

- **PostgreSQL、SQL Server 全对**。连改了服务端时区配置，历史数据读出来也不变 —— 它们存的是瞬间。
- **MySQL 有三个坑**，前两个是 `DATETIME` 不存偏移注定的，第三个是这次修掉的：

**坑 1：秋季回拨那一小时会认错。** 纽约 11 月 1 日凌晨 1:00–2:00 会过两遍，两个不同的瞬间存成同一串墙上时间 `01:30`，读回来只能当成第一次。代码修不了，只能知道它存在。

**坑 2：有数据之后改服务端时区，历史时间整体平移。** 实测把配置从上海改成纽约，同一行读出来差了 12 小时。所以我在配置项旁边和文档里都加了警告：**用 MySQL 的话，有数据之后别改 `DATETIME_TIMEZONE`。**

**坑 3：数据库自己取的「当前时间」口径不对。** 这就是开头的现场二。

种子 SQL 里写的是 `now()`。MySQL 的 `now()` 按**数据库会话时区**给墙上时间，官方 Docker 镜像默认是 UTC；而应用读 MySQL 时按上海时间解释。于是 UTC 的 `02:00` 被当成上海的 `02:00`，读回来就早了 8 小时。

SQL Server 也有同样的问题，只是方向相反。`GETDATE()` 返回服务器所在时区的墙上时间，不带偏移；存进 `datetimeoffset` 时会被一律打上 `+00:00`。Docker 镜像默认 UTC，所以恰好是对的；装在东八区 Windows 主机上，就快了 8 小时。我专门起了一个时区设成上海的 SQL Server 容器验证：

```text
真实 UTC              2026-12-07 02:01:30
GETDATE()             2026-12-07 10:01:30        ← 上海墙上时间
存进 datetimeoffset    2026-12-07T10:01:30Z       ← 被当成 UTC，快 8 小时
SYSDATETIMEOFFSET()   2026-12-07T02:01:30Z       ← 带偏移，正确
```

修法：

- **SQL Server**：种子里的 `GETDATE()` 全部换成 `SYSDATETIMEOFFSET()`。
- **MySQL**：每条新连接一建好，就把会话时区设成应用时区的当前偏移，这样数据库自己取的时间和应用口径一致。

```python
def register_mysql_session_time_zone(engine):
    def _on_connect(dbapi_connection, _record):
        cursor = dbapi_connection.cursor()
        # 用数字偏移（+08:00）而不是时区名：官方镜像没装时区表，写 'Asia/Shanghai' 会直接报错
        cursor.execute(f"SET time_zone = '{_utc_offset_literal()}'")
        cursor.close()

    event.listen(engine.sync_engine, 'connect', _on_connect)
```

修完再测，MySQL 的 `now()` 和真实时间差 0.0 小时（修前是 -8.0）。

**这一层的结论：能存瞬间就存瞬间（PostgreSQL `timestamptz`、SQL Server `datetimeoffset`）。不得不用 MySQL `DATETIME` 的话，要知道它只存墙上时间，并且让数据库会话时区和应用时区保持一致。**

---

## 三、后端：全程带时区，没时区的值要有明确规矩

后端这一层我只守三条规矩。

**规矩 1：代码里所有时间都是带时区的。** 取当前时间用 `datetime.now(tz)`，不用 `datetime.now()`。

**规矩 2：外面进来的「没带时区」的值，按服务端时区的墙上时间理解，只补标记、不换算。**

这条有个隐蔽的坑：对一个没带时区的 `datetime` 调 `astimezone()`，Python 会按**操作系统的本地时区**去解释它，而不是按你的配置。开发机系统时区正好也是东八区时看不出问题；CI 机器是 UTC，同一个查询参数就被悄悄加了 8 小时。所以写入时分两支：

```python
if value.tzinfo is None:
    value = value.replace(tzinfo=timezone.tz_info)   # 补标记，不换算
else:
    value = value.astimezone(timezone.tz_info)       # 真带时区的才换算
```

**规矩 3：同一个时区对象的两个时间，别直接相加减。**

这条是这次体检新发现的。MySQL 读回来的值，原来带的是 `ZoneInfo('America/New_York')` 这种时区对象。Python 有个反直觉的行为：**同一个 `ZoneInfo` 的两个 `datetime` 相加减、比大小，都是按墙上时间算的，不看偏移。**

审批超时是 `created_time + timedelta(hours=24)`。如果中间跨过秋季回拨，墙上时间加 24 小时，实际过去的是 **25 小时**。

修法是 MySQL 读回来时，把值定成**那一刻的固定偏移**（比如 `-04:00`），和 PostgreSQL / SQL Server 驱动给的是同一种东西：

```python
def process_result_value(self, value, dialect):
    if value is not None and value.tzinfo is None:   # 只有 MySQL 走这里
        value = value.replace(tzinfo=timezone.tz_info)
        value = value.astimezone(dt_timezone(value.utcoffset()))   # 定成固定偏移
    return value
```

测试按「跨回拨加 24 小时，实际也必须是 24 小时」来写。把修复撤回去，这条测试红在 `1 day, 1:00:00`。

---

## 四、接口：出去的时间必须带偏移

后端发给前端的时间，一律是带偏移的 ISO 8601：

```json
{ "created_time": "2026-08-22T11:59:47+08:00" }
```

我早期踩过这个坑：给 Pydantic 加了个自定义格式化，输出成 `2026-08-22 11:59:47`，**把时区丢掉了**。浏览器拿到一个没有时区的字符串只能靠猜，ES 规范里带 `T` 的按浏览器时区解释，空格分隔的干脆没定义。猜错了不报错，只是整体偏几个小时。

其实 Pydantic v2 默认输出的就是带偏移的格式，什么都不加反而是对的。

进来的方向，前端统一发 UTC（`…Z`），后端什么格式都能收。

---

## 五、前端：显示按显示时区，回传先换回瞬间

前端要处理两件事：把瞬间显示成用户时区的墙上时间，以及把用户填的墙上时间换回瞬间。

**显示：一律过一个函数，不许裸打印、切片、按字符串比较。**

```ts
formatDateTime('2026-08-22T03:59:47Z')   // 显示时区是上海 → "2026-08-22 11:59:47"
```

最危险的写法是 `iso.slice(0, 10)` 当日期用。切出来的是 **UTC 的**年月日，东八区早上 8 点前的记录会被算进前一天。我的仪表盘「近 7 天登录趋势」就这样错过：柱子少一天多一天，不报错，只是数字对不上。

**回传：用户填的墙上时间，按显示时区换回瞬间。**

用户在日期选择器里填「18:00」，这是**他所在时区**的 18:00。直接 `new Date('2026-12-08 18:00')` 是按**浏览器**时区解释的，而浏览器时区和他设的显示时区可能不一样。

正确做法是按显示时区算出偏移再减掉。难点在夏令时：偏移取决于那个时刻本身，而那个时刻正是要算的东西。我用的是两步法：

![把墙上时间换回瞬间：先估一次，再用估计值复核偏移](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/05-timezone-3-wall-to-instant.png)

```ts
export function wallTimeToIso(wall: string, timeZone: string): string {
  const asUtc = wallAsUtc(wall)                    // 先把墙上时间当成 UTC 读
  const offsetAt = (ms: number) => wallAsUtc(formatIn(ms, timeZone)) - ms
  const first = asUtc - offsetAt(asUtc)            // 第一次估计
  return new Date(asUtc - offsetAt(first)).toISOString()   // 用估计值再查一次偏移
}
```

第一次估计如果落在夏令时切换点的另一侧，查到的偏移会差一小时；用估计出来的瞬间再查一次，就对了。

**「现在」和「今天」只留两个入口，再加一道闸门。**

这类 bug 在我的项目里反复出现过：点「此刻」，定时发布被推迟 8 小时；凌晨 1 点的会话被分到「昨天」。同一个错，在三个地方各修了一次。原因是对的写法和错的写法长得一模一样：

```ts
parseDateStr(v).getHours()   // 对：拿 Date 当装墙上时间的盒子
new Date().getHours()        // 错：读的是浏览器时区
```

最后的办法是只留两个取「现在」的函数，再写一个检查脚本，拦住前端代码里无参的 `new Date()` 和 `getHours()` 这一类读本地时区的写法。真有需要的地方，在同一行写一个 `tz-ok: 理由` 的注释豁免。

---

## 六、「今天」是谁的今天

前面几层都处理好了，还剩一类问题：**按天算的东西，这一天归谁？**

同一个瞬间，上海已经是周二早上，洛杉矶还是周一下午：

![同一个瞬间，在上海和洛杉矶是不同的「今天」](https://raw.githubusercontent.com/yile2020/fastapi-react-admin/blog/images/05-timezone-4-whose-day.png)

开头的现场一就是这么来的。AI 帮填需要知道「今天」，才能推算「明天」「下周一」，代码里写的是：

```python
today = timezone.now().date()   # 服务端的今天
```

服务端在上海，所以洛杉矶的人周一下午问「明天」，AI 拿到的「今天」已经是周二，「明天」就成了周三。

修法是给这类地方单独一个函数，按**用户的**显示时区取今天：

```python
today = timezone.today_in(request.user.timezone)
```

这条测试我用了两个时区：帕果帕果（UTC-11）和基里巴斯（UTC+14）。任何时刻，这两个时区里至少有一个和上海不是同一天，所以只要退回服务端日期，测试总有一边会红。

所以「天」的归属要逐个想清楚：

| 东西 | 按谁的天 | 我的做法 |
|---|---|---|
| 工作台「近 7 天登录」 | 看的人 | 前端把显示时区传给后端，按它切天 |
| AI 帮填的「今天」 | 填单的人 | `today_in(用户时区)`，这次修的 |
| 定时任务 `0 9 * * *` | 服务端 | 按服务端时区跑，但界面上**要说出是哪个时区** |
| 每日问候 | 服务端发、大家收 | 标题去掉日期，发送时间按各人时区显示 |

定时任务这一行也是这次修的。任务表单里有个「接下来 5 次执行时间」的预览，标题写着「服务端时区 Asia/Shanghai」，下面五行却是按**显示时区**印的。洛杉矶的人看到的是「服务端时区 Asia/Shanghai」配着洛杉矶的钟点，同一个框里自相矛盾。现在两个时区不同时，标题会写清楚「按你的显示时区显示；表达式按服务端时区执行」，列表的「触发策略」列头也会标出服务端时区。

---

## 七、体检结果

这次一共查出 6 处，修在一个 PR 里（[#527](https://github.com/yile2020/fastapi-react-admin/pull/527)）：

| # | 问题 | 什么情况下出现 | 修法 |
|---|---|---|---|
| 1 | AI 帮填的「今天」是服务端日期 | 显示时区 ≠ 服务端时区 | 按用户时区取今天 |
| 2 | 数据库自己取的当前时间口径不对 | MySQL 会话时区 ≠ 应用时区；SQL Server 主机不是 UTC | MySQL 建连设会话时区；SQL Server 用 `SYSDATETIMEOFFSET()` |
| 3 | MySQL 读回来的时间跨夏令时加减差一小时 | MySQL + 有夏令时的服务端时区 | 读回时定成固定偏移 |
| 4 | 定时任务预览的时区说法自相矛盾 | 显示时区 ≠ 服务端时区 | 标题写清两个时区 |
| 5 | 调度列表没说是谁的「每天 08:00」 | 同上 | 列头标服务端时区 |
| 6 | 每日问候标题写着服务端日期 | 同上 | 标题去掉日期 |

每一条修复我都写了测试，并且把修复撤回去确认测试会红。MySQL 那两条不在 CI 里跑，靠三种库的实测和单测兜底。

没修、只能记下来的有两条：MySQL 秋季回拨那一小时会认错，以及 MySQL 上改服务端时区会让历史数据平移。

---

## 最后：一份检查清单

| 层 | 检查什么 |
|---|---|
| 数据库 | 用存瞬间的类型（`timestamptz` / `datetimeoffset`）；用 MySQL 的话，会话时区和应用时区一致，有数据后别改应用时区；种子和原生 SQL 不用不带偏移的「当前时间」函数 |
| 后端 | 全程带时区；没带时区的输入有明确规矩（按哪个时区理解）；别对没带时区的值调 `astimezone()`；同一时区对象的时间别直接加减 |
| 接口 | 出去的时间都带偏移；回来的时间统一成 UTC |
| 前端 | 显示过一个函数，不切字符串；用户填的墙上时间按**显示时区**换回瞬间，处理夏令时；「现在 / 今天」只留固定入口，有检查拦截 |
| 「天」 | 每个按天算的功能都想清楚是谁的天；按服务端时区算的，界面上说出时区 |

最后一条经验：**测试时把显示时区设得和服务端不一样。** 我的 E2E 里专门有用例把浏览器设成基里巴斯（UTC+14）、显示时区设成帕果帕果（UTC-11），两边差 25 小时，日期永远不同。时区写错的地方，在这种设置下几乎都会现形。

---

本文的代码来自开源中后台底座 [fastapi-react-admin](https://github.com/yile2020/fastapi-react-admin)（FastAPI + React 19）。时区相关的实现在 `backend/common/model.py` 的 `TimeZone`、`backend/utils/timezone.py`、`packages/i18n/src/datetime.ts` 和 `packages/platform/src/pages/_shared/wall-time.ts`，这次体检的修复和测试见 [#527](https://github.com/yile2020/fastapi-react-admin/pull/527)。

你们的系统里，时区是怎么处理的？踩过哪些坑？欢迎在评论区聊聊。
