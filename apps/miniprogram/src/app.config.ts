export default {
  pages: [
    'pages/index/index',
    'pages/apps/index',
    'pages/me/index',
    'pages/login/index',
    'pages/notifications/index',
    'pages/notice/index',
    'pages/workflow/index',
    'pages/workflow-detail/index',
    'pages/workflow-start/index',
    'pages/workflow-fill/index',
    'pages/users/index',
    'pages/user/index',
    'pages/profile-info/index',
    'pages/profile-edit/index',
    'pages/password/index',
    'pages/settings/index',
    'pages/timezone/index',
  ],
  window: {
    // 顶部自己画（`components/screen.tsx`），两端长一样，状态栏高度由 `platform/insets` 让出来
    navigationStyle: 'custom',
    navigationBarTitleText: 'fastapi-react-admin',
    navigationBarBackgroundColor: '#ffffff',
    navigationBarTextStyle: 'black',
    backgroundColor: '#f4f2fa',
    backgroundTextStyle: 'dark',
  },
  tabBar: {
    color: '#6b6580',
    selectedColor: '#4630db',
    backgroundColor: '#ffffff',
    borderStyle: 'white',
    // 文字是首帧的兜底，之后由 `components/tab-bar.ts` 按当前语言换
    list: [
      { pagePath: 'pages/index/index', text: '首页', iconPath: 'assets/tab/home.png', selectedIconPath: 'assets/tab/home-on.png' },
      { pagePath: 'pages/apps/index', text: '应用', iconPath: 'assets/tab/apps.png', selectedIconPath: 'assets/tab/apps-on.png' },
      { pagePath: 'pages/me/index', text: '我的', iconPath: 'assets/tab/me.png', selectedIconPath: 'assets/tab/me-on.png' },
    ],
  },
}
