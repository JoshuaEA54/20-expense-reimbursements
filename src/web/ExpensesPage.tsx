import { useEffect, useState } from 'react'
import type { Expense, Outstanding, User } from '../shared/types'
import {
  ApiError,
  approveExpense,
  getMe,
  getOutstanding,
  listExpenses,
  reimburseExpense,
  rejectExpense
} from './api'
import { formatDate, formatMoney } from './format'

const STATUS_LABELS: Record<Expense['status'], string> = {
  submitted: 'Waiting for approval',
  approved: 'Approved',
  rejected: 'Rejected',
  reimbursed: 'Reimbursed'
}

// The expenses the user can see, newest first, with "Load more" for the next page. Managers
// and finance approve or reject submitted ones from here. Finance also sees how much is still
// owed and marks approved expenses as reimbursed.
export function ExpensesPage() {
  const [me, setMe] = useState<User | null>(null)
  const [expenses, setExpenses] = useState<Expense[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [outstanding, setOutstanding] = useState<Outstanding | null>(null)

  useEffect(() => {
    Promise.all([getMe(), listExpenses(null)])
      .then(async ([user, page]) => {
        // Only finance may ask what is owed
        if (user.role === 'finance') setOutstanding(await getOutstanding())
        setMe(user)
        setExpenses(page.items)
        setNextCursor(page.nextCursor)
      })
      .catch(() => setError('The expenses could not be loaded. Reload the page.'))
  }, [])

  const loadMore = async () => {
    if (!nextCursor) return
    try {
      const page = await listExpenses(nextCursor)
      setExpenses((current) => [...current, ...page.items])
      setNextCursor(page.nextCursor)
    } catch {
      setError('More expenses could not be loaded. Try again.')
    }
  }

  // Shows the expense as the API answered. Says whether it went through.
  const act = async (id: string, action: (id: string) => Promise<Expense>) => {
    setBusy(id)
    setError(null)
    try {
      const updated = await action(id)
      setExpenses((current) => current.map((expense) => (expense.id === id ? updated : expense)))
      return true
    } catch (caught) {
      setError(caught instanceof ApiError ? caught.message : 'That did not work. Try again.')
      return false
    } finally {
      setBusy(null)
    }
  }

  // Paying one back changes what is owed: ask the API again rather than work it out here
  const reimburse = async (id: string) => {
    if (!(await act(id, reimburseExpense))) return
    try {
      setOutstanding(await getOutstanding())
    } catch {
      setError('What is still owed could not be loaded. Reload the page.')
    }
  }

  if (!me) return <p>{error ?? 'Loading…'}</p>
  const decides = me.role !== 'employee'
  const pays = me.role === 'finance'

  return (
    <main>
      <h1>Expenses</h1>
      {pays && outstanding && (
        <p>
          Still owed:{' '}
          {outstanding.totals.length === 0
            ? 'Nothing owed'
            : outstanding.totals.map((total) => formatMoney(total.amountCents, total.currency)).join(' · ')}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      <table>
        <thead>
          <tr>
            <th>Submitted</th>
            <th>Who</th>
            <th>What</th>
            <th>Amount</th>
            <th>Status</th>
            {decides && <th>Actions</th>}
          </tr>
        </thead>
        <tbody>
          {expenses.map((expense) => (
            <tr key={expense.id}>
              <td>{formatDate(expense.submittedAt)}</td>
              <td>{expense.ownerName}</td>
              <td>{expense.description}</td>
              <td>{formatMoney(expense.amountCents, expense.currency)}</td>
              <td>{STATUS_LABELS[expense.status]}</td>
              {decides && (
                <td>
                  {expense.status === 'submitted' && expense.ownerId !== me.id && (
                    <>
                      <button
                        type="button"
                        aria-label={`Approve ${expense.description}`}
                        disabled={busy === expense.id}
                        onClick={() => act(expense.id, approveExpense)}
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        aria-label={`Reject ${expense.description}`}
                        disabled={busy === expense.id}
                        onClick={() => act(expense.id, rejectExpense)}
                      >
                        Reject
                      </button>
                    </>
                  )}
                  {pays && expense.status === 'approved' && expense.ownerId !== me.id && (
                    <button
                      type="button"
                      aria-label={`Mark ${expense.description} reimbursed`}
                      disabled={busy === expense.id}
                      onClick={() => reimburse(expense.id)}
                    >
                      Mark reimbursed
                    </button>
                  )}
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      {nextCursor && (
        <button type="button" onClick={loadMore}>
          Load more
        </button>
      )}
    </main>
  )
}
