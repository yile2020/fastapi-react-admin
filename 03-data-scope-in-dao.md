# FastAPI 做后台，怎么控制「看到哪些行」？别给每个接口加 Depends，把数据权限放进 DAO 基类

先说一个我自己踩过的现场。

后台里有「部门」这个资源。我给一个角色配了「仅本部门数据」，用它的账号登录，打开部门列表，别的部门确实看不到了。

然后我把浏览器地址里的部门 ID 换成另一个部门的：

```
GET /sys/depts/<别的部门的 ID>
```

**返回 200，整条记录都在。**

列表接口挂着数据权限过滤器，详情接口没挂。这不是「忘了」，是这种做法天生会这样：每个接口自己决定要不要过滤，下一个新接口一定会漏，而漏了没有任何现象。

这篇讲我是怎么把它挪到 DAO 这一层的，以及挪过去之后又踩到的 6 个坑。每一条都能在源码或测试里找到出处。

---

## 一、RBAC 管得了「能不能进」，管不了「看到哪些行」

后台权限通常分两层：

| | 回答的问题 | 常见做法 |
|---|---|---|
| 接口权限（RBAC） | 这个人能不能调这个接口 | 角色 → 菜单 / 按钮 → 权限码，路由上挂依赖 |
| 数据权限 | 调通以后，表里哪些行归他看 | 一个附加的 `WHERE` 条件 |

这是两件事，别混着改。同一张用户表，财务部经理和销售部经理都有「查看用户」的权限码，但前者只该看到财务部的人。权限码表达不了这个，要多一层。

本项目里这条链是：**角色 → 数据范围 → 数据规则 → 一个 WHERE 条件**。

一条数据规则长这样：

| 字段 | 例子 |
|---|---|
| 作用的模型 | `Dept` / `User` / `__ALL__`（所有有这一列的表） |
| 列 | `parent_id` / `status` / `__dept_id__`（模板列，解析成当前用户的部门列） |
| 运算符 | `==` `!=` `>` `>=` `<` `<=` `in` `not in` |
| 值 | 字面量，或 `${user_id}` `${dept_id}` `${now}` 这类模板变量 |
| 组合方式 | `AND` / `OR` |

角色挂若干「数据范围」，数据范围里挂若干条规则。查询时把用户的所有规则算成一个 SQLAlchemy 表达式，拼进 `WHERE`。

---

## 二、为什么不逐个接口加 `Depends`

FastAPI 里最顺手的写法，是把过滤器写成依赖，挂到列表接口上：

```python
@router.get('')
async def get_depts(
    db: CurrentSession,
    data_filter: Annotated[ColumnElement[bool], Depends(DataPermissionFilter(Dept))],
):
    ...   # 拿到的 data_filter 是一个 WHERE 条件，再传给 service / DAO
```

我最早就是这么做的，只有 `GET /sys/depts` 一个接口挂了。后果就是开头那个现场。

补一个 `Depends` 到详情接口上，治标不治本：**下一个新接口一定会漏**。写接口的人要同时记得三件事（要不要过滤、过滤哪个模型、传给哪个 DAO 方法），而忘了的后果是静默的，接口照样 200，审计照样记成功，只是受限用户拿到了不该拿的行。

所以我把它换了个位置：不在「接口」这一层问「要不要过滤」，而是在「数据访问」这一层默认过滤，**要豁免必须显式写出来**。

---

## 三、放进 DAO 基类：ContextVar + 默认开启

整个机制只有三块。

**第一块，把当前用户放进 `ContextVar`。** 在 JWT 中间件里，用户解析出来之后设一次：

```python
# middleware/jwt_auth_middleware.py（节选）
user = await jwt_authentication(token, client_idle=...)
# 必须在用户已经解析出来之后才设 —— 解析过程本身要查用户表，
# 提前设了就会自己过滤掉自己
set_current_user(user)
```

**第二块，一个带过滤的 DAO 基类。** 项目用的是 `sqlalchemy_crud_plus`，我继承它的 `CRUDPlus`，在读方法里把条件塞进 `whereclause`，再委托给 `super()`，不重抄上游的语句构造：

```python
# common/security/data_scope.py（节选）
class DataScopedCRUD(CRUDPlus[Model]):
    #: 子类设成 False 表示显式豁免，理由写在子类注释里
    data_scope_enabled: bool = True

    def _data_scope_condition(self):
        if not self.data_scope_enabled or _bypass.get():
            return None
        user = _current_user.get()
        if user is None:
            # 非请求上下文（Celery / CLI / 启动期），没有「谁在看」这个概念
            return None
        return filter_data_permission_for_user(user, self.model)

    async def select(self, *whereclause, **kwargs):
        return await super().select(*self._scoped(whereclause), **kwargs)

    async def select_model(self, session, pk, *whereclause, **kwargs):
        return await super().select_model(session, pk, *self._scoped(whereclause), **kwargs)

    async def count(self, session, *whereclause, **kwargs):
        return await super().count(session, *self._scoped(whereclause), **kwargs)
```

业务里的 DAO 都继承它：`class CRUDDept(DataScopedCRUD[Dept])`、`CRUDUser`、`CRUDRole`、`CRUDFile`……接口层什么都不用写。

**第三块，守住「忘了想」。** 光有基类不够，新同事写一个新 DAO，顺手继承了 `CRUDPlus`，就又漏了。所以有一条守卫测试，扫描所有 `crud_*.py`，只要还有类直接继承 `CRUDPlus`，就红：

```python
# test_every_crud_class_declares_its_data_scope_stance
for cls in re.findall(r'^class (\w+)\(CRUDPlus\[', body, flags=re.MULTILINE):
    offenders.append(...)
assert not offenders, '这些 CRUD 类还在直接继承 CRUDPlus，没有对数据权限表态……'
```

每个 DAO 要么继承 `DataScopedCRUD`（默认过滤），要么写 `data_scope_enabled = False` 并说明理由，比如菜单、字典项、公告这类全员可见的数据，项目里就是这么显式豁免的。**逼人表态**，比「要求大家记得」可靠得多。

---

## 四、六个坑

挪到 DAO 层之后，接口层是干净了，但过滤本身有一堆细节。下面这些都是在测试里或线上场景里实打实遇到的。

### 坑 1：钩子不止一个，`exists` 还要故意不覆盖

我以为只要覆盖 `select()`，所有读都会汇过去。实际上看 `CRUDPlus` 的源码：

| 方法 | 怎么建语句 |
|---|---|
| `select_models` / `select_model_by_column` | 走 `self.select()` |
| `select_model`（按主键取） | **自己** `select(self.model).where(...)`，不过 `select()` |
| `count` / `exists` | 各自建 |

所以只覆盖 `select()`，「按 ID 取详情」那条路会漏。这就是上面基类里 `select_model` 和 `count` 要单独覆盖的原因。

反过来，**`exists` 我刻意不覆盖**。它被用来做唯一性校验：「这个部门编码是不是已经存在」。按数据范围过滤之后，用户会因为「看不见」而被判成「不存在」，于是建出一条重复记录，要么撞唯一约束报 500，要么真的重复。知道「这条存在」的信息泄漏，比这个后果轻得多。

### 坑 2：配错的规则，是放行还是收紧？

数据规则是管理员在界面上配的：模型名、列名都是文本框。手滑配成一个不存在的列，过滤器该怎么办？

这个函数最早的写法是：遇到解释不了的规则就 `continue`。所有规则都跳完，`where_list` 是空的，最后：

```python
return or_(1 == 1)   # 放行全部
```

**一条叫「本部门数据权限」的规则，配错字段之后的实际效果是「全部可见」，界面上没有任何提示。**

这不是假设。种子数据里那条「本部门数据权限」原本就是 `Dept.__dept_id__`，而 `__dept_id__` 解析成 `dept_id`，`sys_dept` 表**根本没有这一列**，所以这条规则从来没生效过，直到测试把它钉出来。

现在的规则是：**只要有一条规则读不懂（模型名拼错、列不存在、列在排除清单里、值转不成列的类型），整个过滤器收紧成 `false()`，一行都不给：**

```python
# 一条读不懂的规则意味着这份策略没有被完整执行，
# 我们无法保证剩下的条件还表达着管理员的本意。
# 收紧之后失败是可见的（用户看不到数据会来报），跳过则是静默放行。
if has_broken_rule:
    return false()
```

注意这里有一个细微的区别：**「规则配错了」要收紧，「规则不适用于本次查询」要放行**。规则配在 `User` 上，而这次查的是 `Dept`，那属于「本模型不受限」，放行是对的。所以代码里专门拿全量模型表来区分「模型名拼错」和「模型存在但这次没涉及」。

对应的测试名也很直白：`test_rule_on_missing_column_sees_nothing`（缺列 → 看不到）、`test_rule_on_other_model_fails_open`（打在别的模型上 → 不过滤）。

同一类的还有模板变量：用户没有部门，`${dept_id}` 就是 `None`。早期版本里这个 `None` 被异常吞掉，字面量 `'${dept_id}'` 被拼进了 SQL，SQL Server 直接报 `Error converting data type varchar to bigint`，接口 500。现在解析不出值的规则编译成 `false()`。

### 坑 3：AND 组和 OR 组，顶层是 OR

界面上每条规则有个「运算符」下拉：AND / OR。最后拼出来的是：

```python
if where_and_list: where_list.append(and_(*where_and_list))
if where_or_list:  where_list.append(or_(*where_or_list))
return or_(*where_list)
```

也就是 **`(所有 AND 规则) OR (所有 OR 规则)`**。

管理员配了「`parent_id == RA`（AND，想收紧）」再加一条「`status == 1`（OR，很宽）」，结果是并集，不是交集：那条 OR 规则把限制整个抬掉了。界面上这两个下拉都叫「运算符」，完全看不出会有这个后果。

测试里把它写成了一条记录行为的用例，`test_or_rule_defeats_and_rule`。这条我没有改行为，因为改了就是产品语义变化，现有配置会从「能看」变成「看不见」。但它被钉住了，不会再悄悄变。

### 坑 4：多角色，取最宽

```python
for role in request.user.roles:
    if role.status and not role.is_filter_scopes:
        return or_(1 == 1)
```

只要有一个启用的角色勾了「不过滤数据权限」，其它角色配的限制一条都不看。给人加角色本来是「加能力」，这里同时也在「减限制」。

这也是用测试钉的：`test_one_unfiltered_role_defeats_all_restrictive_roles`。

### 坑 5：系统内部的读，要主动绕开，否则受限用户会「看不见自己」

有一类读不是为了把数据展示给用户：登录时查用户、建用户时检查用户名是否重复、改邮箱时检查邮箱是否被占。它们按用户的可见范围过滤没有意义，**还会自锁**。

最容易触发的组合是：一个角色勾了「过滤数据权限」，但一个数据范围都没配。这种情况按上面的规则是 `or_(1 != 1)`，什么都看不见，**连自己都看不见**。

实测，这样的用户改自己的密码：

```
AttributeError: 'NoneType' object has no attribute 'password'   → 500
```

原因是改密码前要先 `user_dao.get()` 一次验旧密码，而这一读被过滤掉了。

改邮箱更隐蔽：用 `check_email()` 查邮箱是否已被占用，被一个「看不见的人」占着时，冲突检查静默通过，接着撞唯一索引，500（正确应该是 409）。

修法是给 `bypass_data_scope()` 一个上下文管理器，只用在这些「非展示的读」上。我把它**写在方法内部**，不写在调用点：这些方法（`get_by_username`、`check_email`、`get_by_code` 等 7 个）只服务于检查和认证，没有一个把结果展示给用户。逐个调用点去包，下一个新调用点就会漏，而漏的表现是静默的 500。

### 坑 6：后台任务里没有「谁在看」

`ContextVar` 在请求里由中间件设，在 Celery 任务、CLI、启动期里是空的。代码里空就等于不过滤：

```python
user = _current_user.get()
if user is None:
    return None   # 不加任何过滤
```

对「清理日志」这类不代表任何人的任务，这是对的。

但有一类任务是**代替某个人**做事的，比如后台导出：一个只能看本部门的人发起了大批量导出，任务在 worker 里跑，ContextVar 是空的，于是查回了全库，不报错，文件照样生成。

所以任务里显式声明执行身份：

```python
# export_service.py（节选）
with scoped_to_user(user):
    async with async_db_session() as db:
        stmt = ...  # 这条查询带不带范围条件，取决于造它的那一刻 ContextVar 里是谁
```

`scoped_to_user` 有两条硬规矩，都写在它的注释里：

- **不接受 `None`**：「不知道以谁的身份跑」不是一个能继续执行的状态，允许它就是给 fail-open 开了个看起来合法的后门。要跳过过滤用 `bypass_data_scope()`，那是显式的。
- **必须成对 set / reset**：项目用的 Celery 池会把所有任务跑在同一个事件循环、同一个线程里，ContextVar 设了不还原，下一个任务就顶着上一个任务的身份跑，跨用户泄漏，而两个任务各自看都正常。

判据是一句话：**这段代码读出来的结果，是要给某个具体的人看、或按他的权限写的吗？** 是，就得 `scoped_to_user`。

---

## 五、怎么证明它真的生效

这类功能最怕的不是没写，是「写了，看起来在工作」。

测试用一张自己造的图（一批部门、角色、数据范围、规则和用户，不依赖种子数据，用完按 ID 拆干净），每个账号一种配置，用真实的登录流程拿 token，再去打真实接口，断言它能看到的集合。这个文件现在是 **29 条**，我今天在 PostgreSQL 上跑了一遍，全过。

然后做变异检验：把基类里 `select()` 的覆盖去掉（让它退回上游实现），再跑一遍：

```
FAILED test_dept_detail_endpoint_is_filtered
FAILED test_user_list_endpoint_is_filtered
```

两条红，其余仍绿。这说明这两条断言确实是靠那层覆盖在守着，不是「碰巧过」。

另外有一个小插曲，也和「看起来在工作」有关：`count()` 的覆盖上原来有一句注释，说「分页总数也要跟着过滤，否则『共 100 条』但只列得出 10 条」。**这句话是错的。** 分页走的是 `apaginate`，它拿传进去的那个 `Select` 自己拼 count，过滤条件早就在里面了。这个 `count()` 在全仓没有调用方，把它改成不过滤，全套测试一条都不红。它现在只是留作兜底（将来真有人 `dao.count()` 就不会静默放行），注释也改成了实话。

---

## 六、还没做到的

写这篇也是在盘自己的账，有两处要说清楚：

- **只覆盖了读。** `DataScopedCRUD` 覆盖的是 `select` / `select_model` / `count` 三个读方法，更新、删除的路径没有接。所以「仅本部门」目前约束的是你能看到什么，还不是你能改什么。
- **规则的合法性在配置时不校验。** 建规则的接口只收字符串，界面上列名还允许手填，所以才需要后端在查询时兜底（坑 2）。把校验前移到保存时是更好的做法，还没做。

---

## 小结

| 问题 | 做法 |
|---|---|
| 接口各自决定要不要过滤，新接口会漏 | 在 DAO 基类默认过滤，豁免显式写；守卫测试扫描，没表态就红 |
| `CRUDPlus` 的读方法不汇流 | `select` / `select_model` / `count` 各覆盖，`exists` 刻意不覆盖 |
| 配错的规则 | 读不懂 → 整体收紧；不适用本次查询 → 放行 |
| 内部检查的读被过滤、用户看不见自己 | 7 个只服务检查和认证的方法，方法内部 `bypass_data_scope()` |
| 后台任务没有当前用户 | `ContextVar` 空 = 不过滤；代替某人的任务用 `scoped_to_user`，不接受 `None`，成对 set / reset |

判断一个数据权限方案好不好，我现在只看两条：**新写一个接口，需不需要记得做点什么才安全？** **配错了的时候，是放行还是收紧？** 两条答案都是「不需要」「收紧」，才算兜住了。

文中代码来自我的开源项目 [fastapi-react-admin](https://github.com/yile2020/fastapi-react-admin)，一个 FastAPI + React 19 的中后台底座。相关实现在：

- `apps/api/backend/common/security/data_scope.py`（DAO 基类、`scoped_to_user`、`bypass_data_scope`）
- `apps/api/backend/common/security/permission.py`（规则怎么变成 WHERE）
- `apps/api/backend/app/admin/tests/api_v1/test_data_permission.py`（29 条用例）

你们的后台是怎么做行级数据权限的？放在接口层、ORM 层，还是数据库的行级安全（RLS）？欢迎评论区聊聊。
