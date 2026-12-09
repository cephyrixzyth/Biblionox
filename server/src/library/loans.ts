import { Op } from 'sequelize'
import { Holding, Loan } from '../model/index.js'

export async function lend(holdingId: string, borrower: string, dueAt?: Date, note?: string) {
  const holding = await Holding.findByPk(holdingId)
  if (!holding) throw new Error('Holding not found')
  if (holding.get('kind') !== 'physical') throw new Error('Only physical copies can be lent')
  const open = await Loan.findOne({ where: { holdingId, returnedAt: null } })
  if (open) throw new Error('This copy is already on loan')
  return Loan.create({ holdingId, borrower, dueAt, note, outAt: new Date() })
}

export async function returnLoan(loanId: string, at = new Date()) {
  const loan = await Loan.findByPk(loanId)
  if (!loan) throw new Error('Loan not found')
  loan.set('returnedAt', at)
  return loan.save()
}

export async function overdueLoans(now = new Date()) {
  return Loan.findAll({ where: { returnedAt: null, dueAt: { [Op.lt]: now } }, order: [['dueAt', 'ASC']] })
}
