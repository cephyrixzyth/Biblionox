import { fireEvent, render, screen, waitFor } from '@testing-library/react-native'
import * as Notifications from 'expo-notifications'
import { AlarmSetting } from '../src/AlarmSetting'
import { readTime, savedAlarm, setAlarm, stopAlarm } from '../src/alarm'
import { appPathFor } from '../src/links'

const schedule = jest.mocked(Notifications.scheduleNotificationAsync)
const cancelled = jest.mocked(Notifications.cancelScheduledNotificationAsync)
beforeEach(async () => {
  await stopAlarm()
  jest.clearAllMocks()
})

// The first test also waits for the app's code to be compiled.
jest.setTimeout(30_000)

describe('the alarm', () => {
  it('reads a time as people type it', () => {
    expect(['7:30', '07.30', '730', '7', '23:59', ' 0:05 '].map(readTime)).toEqual(['07:30', '07:30', '07:30', '07:00', '23:59', '00:05'])
    expect(['24:00', '7:60', 'soon', '', '7:3:0'].map(readTime)).toEqual([null, null, null, null, null])
  })

  it('rings on the days picked, and a tap goes on with the book', async () => {
    await render(<AlarmSetting />)
    await fireEvent.press(screen.getByTestId('open-alarm'))
    await fireEvent.changeText(screen.getByTestId('alarm-time'), 'later')
    await fireEvent.press(screen.getByTestId('save-alarm'))
    expect(screen.getByTestId('alarm-error')).toBeTruthy()
    expect(schedule).not.toHaveBeenCalled()

    await fireEvent.changeText(screen.getByTestId('alarm-time'), '6:45')
    for (const day of [0, 2, 3, 4, 5]) await fireEvent.press(screen.getByTestId(`alarm-day-${day}`))
    await fireEvent.press(screen.getByTestId('save-alarm'))
    await waitFor(() => expect(screen.getByTestId('open-alarm')).toBeTruthy())
    expect(schedule.mock.calls.map(([r]) => r.trigger)).toEqual([1, 6].map((day) => expect.objectContaining({ type: 'weekly', weekday: day + 1, hour: 6, minute: 45 })))
    expect(appPathFor((schedule.mock.calls[0][0].content.data as { link: string }).link)).toBe('/resume')
    expect(savedAlarm()).toEqual({ time: '06:45', days: [1, 6] })
  })

  it('takes the old times away before new ones, and all of them when it is turned off', async () => {
    await setAlarm({ time: '07:00', days: [1] })
    expect(cancelled).toHaveBeenCalledTimes(7)
    await stopAlarm()
    expect(cancelled).toHaveBeenCalledTimes(14)
    expect(savedAlarm()).toBeNull()
  })

  it('says so when notifications are not allowed', async () => {
    jest.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({ status: 'denied' } as never)
    jest.mocked(Notifications.requestPermissionsAsync).mockResolvedValueOnce({ status: 'denied' } as never)
    await expect(setAlarm({ time: '07:00', days: [1] })).rejects.toThrow('Allow notifications')
    expect(savedAlarm()).toBeNull()
  })
})
