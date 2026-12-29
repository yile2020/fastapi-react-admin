import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keyboardInset } from '../src/components/ui/sheet-keyboard.ts'

test('Android 全屏、系统已缩窗和部分缩窗时，面板下边界都在键盘上方', () => {
  for (const frame of [812, 730, 492]) {
    assert.equal(frame - keyboardInset(frame, 492), 492)
  }
  assert.equal(keyboardInset(472, 492), 0)
})

test('先弹键盘再打开选人、切换输入法高度、旋转和收键盘不依赖初始窗口高度', () => {
  assert.equal(keyboardInset(0, 460), 0)
  assert.equal(keyboardInset(460, 460), 0)
  assert.equal(keyboardInset(780, 460), 320)
  assert.equal(keyboardInset(780, 400), 380)
  assert.equal(keyboardInset(320, 148), 172)
  assert.equal(keyboardInset(320), 0)
  assert.equal(keyboardInset(780, 0), 0)
})
