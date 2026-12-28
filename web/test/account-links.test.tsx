import type { BiblionoxClient } from '@biblionox/api-client'
import { ApiError } from '@biblionox/api-client'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { LinkPage } from '../src/account/LinkPage'
import { Login } from '../src/pages/Login'
import { parseRoute } from '../src/router'

afterEach(cleanup)

const fill = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
const fake = (methods: object) => methods as unknown as BiblionoxClient

it('reads one-time links from the address', () => {
  expect(parseRoute('#/reset/abc_-1')).toEqual({ name: 'link', kind: 'reset', code: 'abc_-1' })
  expect(parseRoute('#/invite/abc')).toEqual({ name: 'link', kind: 'invite', code: 'abc' })
  expect(parseRoute('#/invite')).toEqual({ name: 'home' })
})

it('sets a new password, once both fields agree', async () => {
  const resetPassword = vi.fn(async () => ({ username: 'ada' }))
  render(<LinkPage client={fake({ checkResetLink: async () => ({ username: 'ada' }), resetPassword })} kind="reset" code="abc" onSignedIn={() => undefined} />)
  expect(await screen.findByText(/account ada/)).toBeTruthy()
  fill(/^Password \(8/, 'long enough')
  fill('Password again', 'something else')
  fireEvent.click(screen.getByRole('button', { name: 'Save password' }))
  expect(screen.getByRole('alert').textContent).toMatch(/don't match/)
  expect(resetPassword).not.toHaveBeenCalled()
  fill('Password again', 'long enough')
  fireEvent.click(screen.getByRole('button', { name: 'Save password' }))
  expect((await screen.findByRole('status')).textContent).toMatch(/changed/)
  expect(resetPassword).toHaveBeenCalledWith('abc', 'long enough')
})

it('signs in with the account an invitation made, and says when a link is gone', async () => {
  const onSignedIn = vi.fn()
  const acceptInvite = vi.fn(async () => ({ token: 't', user: { id: '1' } }))
  render(<LinkPage client={fake({ checkInvite: async () => ({ role: 'user' }), acceptInvite })} kind="invite" code="abc" onSignedIn={onSignedIn} />)
  await screen.findByLabelText('Username')
  fill('Username', 'cousin')
  fill(/^Password \(8/, 'long enough')
  fill('Password again', 'long enough')
  fireEvent.click(screen.getByRole('button', { name: 'Make my account' }))
  await waitFor(() => expect(onSignedIn).toHaveBeenCalledWith('t', { id: '1' }))
  expect(acceptInvite).toHaveBeenCalledWith('abc', 'cousin', 'long enough')
  cleanup()
  render(<LinkPage client={fake({ checkInvite: async () => Promise.reject(new ApiError(410, 'gone')) })} kind="invite" code="abc" onSignedIn={onSignedIn} />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/withdrawn/)
})

it('offers a reset by mail, or points to an admin when the server has no mail', async () => {
  const forgotPassword = vi.fn(async () => ({ ok: true }))
  const client = (reset: boolean) => fake({ setupNeeded: async () => false, about: async () => ({}), signInMethods: async () => ({ password: true, sso: null, proxy: false, reset }), forgotPassword })
  render(<Login client={client(true)} onSignedIn={() => undefined} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Forgot your password?' }))
  fireEvent.change(await screen.findByLabelText('Username or email address'), { target: { value: 'ada' } })
  fireEvent.click(screen.getByRole('button', { name: 'Send the link' }))
  expect((await screen.findByRole('status')).textContent).toMatch(/If there is an account/)
  expect(forgotPassword).toHaveBeenCalledWith('ada')
  cleanup()
  render(<Login client={client(false)} onSignedIn={() => undefined} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Forgot your password?' }))
  expect(await screen.findByText(/can't send mail/)).toBeTruthy()
})

it('opens the account page at the session a notification is about', () => {
  expect(parseRoute('#/account/session/s1')).toEqual({ name: 'session', id: 's1' })
  expect(parseRoute('#/account')).toEqual({ name: 'page', page: 'account' })
})
