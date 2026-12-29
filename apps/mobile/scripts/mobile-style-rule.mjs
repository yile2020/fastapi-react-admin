// 使用 ESLint 已解析的 AST，同时检查 className、条件类名、StyleSheet 和原生属性。
// 图标和品牌图形的几何尺寸不属于按钮高度。业务组件与目录也执行同一条规则。
const palette =
  /^(?:bg|text|border(?:-[trblxy])?|shadow|ring|fill|stroke|decoration)-(?:black|white|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|taupe|mauve|mist|olive)-\d+|\[.*\])(?:\/.*)?$/
const typography = /^text-(?:xs|sm|base|lg|\d*xl|\d+(?:px)?|\[.+\])(?:\/.*)?$/
const rounding = /^rounded(?:$|-(?!(?:[trblse]{1,2}-)?ui-).+)/
const height = /^(?:min-|max-)?h-(?:\d[\d.]*|\[.+\])$/
const colorValue = /^(?:#[0-9a-f]{3,8}$|(?:rgba?|hsla?|oklch|oklab|hwb|color)\()/i
const dimension = /^(?:(?:min|max)?[hH]eight|fontSize|border\w*Radius)$/
const colorKey = /(?:[cC]olor|^fill|^stroke)$/

function rawClass(value, control) {
  for (const item of value.split(/\s+/)) {
    const name = item.replace(/^(?:[\w-]+:)+/, '').replace(/^!|!$/g, '')
    if (
      (palette.test(name) && !/^(?:border-(?:[trblxy]-)?|ring-)\[\d+(?:\.\d+)?px\]$/.test(name)) ||
      typography.test(name) ||
      rounding.test(name) ||
      height.test(name)
    )
      return item
    if (control && /^size-(?:\d|\[)/.test(name)) return item
  }
}

function inControl(node) {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === 'JSXOpeningElement') return /^(?:Pressable|Button|IconButton|Touchable\w+)$/.test(p.name.name)
    if (p.type === 'JSXElement' || p.type === 'Program') return false
  }
  return false
}

export const mobileStyleRule = {
  meta: {
    type: 'problem',
    schema: [],
    messages: { raw: '请用移动组件或共享令牌替换写死的样式「{{value}}」。' },
  },
  create(context) {
    function report(node, value) {
      context.report({ node, messageId: 'raw', data: { value: String(value) } })
    }
    function checkClass(node, value) {
      if (typeof value !== 'string') return
      const raw = rawClass(value, inControl(node))
      if (raw || colorValue.test(value)) report(node, raw || value)
    }
    function checkStyle(node, key, value) {
      if (!key || !value) return
      if (value.type === 'JSXExpressionContainer') value = value.expression
      if (value.type === 'Identifier') {
        for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
          const variable = scope.set.get(value.name)
          if (!variable) continue
          value = variable.defs[0]?.node?.init ?? value
          break
        }
      }
      if (value.type !== 'Literal') return
      if (dimension.test(key) && (typeof value.value === 'number' || /^\d/.test(String(value.value))))
        report(node, key)
      if (
        colorKey.test(key) &&
        typeof value.value === 'string' &&
        !colorValue.test(value.value) &&
        value.value !== 'transparent'
      )
        report(node, key)
    }
    return {
      Literal: (node) => checkClass(node, node.value),
      TemplateElement: (node) => checkClass(node, node.value.cooked),
      Property: (node) => checkStyle(node, node.key.name ?? node.key.value, node.value),
      JSXAttribute: (node) => checkStyle(node, node.name.name, node.value),
    }
  },
}
