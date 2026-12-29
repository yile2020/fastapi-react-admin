# 手机端组件目录

开发包登录后打开「我的 → 开发工具 → 组件沙箱」。目录位于路由树之外，仅开发包通过 `__DEV__` 加载。点按检查按下态，用顶部选项切换深浅色、长文案、禁用和提交中。关闭目录恢复原外观。示例数据都在本地，确认动作只显示提示。

改动共享令牌后在仓库根运行 `node packages/ui/mobile/generate.mjs`，用 `node packages/ui/mobile/generate.mjs --check` 核对。页面使用 `text-ui-body`、`gap-ui-md` 等类名。原生属性读取同源的 `mobileTokens`，动态颜色用 `useCSSVariable`。

| 组件 | 适合 | 避免 |
|---|---|---|
| Button | 主动作 primary，次动作 secondary，驳回入口 reject，最后一步危险确认 danger | 自行定高、阴影、提交时替换文字 |
| IconButton | 含义明确的图标，必传读屏 label | 仅用图标表达危险操作 |
| Input | 单行文字，分组内用 inline | 把多行意见挤进一行 |
| Textarea | 多行评论与有字数上限的意见 | 用于搜索 |
| SearchField | 筛选关键词，调用方负责防抖 | 直接负责请求 |
| CheckRow | 单选或 multiple 多选 | 代替立即执行的命令 |
| Tag | 短状态 | 大段描述、可点按钮 |
| Avatar | 用户头像与缺图首字 | 分类图标 |
| Separator | 同组行分隔 | 在卡片四周加边框 |
| Skeleton | 已知布局首次加载 | 掩盖失败或覆盖翻页内容 |
| Group | 有标题和脚注的短列表 | 把长列表整组塞入虚拟列表 |
| ListRow | 标题加可选说明、值与跳转 | 复杂的多操作表单行 |
| Segmented | 同页切换相斥视图 | 同时选择多个筛选条件 |
| ActionBar | 底部主次动作与更多入口 | 在组件里重新排序、判断权限 |
| Sheet | 选择、更多操作、独立滚动内容 | 多个面板共用 portal 名称 |
| ConfirmSheet | 最后确认，按钮写具体动作，返回只关闭 | 清空输入或用模糊的确认文案 |
| Banner | 屏内持续提示 | 短暂成功提示 |
| Toast | 使用 toast 调用反馈写入结果 | 替代页面加载失败状态 |
| StateBlock | 空、错误、等待及重试 | 混淆请求失败和空结果 |
| ApprovalCard | 收件箱摘要和状态 | 展开完整流程 |
| ReadonlyField | 按表单类型显示只读值 | 修改数据、发起提交 |
| Progress | 审批进度和步骤明细 | 文件传输百分比 |
| AttachmentRow | 文件名、下载进度和失败原因 | 在渲染时下载 |

## 检查

仓库根执行 `pnpm lint --force`。App 的 `mobile/shared-styles` 规则会检查屏幕、组件和开发目录里的普通字符串、条件类名、模板片段、原生属性及样式对象。按钮高度和触摸区由组件提供，字号、色彩、圆角都走语义令牌。图形宽度、发丝线和随设备变化的布局尺寸可按内容需要设置。

`pnpm test:js` 包含规则正反例、类名合并、文字对比度和 Android 键盘重叠计算。网页预览单独构建，步骤见 [preview/README.md](preview/README.md)。
