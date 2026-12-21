import type { Review, FileChange, Detail } from './model'
const before = `import { getCart } from './cart'
import { formatMoney } from './money'

type Order = {
  subTotal: number
  discount: number
  shipping: number
}

export function calculateTotal(order: Order) {
  const { subTotal, discount, shipping } = order
  const amount = subTotal - discount
  return amount + shipping
}

export async function checkout(userId: string) {
  const cart = await getCart(userId)
  const total = calculateTotal(cart)

  return {
    items: cart.items,
    total: formatMoney(total),
  }
}
`
const after = before
  .replace(
    '  const amount = subTotal - discount\n  return amount + shipping',
    `  // 折扣不能超过商品总价
  const amount = Math.max(0, subTotal - discount)
  const fee = amount >= 199 ? 0 : shipping

  return amount + fee`,
  )
  .replace(
    '  const total = calculateTotal(cart)',
    `  if (!cart.items.length) {
    throw new Error('购物车为空')
  }

  const total = calculateTotal(cart)`,
  )
const entries = [
  ['src/orders/checkout.ts', 'M', before, after],
  [
    'src/orders/shipping.ts',
    'U',
    '',
    'export function freeShipping(total: number) {\n  return total >= 199\n}\n',
  ],
  ['src/components/OrderSummary.vue', 'M', '<span>订单合计</span>\n', '<span>应付金额（含运费）</span>\n'],
  [
    'tests/checkout.test.ts',
    'A',
    '',
    `test('discount', () => {
  expect(calculateTotal({
    subTotal: 200,
    discount: 210,
    shipping: 8,
  })).toBe(8)
})
`,
  ],
  [
    'src/service/OrderService.java',
    'M',
    'return order.total();\n',
    'return order.total().max(BigDecimal.ZERO);\n',
  ],
  ['src/model/ShippingRule.java', 'U', '', 'public record ShippingRule(int threshold, int fee) {}\n'],
  ['src/legacy/Coupon.java', 'D', 'public class Coupon {}\n', ''],
]
export function demo(round: number) {
  const content = new Map<string, Detail>()
  const files: FileChange[] = entries.map(([path, kind, prev, next], i) => {
    const ver = 'sample-' + i + '-' + (i === 0 ? round : 0)
    content.set(ver, {
      before: prev,
      after: i === 0 && round ? next.replace('>= 199', '>= ' + (199 + round * 10)) : next,
      identical: i === 2,
    })
    return {
      path,
      kind,
      version: ver,
      issue: '',
      staged: i === 2,
      unstaged: i !== 2 && i !== 3,
      committed: i === 3,
      stageVersion: i === 2 ? 'demoIndex' : '',
      digest: '',
      mode: next ? '100644' : '',
      oldMode: prev ? '100644' : '',
      headMode: '100644',
      indexMode: '100644',
    }
  })
  const reviews: Review[] = ['storefront-web', 'order-service'].map((root, i) => ({
    root: 'demo/' + root,
    base: 'main',
    refs: ['main'],
    branch: 'feature/checkout',
    files: i ? files.slice(4) : files.slice(0, 4),
  }))
  return { content, reviews }
}
