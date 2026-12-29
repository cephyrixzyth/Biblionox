import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import * as SecureStore from 'expo-secure-store'
import { LockScreen, LockSetting } from '../src/LockScreen'
import { appMoved, forgetLock, GRACE_MS } from '../src/lock'
import { kv } from '../src/storage'

const signOut = jest.fn(async () => undefined)
const App = () => (
  <>
    <LockScreen onSignOut={signOut} />
    <LockSetting />
  </>
)
afterEach(async () => {
  jest.restoreAllMocks()
  await act(() => forgetLock())
})

const turnOn = async () => {
  await render(<App />)
  await fireEvent(screen.getByTestId('lock-setting'), 'valueChange', true)
  await waitFor(() => expect(kv.get('lock.on', false)).toBe(true))
}
const move = (to: string, at: number) => act(async () => appMoved(to, at))

// The first test also waits for the app's code to be compiled.
jest.setTimeout(30_000)

describe('app lock', () => {
  it('covers the app while it is away, and locks only after a minute', async () => {
    await turnOn()
    expect(screen.queryByTestId('lock-screen')).toBeNull()
    await move('background', 1000)
    expect(screen.getByTestId('lock-screen')).toBeTruthy()
    await move('active', 1000 + GRACE_MS - 1)
    expect(screen.queryByTestId('lock-screen')).toBeNull()

    const read = jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValue(new Error('cancelled'))
    await move('background', 1000)
    await move('active', 1000 + GRACE_MS)
    // Asks by itself; when that is refused it stays shut until the button is pressed.
    await waitFor(() => expect(screen.getByTestId('lock-error')).toBeTruthy())
    expect(read).toHaveBeenCalledTimes(1)
    expect(read.mock.calls[0][1]).toMatchObject({ requireAuthentication: true })
    // The check takes the front for a moment; that neither opens nor asks again.
    await move('inactive', 1)
    await move('active', 2)
    expect(read).toHaveBeenCalledTimes(1)
    read.mockResolvedValue('open')
    await fireEvent.press(screen.getByTestId('unlock'))
    await waitFor(() => expect(screen.queryByTestId('lock-screen')).toBeNull())
  })

  it('says what to do when the phone’s fingerprints have changed, and lets the person sign out', async () => {
    await turnOn()
    jest.spyOn(SecureStore, 'getItemAsync').mockResolvedValue(null)
    await move('background', 1)
    await move('active', 1 + GRACE_MS)
    expect(await screen.findByText(/fingerprints on this phone have changed/)).toBeTruthy()
    await fireEvent.press(screen.getByTestId('lock-sign-out'))
    expect(signOut).toHaveBeenCalled()
  })

  it('stays off when the first check fails, and needs one to be turned off', async () => {
    const read = jest.spyOn(SecureStore, 'getItemAsync').mockRejectedValue(new Error('no'))
    await render(<App />)
    await fireEvent(screen.getByTestId('lock-setting'), 'valueChange', true)
    expect(await screen.findByTestId('lock-setting-error')).toBeTruthy()
    expect(kv.get('lock.on', false)).toBe(false)
    read.mockResolvedValue('open')
    await fireEvent(screen.getByTestId('lock-setting'), 'valueChange', true)
    await waitFor(() => expect(kv.get('lock.on', false)).toBe(true))
    read.mockRejectedValue(new Error('no'))
    await fireEvent(screen.getByTestId('lock-setting'), 'valueChange', false)
    await waitFor(() => expect(screen.getByTestId('lock-setting-error')).toBeTruthy())
    expect(kv.get('lock.on', false)).toBe(true)
  })

  it('is not offered on a phone without a face or fingerprint set up', async () => {
    jest.spyOn(SecureStore, 'canUseBiometricAuthentication').mockReturnValue(false)
    await render(<App />)
    expect(screen.queryByTestId('lock-setting')).toBeNull()
  })
})
