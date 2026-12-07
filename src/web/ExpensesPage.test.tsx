import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Store } from '../server/store'
import { installTestServer } from '../test-server'
import { ExpensesPage } from './ExpensesPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function setup(userId: string) {
  const store = new Store()
  store.addUser({ id: 'ada', name: 'Ada Lovelace', role: 'employee' })
  store.addUser({ id: 'max', name: 'Max Planck', role: 'manager' })
  const taxi = store.addExpense({
    ownerId: 'ada',
    description: 'Taxi to the airport',
    amountCents: 4_250,
    currency: 'EUR',
    status: 'submitted',
    submittedAt: '2026-11-03T08:00:00Z',
    decidedBy: null
  })
  const server = installTestServer(store, userId)
  return { store, taxi, server }
}

describe('ExpensesPage', () => {
  it('lists the expenses with their amount and status', async () => {
    setup('ada')
    render(<ExpensesPage />)
    const row = (await screen.findByText('Taxi to the airport')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('€42.50')).toBeTruthy()
    expect(within(row as HTMLElement).getByText('Waiting for approval')).toBeTruthy()
    // Employees don't decide
    expect(screen.queryByRole('button', { name: /approve/i })).toBeNull()
  })

  it('lets a manager approve, showing what the API answered', async () => {
    const { store, taxi } = setup('max')
    render(<ExpensesPage />)
    await userEvent.click(await screen.findByRole('button', { name: /approve taxi/i }))
    expect(await screen.findByText('Approved')).toBeTruthy()
    expect(store.expenses.get(taxi.id)?.status).toBe('approved')
  })

  it('loads the next page on demand', async () => {
    const { store } = setup('max')
    for (let day = 1; day <= 26; day++) {
      store.addExpense({
        ownerId: 'ada',
        description: `Lunch ${day}`,
        amountCents: 1_000,
        currency: 'EUR',
        status: 'approved',
        submittedAt: `2026-10-${String(day).padStart(2, '0')}T12:00:00Z`,
        decidedBy: 'max'
      })
    }
    render(<ExpensesPage />)
    await screen.findByText('Taxi to the airport')
    expect(screen.queryByText('Lunch 1')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }))
    expect(await screen.findByText('Lunch 1')).toBeTruthy()
  })
})

describe('ExpensesPage, for finance', () => {
  function setupFinance(userId = 'fiona') {
    const { store, taxi, server } = setup(userId)
    store.addUser({ id: 'fiona', name: 'Fiona Shaw', role: 'finance' })
    const train = store.addExpense({
      ownerId: 'ada',
      description: 'Train to Lyon',
      amountCents: 12_850,
      currency: 'EUR',
      status: 'approved',
      submittedAt: '2026-11-02T09:00:00Z',
      decidedBy: 'max'
    })
    store.addExpense({
      ownerId: 'ada',
      description: 'Hotel in London',
      amountCents: 20_000,
      currency: 'GBP',
      status: 'approved',
      submittedAt: '2026-11-01T09:00:00Z',
      decidedBy: 'max'
    })
    return { store, taxi, train, server }
  }

  const outstandingRequests = (server: { requests: { url: string }[] }) =>
    server.requests.filter((request) => request.url === '/api/expenses/outstanding')

  it('marks an expense reimbursed and shows what is still owed, as the API answers it', async () => {
    const { store, train, server } = setupFinance()
    render(<ExpensesPage />)
    expect(await screen.findByText('Still owed: €128.50 · £200.00')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Mark Train to Lyon reimbursed' }))
    const row = screen.getByText('Train to Lyon').closest('tr') as HTMLElement
    expect(await within(row).findByText('Reimbursed')).toBeTruthy()
    expect(await screen.findByText('Still owed: £200.00')).toBeTruthy()
    expect(outstandingRequests(server)).toHaveLength(2)
    expect(store.payouts.map((payout) => payout.expenseId)).toEqual([train.id])
  })

  it('says so when someone else already paid it back', async () => {
    const { store, train } = setupFinance()
    render(<ExpensesPage />)
    const button = await screen.findByRole('button', { name: 'Mark Train to Lyon reimbursed' })
    // Paid from finance's scripts while the page was open
    const stored = store.expenses.get(train.id)
    if (stored) stored.status = 'reimbursed'
    await userEvent.click(button)
    expect((await screen.findByRole('alert')).textContent).toBe("An expense that is reimbursed can't become reimbursed")
    expect(store.payouts).toEqual([])
  })

  it.each(['max', 'ada'])('shows %s neither the total nor the button, and never asks for it', async (userId) => {
    const { server } = setupFinance(userId)
    render(<ExpensesPage />)
    await screen.findByText('Train to Lyon')
    expect(screen.queryByText(/still owed/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /reimbursed/i })).toBeNull()
    expect(outstandingRequests(server)).toEqual([])
  })
})
