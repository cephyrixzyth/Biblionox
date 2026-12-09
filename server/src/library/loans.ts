import { Op } from 'sequelize'
import { Holding, Loan } from '../model/index.js'

export async function lend(holdingId: string, borrower: string, dueAt?: Date, note?: string, contact?: string) {
  const holding = await Holding.findByPk(holdingId)
  if (!holding) throw new Error('Holding not found')
  if (holding.get('kind') !== 'physical') throw new Error('Only physical copies can be lent')
  const open = await Loan.findOne({ where: { holdingId, returnedAt: null } })
  if (open) throw new Error('This copy is already on loan')
  return Loan.create({ holdingId, borrower, dueAt, note, contact, outAt: new Date() })
}

export async function returnLoan(loanId: string, at = new Date()) {
  const loan = await Loan.findByPk(loanId)
  if (!loan) throw new Error('Loan not found')
  if (loan.get('returnedAt')) throw new Error('This loan is already returned')
  loan.set('returnedAt', at)
  return loan.save()
}

export async function overdueLoans(now = new Date()) {
  return Loan.findAll({ where: { returnedAt: null, dueAt: { [Op.lt]: now } }, order: [['dueAt', 'ASC']] })
}

/** Loans due within the window that haven't had a reminder since `remindEvery` ago. */
export async function loansNeedingReminder(now = new Date(), windowMs = 86_400_000, remindEveryMs = 7 * 86_400_000) {
  return Loan.findAll({
    where: {
      returnedAt: null,
      dueAt: { [Op.lt]: new Date(now.getTime() + windowMs) },
      [Op.or]: [{ remindedAt: null }, { remindedAt: { [Op.lt]: new Date(now.getTime() - remindEveryMs) } }]
    },
    order: [['dueAt', 'ASC']]
  })
}
