import { describe, expect, it } from 'vitest'
import { createHandler } from './handlers'
import { Store, type StoredExpense } from './store'

const NOW = new Date('2026-11-10T12:00:00Z')

function setup() {
  const store = new Store()
  store.addUser({ id: 'ada', name: 'Ada', role: 'employee' })
  store.addUser({ id: 'bob', name: 'Bob', role: 'employee' })
  store.addUser({ id: 'max', name: 'Max', role: 'manager' })
  store.addUser({ id: 'fiona', name: 'Fiona', role: 'finance' })
  const handle = createHandler(store, () => NOW)
  const expense = (
    ownerId: string,
    submittedAt: string,
    more: Partial<Pick<StoredExpense, 'status' | 'amountCents' | 'currency'>> = {}
  ) =>
    store.addExpense({
      ownerId,
      description: 'Taxi',
      amountCents: 2_000,
      currency: 'EUR',
      status: 'submitted',
      submittedAt,
      decidedBy: more.status && more.status !== 'submitted' ? 'max' : null,
      ...more
    })
  return { store, handle, expense }
}

describe('GET /api/expenses', () => {
  it('shows employees their own expenses, and managers everyone’s, newest first', () => {
    const { handle, expense } = setup()
    const older = expense('ada', '2026-11-01T10:00:00Z')
    const newer = expense('bob', '2026-11-02T10:00:00Z')
    const asAda = handle({ method: 'GET', url: '/api/expenses', userId: 'ada' })
    expect((asAda.body as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([older.id])
    const asMax = handle({ method: 'GET', url: '/api/expenses', userId: 'max' })
    expect((asMax.body as { items: { id: string }[] }).items.map((item) => item.id)).toEqual([
      newer.id,
      older.id
    ])
  })

  it('pages 25 at a time', () => {
    const { handle, expense } = setup()
    for (let day = 1; day <= 30; day++) expense('ada', `2026-10-${String(day).padStart(2, '0')}T10:00:00Z`)
    const first = handle({ method: 'GET', url: '/api/expenses', userId: 'max' }).body as {
      items: unknown[]
      nextCursor: string | null
    }
    expect(first.items).toHaveLength(25)
    const second = handle({
      method: 'GET',
      url: `/api/expenses?cursor=${first.nextCursor}`,
      userId: 'max'
    }).body as { items: unknown[]; nextCursor: string | null }
    expect(second.items).toHaveLength(5)
    expect(second.nextCursor).toBeNull()
  })

  it('refuses anyone signed out', () => {
    const { handle } = setup()
    expect(handle({ method: 'GET', url: '/api/expenses' }).status).toBe(403)
  })
})

describe('POST /api/expenses/:id/approve and /reject', () => {
  it('lets a manager approve or reject a submitted expense, once', () => {
    const { handle, expense } = setup()
    const taxi = expense('ada', '2026-11-01T10:00:00Z')
    const approved = handle({ method: 'POST', url: `/api/expenses/${taxi.id}/approve`, userId: 'max' })
    expect(approved).toMatchObject({ status: 200, body: { status: 'approved', decidedBy: 'max' } })
    expect(handle({ method: 'POST', url: `/api/expenses/${taxi.id}/reject`, userId: 'max' }).status).toBe(409)
  })

  it("doesn't let employees decide, nor anyone decide on their own expense", () => {
    const { store, handle, expense } = setup()
    store.addUser({ id: 'mia', name: 'Mia', role: 'manager' })
    const taxi = expense('ada', '2026-11-01T10:00:00Z')
    expect(handle({ method: 'POST', url: `/api/expenses/${taxi.id}/approve`, userId: 'bob' }).status).toBe(403)
    const own = expense('mia', '2026-11-01T10:00:00Z')
    expect(handle({ method: 'POST', url: `/api/expenses/${own.id}/approve`, userId: 'mia' }).status).toBe(403)
  })
})

describe('POST /api/expenses/:id/reimburse', () => {
  const reimburse = (handle: ReturnType<typeof setup>['handle'], id: string, userId: string) =>
    handle({ method: 'POST', url: `/api/expenses/${id}/reimburse`, userId })

  it('lets finance pay an approved expense back, adding its payout to the ledger', () => {
    const { store, handle, expense } = setup()
    const hotel = expense('ada', '2026-11-01T10:00:00Z', { status: 'approved', amountCents: 18_400, currency: 'GBP' })
    const other = expense('bob', '2026-11-02T10:00:00Z', { status: 'approved' })
    const response = reimburse(handle, hotel.id, 'fiona')
    expect(response).toMatchObject({ status: 200, body: { id: hotel.id, status: 'reimbursed', decidedBy: 'max' } })
    expect(store.payouts).toEqual([
      {
        expenseId: hotel.id,
        payeeId: 'ada',
        amountCents: 18_400,
        currency: 'GBP',
        paidBy: 'fiona',
        paidAt: NOW.toISOString()
      }
    ])
    expect(store.expenses.get(other.id)?.status).toBe('approved')
  })

  it('pays an expense back only once', () => {
    const { store, handle, expense } = setup()
    const taxi = expense('ada', '2026-11-01T10:00:00Z', { status: 'approved' })
    expect(reimburse(handle, taxi.id, 'fiona').status).toBe(200)
    expect(reimburse(handle, taxi.id, 'fiona').status).toBe(409)
    expect(store.payouts).toHaveLength(1)
  })

  it.each(['submitted', 'rejected'] as const)('refuses a %s expense, paying nothing', (status) => {
    const { store, handle, expense } = setup()
    const taxi = expense('ada', '2026-11-01T10:00:00Z', { status })
    expect(reimburse(handle, taxi.id, 'fiona').status).toBe(409)
    expect(store.expenses.get(taxi.id)?.status).toBe(status)
    expect(store.payouts).toEqual([])
  })

  it('answers 404 for an expense that does not exist', () => {
    const { store, handle } = setup()
    expect(reimburse(handle, 'exp_404', 'fiona').status).toBe(404)
    expect(store.payouts).toEqual([])
  })

  it('lets only finance pay back, and nobody their own expense', () => {
    const { store, handle, expense } = setup()
    store.addUser({ id: 'fred', name: 'Fred', role: 'finance' })
    const taxi = expense('ada', '2026-11-01T10:00:00Z', { status: 'approved' })
    expect(reimburse(handle, taxi.id, 'max').status).toBe(403)
    expect(reimburse(handle, taxi.id, 'ada').status).toBe(403)
    const own = expense('fiona', '2026-11-01T10:00:00Z', { status: 'approved' })
    expect(reimburse(handle, own.id, 'fiona').status).toBe(403)
    expect(store.payouts).toEqual([])
    expect(store.expenses.get(taxi.id)?.status).toBe('approved')
    expect(reimburse(handle, own.id, 'fred').status).toBe(200)
    expect(store.payouts.map((payout) => payout.payeeId)).toEqual(['fiona'])
  })
})

describe('GET /api/expenses/outstanding', () => {
  const outstanding = (handle: ReturnType<typeof setup>['handle'], userId = 'fiona') =>
    handle({ method: 'GET', url: '/api/expenses/outstanding', userId })

  it('is empty when nothing is owed', () => {
    const { handle, expense } = setup()
    expense('ada', '2026-11-01T10:00:00Z')
    expect(outstanding(handle)).toEqual({ status: 200, body: { totals: [] } })
  })

  it('totals approved expenses per currency, leaving out the rest', () => {
    const { handle, expense } = setup()
    expense('ada', '2026-11-01T10:00:00Z', { status: 'approved', amountCents: 1_000, currency: 'GBP' })
    expense('bob', '2026-11-01T10:00:00Z', { status: 'approved', amountCents: 2_500, currency: 'EUR' })
    expense('ada', '2026-11-02T10:00:00Z', { status: 'approved', amountCents: 500, currency: 'EUR' })
    // Finance's own expenses are owed too
    expense('fiona', '2026-11-02T10:00:00Z', { status: 'approved', amountCents: 100, currency: 'EUR' })
    expense('ada', '2026-11-03T10:00:00Z', { status: 'submitted', amountCents: 9_000 })
    expense('ada', '2026-11-03T10:00:00Z', { status: 'rejected', amountCents: 9_000 })
    expense('ada', '2026-11-03T10:00:00Z', { status: 'reimbursed', amountCents: 9_000 })
    expect(outstanding(handle).body).toEqual({
      totals: [
        { currency: 'EUR', amountCents: 3_100 },
        { currency: 'GBP', amountCents: 1_000 }
      ]
    })
  })

  it('counts every approved expense, not just the first page of the list', () => {
    const { handle, expense } = setup()
    for (let day = 1; day <= 30; day++) {
      expense('ada', `2026-10-${String(day).padStart(2, '0')}T10:00:00Z`, { status: 'approved', amountCents: 100 })
    }
    expect(outstanding(handle).body).toEqual({ totals: [{ currency: 'EUR', amountCents: 3_000 }] })
  })

  it('goes down as expenses are paid back', () => {
    const { handle, expense } = setup()
    const taxi = expense('ada', '2026-11-01T10:00:00Z', { status: 'approved', amountCents: 2_000 })
    const lunch = expense('bob', '2026-11-01T10:00:00Z', { status: 'approved', amountCents: 700 })
    const hotel = expense('bob', '2026-11-01T10:00:00Z', { status: 'approved', amountCents: 300, currency: 'USD' })
    handle({ method: 'POST', url: `/api/expenses/${taxi.id}/reimburse`, userId: 'fiona' })
    expect(outstanding(handle).body).toEqual({
      totals: [
        { currency: 'EUR', amountCents: 700 },
        { currency: 'USD', amountCents: 300 }
      ]
    })
    handle({ method: 'POST', url: `/api/expenses/${lunch.id}/reimburse`, userId: 'fiona' })
    handle({ method: 'POST', url: `/api/expenses/${hotel.id}/reimburse`, userId: 'fiona' })
    expect(outstanding(handle).body).toEqual({ totals: [] })
  })

  it('is only for finance', () => {
    const { handle } = setup()
    expect(outstanding(handle, 'max').status).toBe(403)
    expect(outstanding(handle, 'ada').status).toBe(403)
  })
})
