import { fireEvent, renderRouter, screen, waitFor } from 'expo-router/testing-library'
import { Platform, Vibration } from 'react-native'
import { buzz, setBuzz } from '../src/buzz'
import { kv } from '../src/storage'

jest.mock('../src/widgets/sync', () => ({ syncContinueWidget: jest.fn() }))
/* eslint-disable @typescript-eslint/no-require-imports */
const Look = require('../app/look').default

describe('a small vibration', () => {
  const was = Platform.OS
  let vibrate: jest.SpyInstance
  beforeEach(() => (vibrate = jest.spyOn(Vibration, 'vibrate').mockImplementation(() => undefined)))
  afterEach(() => {
    Platform.OS = was
    vibrate.mockRestore()
    setBuzz(false)
  })

  it('is off until it is switched on under Look, and kept', async () => {
    Platform.OS = 'android'
    buzz()
    expect(vibrate).not.toHaveBeenCalled()
    await renderRouter({ index: Look }, { initialUrl: '/' })
    fireEvent(screen.getByTestId('look-buzz'), 'valueChange', true)
    await waitFor(() => expect(kv.get('buzz', false)).toBe(true))
    buzz()
    expect(vibrate).toHaveBeenCalledWith(12)
  })

  it('is not offered on an iPhone', async () => {
    Platform.OS = 'ios'
    setBuzz(true)
    buzz()
    expect(vibrate).not.toHaveBeenCalled()
    await renderRouter({ index: Look }, { initialUrl: '/' })
    expect(screen.queryByTestId('look-buzz')).toBeNull()
  })
})
