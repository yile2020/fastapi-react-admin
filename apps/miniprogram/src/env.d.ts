declare module '*.css'

/** 构建期由 `config/index.js` 逐个替换成字面量，运行时没有 `process` 这个对象 */
declare const process: {
  env: {
    TARO_ENV: 'weapp' | 'h5'
    /** 接口地址；H5 默认空串 = 同源 */
    TARO_APP_API_BASE: string
  }
}
