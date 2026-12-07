// What the API sends and the page reads

export type Role = 'employee' | 'manager' | 'finance'

export type User = { id: string; name: string; role: Role }

export type Currency = 'EUR' | 'GBP' | 'USD'

export type ExpenseStatus = 'submitted' | 'approved' | 'rejected' | 'reimbursed'

export type Expense = {
  id: string
  ownerId: string
  ownerName: string
  description: string
  // Integer cents, in `currency`
  amountCents: number
  currency: Currency
  status: ExpenseStatus
  submittedAt: string
  // Who approved or rejected it, once someone did
  decidedBy: string | null
}

// One page of a list; `nextCursor` is null on the last one
export type Page<T> = { items: T[]; nextCursor: string | null }

// What the company still owes: approved expenses not yet reimbursed, one total per currency
export type Outstanding = { totals: { currency: Currency; amountCents: number }[] }
