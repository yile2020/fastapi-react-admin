import ts from 'typescript'

const canvas = new Set([
  'workflow-definition/form-designer.tsx',
  'workflow-definition/flow-designer.tsx',
  'workflow-definition/form-preview.tsx',
  'workflow-definition/trial-dialog.tsx',
  'workflow/flow-view.tsx',
])
const containers = new Set(['PageShell', 'CardGrid', 'ListBody'])

// Tailwind 方向含物理角（tl）和逻辑角（ss）。边框只认线宽，避免把颜色当作外框。
const largeRadius = /^rounded-(?:(?:[trblse]|[tb][lr]|[se][se])-)?(?:\d*xl$|\[)/
const frameStyle = /^(?:border(?:-[1-9]\d*)?$|p[xytrblse]?-)/

/** 只沿组件自己的返回值走，跳过 map、事件处理器和 hook 里的 return。 */
function inspectRoots(file, report) {
  const components = new Map()
  for (const statement of file.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
      components.set(statement.name.text, statement)
    }
    if (ts.isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (initializer && (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer))) {
          components.set(name.getText(file), initializer)
        }
      }
    }
  }
  const visited = new Set()
  function check(name, node) {
    const component = components.get(name)
    if (!component) return report(node, 'page-shell-missing', '页面根使用 PageShell')
    if (visited.has(name)) return
    visited.add(name)
    const before = file.text.slice(0, component.getStart(file)).split('\n').at(-2)
    if (name === 'Designer' && ts.isFunctionDeclaration(component) && before?.trim() === '// page-shell-ok: 流程设计器自己分栏') return

    function root(expr) {
      if (!expr || expr.kind === ts.SyntaxKind.NullKeyword) return
      if (ts.isParenthesizedExpression(expr)) return root(expr.expression)
      if (ts.isConditionalExpression(expr)) {
        root(expr.whenTrue)
        return root(expr.whenFalse)
      }
      const tag = ts.isJsxElement(expr) ? expr.openingElement : ts.isJsxSelfClosingElement(expr) ? expr : null
      const child = tag?.tagName.getText(file)
      if (child !== 'PageShell') check(child, expr)
    }
    function visit(n) {
      if (ts.isFunctionLike(n)) return
      if (ts.isReturnStatement(n)) root(n.expression)
      else ts.forEachChild(n, visit)
    }
    if (ts.isBlock(component.body)) visit(component.body)
    else root(component.body)
  }
  for (const name of components.keys()) if (name.endsWith('Page')) check(name)
}

/** 输入 pages 下的相对路径和源码，返回带行号的诊断。 */
export function pageStyleIssues(path, source) {
  const relative = path.replaceAll('\\', '/')
  if (relative.startsWith('dev-sandbox/demos/')) return []
  const issues = []
  const file = ts.createSourceFile(relative, source, ts.ScriptTarget.Latest)
  const add = (pos, rule, message) => issues.push({ line: file.getLineAndCharacterOfPosition(pos).line + 1, rule, message })
  const report = (node, rule, message) => add(node.getStart(file), rule, message)
  if (/^[^/]+\/index\.tsx$/.test(relative)) inspectRoots(file, report)
  for (const match of source.matchAll(/\bgap-4\s+md:gap-6\b/g)) {
    add(match.index, 'page-gap-override', '旧页面间距改用 --app-block-gap')
  }

  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const name = node.tagName.getText(file)
      if (containers.has(name)) {
        for (const attr of node.attributes.properties) {
          if (ts.isJsxAttribute(attr) && attr.name.getText(file) === 'className' && /\bgap-/.test(attr.initializer?.getText(file))) {
            report(attr, 'page-gap-override', name + ' 自带块间距')
          }
        }
      }
    }
    if (!canvas.has(relative) && (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node))) {
      const classes = ts.isTemplateExpression(node)
        ? [node.head.text, ...node.templateSpans.map(span => span.literal.text)].join(' ')
        : node.text
      const tokens = classes.split(/\s+/).map(x => x.split(':').at(-1).replace(/^!|!$/g, ''))
      if (tokens.some(x => largeRadius.test(x)) && tokens.some(x => frameStyle.test(x))) {
        report(node, 'page-frame-radius', '页面卡片和外框用 rounded-lg')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return issues
}
