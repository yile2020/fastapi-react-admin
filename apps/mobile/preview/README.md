# App 网页预览

单独构建应用组件的浏览器示例。先在仓库根安装工作区依赖，再进入独立目录安装网页构建依赖。

```sh
pnpm install --frozen-lockfile
cd apps/mobile/preview
pnpm install --frozen-lockfile
pnpm build
```

构建完成后，将生成的 dist 目录中的文件部署到后台同源的 `/app-sandbox/`。例如 `/app-sandbox/index.html?name=Button&label=Approve&width=320&dark=true&language=English&variant=primary`。页面直接读取网址参数，切换参数后重新加载。默认不启动服务。

预览直接导入 App 的 TSX 组件，由 React Native Web 和 Uniwind 处理浏览器环境。示例使用本地数据，点击只更新示例或显示轻提示，不下载、不提交、不调用登录接口。字体、虚拟键盘、安全区、系统返回键、动画与文件分享以真机为准。预览单独安装，正式 App 的路由、依赖和 Metro 配置均不引用本目录。
