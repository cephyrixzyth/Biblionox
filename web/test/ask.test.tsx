import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { askSecret, confirmRemove, splitQuestion, tell } from '../src/components/ask'

afterEach(cleanup)

/** Opens a question and hands back its answer-to-be. */
async function open<T>(ask: () => Promise<T>) {
  let answer!: Promise<T>
  await act(async () => {
    answer = ask()
  })
  return { answer }
}

describe('question boxes', () => {
  it('takes the question as the heading and the rest as the detail', () => {
    expect(splitQuestion('Remove "Cosy"? The books stay.')).toEqual(['Remove "Cosy"?', 'The books stay.'])
    expect(splitQuestion('Sign out everywhere?')).toEqual(['Sign out everywhere?', ''])
    // Spanish opens a question as well as closing it.
    expect(splitQuestion('¿Quitar "Cosy"? Los libros se quedan.')).toEqual(['¿Quitar "Cosy"?', 'Los libros se quedan.'])
  })

  it('goes ahead only on the named button, and starts on Cancel', async () => {
    const yes = await open(() => confirmRemove('Remove "Cosy"? The books stay.', 'Remove shelf'))
    expect(screen.getByRole('dialog', { name: 'Remove "Cosy"?' })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.click(screen.getByRole('button', { name: 'Remove shelf' }))
    expect(await yes.answer).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()

    const no = await open(() => confirmRemove('Remove "Cosy"?', 'Remove shelf'))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(await no.answer).toBe(false)
  })

  it('tells an empty answer from a cancelled one', async () => {
    const empty = await open(() => askSecret('PIN', 'Leave', { optional: true }))
    fireEvent.click(screen.getByRole('button', { name: 'Leave' }))
    expect(await empty.answer).toBe('')
    const gone = await open(() => askSecret('PIN', 'Leave', { optional: true }))
    fireEvent(screen.getByRole('dialog'), new Event('cancel', { cancelable: true }))
    expect(await gone.answer).toBeNull()
  })

  it('has only OK on a message, and gives the focus back', async () => {
    const from = document.body.appendChild(document.createElement('button'))
    from.focus()
    const { answer } = await open(() => tell('Wrong PIN'))
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toContain('OK')
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await answer
    expect(document.activeElement).toBe(from)
    from.remove()
  })
})
