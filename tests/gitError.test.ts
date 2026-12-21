import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gitErrorFeedback } from '../src/gitError.ts'

test('copy only Git operation, exit code, checked runtime, fixed guidance and partial success', () => {
  const msg = gitErrorFeedback(
    '本地提交已保留。Git 推送失败（退出码 1 · Node v22.23.4）。pre-push 钩子执行失败。\n/demo/private https://example.invalid/fixture',
  )
  assert.match(msg, /推送失败.*退出码 1 · Node v22.23.4/)
  assert.match(msg, /pre-push/)
  assert.match(msg, /不要重复提交/)
  assert.doesNotMatch(msg, /private|example|fixture/)
  for (const label of ['ESLint', 'lint-staged', 'Commitlint', '找不到 npx', '认证失败', '签名失败'])
    assert.ok(gitErrorFeedback(label).includes(label))
  assert.doesNotMatch(
    gitErrorFeedback('unknown /home/fixture Authorization: sample'),
    /home|fixture|sample|unknown/,
  )
})

test('copy exact validated locations and lint reasons without copying raw logs', () => {
  const feedback = gitErrorFeedback({
    message: 'Git 提交失败（退出码 1 · Node v22.23.4）。ESLint 检查未通过。\n/Users/demo/private',
    issues: [
      {
        path: 'src/demo.js',
        line: 3,
        column: 6,
        rule: 'no-undef',
        severity: 'error',
        reason: "'missingValue' is not defined.",
      },
      {
        path: 'src/Login.vue',
        line: 9,
        column: 4,
        rule: 'TS2322',
        severity: 'error',
        reason: 'Type mismatch.',
      },
    ],
    truncated: true,
  })
  assert.match(feedback, /src\/demo.js:3:6.*no-undef.*missingValue/)
  assert.match(feedback, /src\/Login.vue:9:4.*TS2322/)
  assert.match(feedback, /截断/)
  assert.doesNotMatch(feedback, /private|Users/)
})

test('commitlint points to the message without inventing a source line', () => {
  const result = gitErrorFeedback({
    message: 'Git 提交失败（退出码 1）。Commitlint 拒绝了提交标题。',
    issues: [
      {
        path: null,
        line: null,
        column: null,
        rule: 'type-empty',
        severity: 'error',
        reason: 'Type may not be empty',
      },
    ],
    truncated: false,
  })
  assert.match(result, /提交说明 · 错误 · type-empty · Type may not be empty/)
  assert.doesNotMatch(result, /null|undefined|:0:0|截断/)
})
