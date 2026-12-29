# App 样式盘点（8009d2d9）

下列路径相对 `src/`。列出迁移前各文件出现的不同值，重复项合并。已有的语义色不计入。

| 文件 | 高度 | 圆角 | 字号 | 颜色 |
|---|---|---|---|---|
| app/(app)/(tabs)/_layout.tsx |  |  | fontSize: 11 |  |
| app/(app)/(tabs)/apps.tsx | h-3 | rounded, rounded-2xl, rounded-full | text-3xl, text-[11px], text-[13px], text-xs | bg-amber-500/15, bg-emerald-500/15, bg-orange-500/15, bg-sky-500/15, bg-slate-500/15, bg-violet-500/15, text-amber-400, text-amber-600, text-emerald-400, text-emerald-600, text-orange-400, text-orange-600, text-sky-400, text-sky-600, text-slate-300, text-slate-600, text-violet-400, text-violet-600, text-white |
| app/(app)/(tabs)/index.tsx | h-7, h-[52px], h-[56px] | rounded-full, rounded-lg, rounded-xl | text-3xl, text-[11px], text-[13px], text-[14px], text-[15px], text-xs |  |
| app/(app)/(tabs)/profile.tsx |  |  | text-[13px], text-[15px], text-lg, text-xs | text-amber-300, text-amber-700 |
| app/(app)/_layout.tsx |  |  | fontSize: 17 |  |
| app/(app)/notices/[id].tsx | h-16, h-48, h-[50px] | rounded-xl | text-[11px], text-[12px], text-base, text-xl, text-xs | #fff |
| app/(app)/notifications.tsx | h-1.5, h-24 | rounded-full, rounded-xl | text-[11px], text-[12px], text-[15px], text-xs |  |
| app/(app)/profile/edit.tsx | h-[50px] | rounded-xl | text-[15px], text-base, text-sm, text-xs | #fff |
| app/(app)/profile/info.tsx |  |  | text-[11px], text-[14px], text-[15px], text-xs |  |
| app/(app)/profile/password.tsx | h-[50px] | rounded-xl | text-2xl, text-[15px], text-base, text-sm, text-xs | #fff |
| app/(app)/profile/phone.tsx | h-[50px] | rounded-xl | text-[15px], text-base, text-sm, text-xs | #fff, text-amber-300, text-amber-700 |
| app/(app)/settings.tsx |  |  | text-[10px], text-[14px], text-[15px], text-xs |  |
| app/(app)/timezone.tsx |  |  | text-[11px], text-[13px], text-[15px], text-xs |  |
| app/(app)/users/[id].tsx | h-24, h-40, h-[50px] | rounded-xl | text-[14px], text-[15px], text-lg, text-xs | text-white |
| app/(app)/users/index.tsx | h-[74px] | rounded-xl | text-[15px], text-xs |  |
| app/(app)/workflow/[id].tsx | h-12, h-14, h-28, h-40, h-48, maxHeight: 440, min-h-[88px] | rounded-2xl, rounded-full, rounded-xl | text-[13px], text-[14px], text-[15px], text-base, text-lg, text-sm, text-xs | #fff, bg-amber-500/15, text-amber-200, text-amber-200/80, text-amber-900, text-amber-900/80 |
| app/(app)/workflow/index.tsx | h-[84px] | rounded-full, rounded-xl | text-[10px], text-[13px], text-[15px], text-sm, text-xs | text-white |
| app/(app)/workflow/start/[code].tsx | h-16, h-32, h-64 | rounded-2xl, rounded-xl | text-[13px], text-[14px], text-[15px], text-lg, text-xs | bg-amber-500/15, text-amber-200, text-amber-800 |
| app/(app)/workflow/start/index.tsx | h-[60px] | rounded-full, rounded-xl | text-[11px], text-[15px], text-sm, text-xs | bg-amber-500/15, text-amber-400, text-amber-700 |
| app/login.tsx | h-[50px], height: 34, minHeight: 336 | borderRadius: 5, rounded-xl | text-3xl, text-[10px], text-[15px], text-[17px], text-[9.5px], text-base, text-xs | #fff |
| components/attachment-list.tsx | min-h-[54px] | rounded-full | text-[11px], text-[12px], text-[15px] | bg-black, bg-white/15, text-white |
| components/brand-top.tsx |  |  | text-[10.5px] | #000, #000000, #171523, #4630db, #e9e3ff, #f4f2fa |
| components/grouped.tsx | h-10, min-h-[46px] | rounded-[10px], rounded-b-xl, rounded-t-xl, rounded-xl | text-[15px], text-[16px], text-xs |  |
| components/notice-banner.tsx | min-h-[52px] | rounded-full, rounded-xl | text-[11px], text-[12px], text-[15px] |  |
| components/notice-popups.tsx | h-[48px] | rounded-2xl, rounded-xl | text-[11px], text-[12px], text-[15px], text-lg | #fff, bg-black/50 |
| components/notice.tsx | h-1.5, h-[54px], min-h-[46px] | rounded-full, rounded-xl | text-[11px], text-[12px], text-[15px] |  |
| components/public-notices.tsx | min-h-[46px] |  | text-[12px], text-[13px], text-[15px] |  |
| components/rich-text.tsx |  | rounded-lg | text-[12px], text-[13px], text-[14px], text-[15px], text-base, text-lg, text-xl |  |
| components/server-form.tsx | h-[50px] | rounded-xl | text-[11px], text-[13px], text-[15px], text-base, text-xs | #fff |
| components/tenon-mark.tsx |  |  |  | #fff |
| components/ui/alert.tsx | min-h-4 | rounded-lg | text-sm |  |
| components/ui/avatar.tsx |  | rounded-full |  |  |
| components/ui/badge.tsx |  | rounded-full | text-xs | text-white |
| components/ui/button.tsx | h-10, h-11, h-8, h-9 | rounded-md | text-sm | text-white |
| components/ui/card.tsx |  | rounded-xl | text-sm |  |
| components/ui/checkbox.tsx |  | rounded-[4px] |  |  |
| components/ui/confirm-dialog.tsx | h-[46px] | rounded-2xl, rounded-xl | text-[14px], text-[15px], text-[17px] | #fff, bg-black/50 |
| components/ui/input.tsx | h-10, h-9 | rounded-md | text-base, text-sm |  |
| components/ui/label.tsx |  |  | text-sm |  |
| components/ui/separator.tsx | h-[1px] |  |  |  |
| components/ui/skeleton.tsx |  | rounded-md |  |  |
| components/ui/tabs.tsx | h-9, h-[calc(100%-1px)] | rounded-lg, rounded-md | text-sm |  |
| components/ui/text.tsx |  | rounded | text-2xl, text-3xl, text-4xl, text-base, text-lg, text-sm, text-xl | border-l-2 |
| components/ui/toast.tsx |  | rounded-xl | text-[12px], text-[14px] | text-amber-400, text-amber-600, text-emerald-400, text-emerald-600 |
| components/user-avatar.tsx |  | borderRadius: radius | fontSize: Math.round(size * 0.4)  |  |
| components/workflow-form-record.tsx | min-h-10 |  | text-xs |  |
| components/workflow-form.tsx | h-11, h-24, maxHeight: 360, min-h-10 | rounded-2xl, rounded-b-xl, rounded-full, rounded-lg, rounded-md, rounded-t-xl, rounded-xl | text-[13px], text-[14px], text-[15px], text-base, text-sm, text-xs |  |
| components/workflow.tsx | h-11 | rounded-2xl, rounded-b-xl, rounded-full, rounded-lg, rounded-md, rounded-t-3xl, rounded-t-xl, rounded-xl | text-[11px], text-[13px], text-[15px], text-base, text-lg, text-sm, text-xs | bg-amber-500, bg-amber-500/15, bg-black/50, bg-blue-500/15, bg-cyan-500/15, bg-emerald-500, bg-emerald-500/15, bg-orange-500/15, bg-rose-500/15, bg-violet-500/15, text-amber-400, text-amber-700, text-blue-400, text-blue-600, text-cyan-400, text-cyan-600, text-emerald-400, text-emerald-600, text-emerald-700, text-orange-400, text-orange-600, text-rose-400, text-rose-600, text-violet-400, text-violet-600 |

## 处理范围

- 审批详情、发起表单和列表共用操作栏、确认面板、选择行、标签、进度与附件行。业务数据、权限和提交过程仍由原调用方管理。
- 登录、服务器地址、个人资料和安全设置改用输入框、分段页签和按钮。用户、通知、公告、首页和应用页复用分组、列表行、状态块及文案令牌。
- ui 内的原语就地改造。导航栏的原生属性、渐变和安全区计算通过生成的 TS 值或主题变量取值。
- 非控件的图像比例、品牌图形、骨架占位宽度、进度线和浮层最大可视范围属于内容布局。验证码保持服务端图片比例，头像尺寸可以跟随使用场景。系统发丝线和安全区随设备变化。以上不作为按钮尺寸。
