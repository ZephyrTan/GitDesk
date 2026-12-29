import type { Info, Revision } from './git'
import type {
  HistoryFilter,
  RevisionSummary,
  Pair,
  Coverage,
  RevisionContext,
  Introduced,
  Integration,
} from './history'

const chain = [
  ['4b15e92d70', '增加订单金额的折扣边界测试', '小林', '12-23', '63fc21e134'],
  [
    '63fc21e134',
    "Merge branch 'feature/shipping' into 'feature/checkout'",
    '小陈',
    '12-22',
    '528ac0f3e1 85b2e61131',
  ],
  ['528ac0f3e1', '结算时校验商品数量', '小陈', '12-21', '1da230e4a0'],
  ['85b2e61131', '按优惠后的金额计算运费', '小林', '12-21', '1da230e4a0'],
  ['1da230e4a0', '整理结算金额计算逻辑', '小林', '12-20', '54bc0984be'],
  ['54bc0984be', '增加订单明细', '小陈', '12-19', ''],
] as const
const incoming: Revision = {
  id: '1a511f63ce',
  subject: '补充配送地址校验',
  author: '小何',
  committer: '小何',
  date: '2026-12-24T10:32:07+08:00',
  authorDate: '2026-12-24T10:18:32+08:00',
  parents: ['1da230e4a0'],
}
export const sampleRevisions: Revision[] = chain.map(([id, subject, author, date, parent], i) => ({
  id,
  subject,
  author,
  committer: i === 1 ? '小夏' : author,
  date: '2026-' + date + 'T' + (18 - i) + ':24:3' + i + '+08:00',
  authorDate: '2026-' + date + 'T' + (17 - i) + ':03:2' + i + '+08:00',
  parents: parent ? parent.split(' ') : [],
}))
export function sampleCommit(id: string) {
  return [...sampleRevisions, incoming].filter((c) => c.id === id)
}
export function sampleRefs(branch: string) {
  return {
    ['refs/heads/' + branch]: chain[0][0],
    'refs/heads/main': chain[4][0],
    'refs/heads/feature/shipping': chain[3][0],
    'refs/remotes/origin/main': chain[4][0],
    'refs/remotes/origin/feature/delivery': incoming.id,
  }
}
function changes(root: string, id: string) {
  const web = root.endsWith('storefront-web')
  const path = web ? 'src/orders/checkout.ts' : 'src/service/OrderService.java'
  const file = web ? 'tests/checkout.test.ts' : 'tests/OrderServiceTest.java'
  const check = web
    ? "test('折扣超过商品总价', () => {\n  expect(total(100, 120)).toBe(0)\n})\n"
    : '@Test\nvoid discountLimit() {\n    assertEquals(0, total(100, 120));\n}\n'
  const old = web ? '  return price - discount\n' : '  return price - discount;\n'
  const lines = web
    ? [
        '  const amount = price - discount\n  return Math.max(0, amount)\n',
        '  if (items.length === 0) return 0\n  return price - discount + shipping\n',
        '  if (items.length === 0) return 0\n' + old,
        '  return price - discount + shipping\n',
        old,
        '  return price\n',
      ]
    : [
        '  return Math.max(0, price - discount);\n',
        '  if (count == 0) return 0;\n  return price - discount + shipping;\n',
        '  if (count == 0) return 0;\n' + old,
        '  return price - discount + shipping;\n',
        old,
        '  return price;\n',
      ]
  const i = chain.findIndex((c) => c[0] === id)
  const first = i === 0
  const before = i < 0 ? old : (lines[[1, 2, 4, 4, 5, 6][i]] ?? '')
  const after =
    i < 0 ? (web ? '  validateAddress(address)\n' : '  validateAddress(address);\n') + old : lines[i]
  const result: Record<string, Pair> = {}
  if (first) result[file] = { before: '', after: check }
  result[path] = { before, after }
  if (i === 5 && web)
    result['src/components/OrderSummary.vue'] = { before: '', after: '<span>订单合计</span>\n' }
  if (i === 5 && !web) result['src/legacy/Coupon.java'] = { before: '', after: 'public class Coupon {}\n' }
  return result
}
export function sampleRevision(root: string, c: Revision): RevisionSummary {
  return {
    body:
      c === sampleRevisions[0]
        ? '覆盖折扣超过商品总价的情况，合计金额最低为零。'
        : c === sampleRevisions[1]
          ? '合入配送费计算规则，保留结算数量校验。'
          : '',
    parents: c.parents || [],
    truncated: false,
    files: Object.entries(changes(root, c.id)).map(([path, d]) => ({
      path,
      kind: d.before ? 'M' : 'A',
      mode: '100644',
      oldMode: d.before ? '100644' : '000000',
    })),
  }
}
export function samplePair(root: string, c: Revision, file: string) {
  return changes(root, c.id)[file]
}

function snapshot(root: string, id: string) {
  const all = [...sampleRevisions, incoming]
  const result = new Map<string, string>()
  const parents: Revision[] = []
  let current = all.find((c) => c.id === id)
  while (current) {
    parents.unshift(current)
    const parent = current.parents?.[0]
    current = all.find((c) => c.id === parent)
  }
  for (const c of parents)
    for (const [path, value] of Object.entries(changes(root, c.id))) result.set(path, value.after)
  return result
}
export function sampleRange(root: string, from: string, to: string) {
  const left = snapshot(root, from),
    right = snapshot(root, to)
  const files: RevisionSummary['files'] = []
  const pairs = new Map<string, Pair>()
  for (const path of new Set([...left.keys(), ...right.keys()])) {
    if (left.get(path) === right.get(path)) continue
    files.push({
      path,
      kind: !left.has(path) ? 'A' : !right.has(path) ? 'D' : 'M',
      oldMode: left.has(path) ? '100644' : '000000',
      mode: right.has(path) ? '100644' : '000000',
    })
    pairs.set(path, { before: left.get(path) ?? '', after: right.get(path) ?? '' })
  }
  return { files, pairs }
}

const ordered = [incoming, ...sampleRevisions]
function ancestors(id: string, first = false) {
  const ids = new Set([id])
  for (const c of ordered)
    if (ids.has(c.id)) for (const p of (c.parents ?? []).slice(0, first ? 1 : undefined)) ids.add(p)
  return ids
}
export function sampleCoverage(info: Info): Coverage {
  const ids = ancestors(info.head)
  return {
    shallow: false,
    branches: Object.fromEntries(Object.entries(info.refTips ?? {}).filter(([, tip]) => ids.has(tip))),
  }
}
export function sampleContext(info: Info, revision: Revision): RevisionContext {
  const tags = revision.id === chain[4][0] ? ['v0.4.0'] : []
  const parents = (revision.parents ?? []).flatMap(sampleCommit)
  const branches = Object.fromEntries(
    Object.entries(info.refTips ?? {}).filter(([, tip]) => ancestors(tip).has(revision.id)),
  )
  return { parents, branches, tags, shallow: false }
}
export function sampleIntroduced(revision: Revision, parent: string): Introduced {
  const first = ancestors(revision.parents?.[0] ?? '')
  const side = ancestors(parent)
  const commits = ordered.filter((c) => side.has(c.id) && !first.has(c.id))
  return { commits, more: false, total: commits.length }
}
export function sampleTrace(id: string, tip: string): Integration {
  if (ancestors(tip, true).has(id)) return { kind: 'direct' }
  if (!ancestors(tip).has(id)) throw Error('当前分支未包含此提交。')
  return { kind: 'merge', commit: sampleRevisions[1], sources: [1] }
}
export function samplePage(info: Info, filter: HistoryFilter, root: string) {
  const tip = info.refTips?.[filter.source] ?? info.head
  const included = ancestors(filter.side === 'outgoing' ? info.head : tip, filter.mode === 'firstParent')
  if (filter.allBranches) {
    for (const id of Object.values(info.refTips ?? {})) {
      for (const member of ancestors(id, filter.mode === 'firstParent')) included.add(member)
    }
  }
  const excluded = ancestors(filter.side === 'outgoing' ? tip : info.head)
  let commits = ordered.filter((c) => included.has(c.id) && (filter.side === 'all' || !excluded.has(c.id)))
  if (filter.mode === 'merges') commits = commits.filter((c) => (c.parents?.length ?? 0) > 1)
  const { period } = filter
  if (period)
    commits = commits.filter((c) => {
      const t = Date.parse(c.date) / 1000
      return t >= period.start && t <= period.end
    })
  if (filter.file) commits = commits.filter((c) => Object.hasOwn(changes(root, c.id), filter.file!))
  return { commits, more: false }
}
