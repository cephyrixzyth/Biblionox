import { act, renderHook, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { useCast } from '../src/player/cast'

const player = (remote: object | undefined) => ({ current: { remote } as unknown as HTMLAudioElement })

it('offers nothing where the browser cannot send sound elsewhere', () => {
  expect(renderHook(() => useCast(player(undefined), true)).result.current.available).toBe(false)
})
it('offers it where the browser only says when asked, and closing its list is no error', async () => {
  const remote = Object.assign(new EventTarget(), {
    state: 'disconnected',
    watchAvailability: vi.fn().mockRejectedValue(Object.assign(new Error(), { name: 'NotSupportedError' })),
    cancelWatchAvailability: vi.fn().mockResolvedValue(undefined),
    prompt: vi.fn().mockRejectedValue(Object.assign(new Error(), { name: 'NotAllowedError' }))
  })
  const ref = player(remote)
  const { result } = renderHook(() => useCast(ref, true))
  await waitFor(() => expect(result.current.available).toBe(true))
  await act(() => result.current.choose())
  expect(remote.prompt).toHaveBeenCalled()
  remote.prompt.mockRejectedValue(new Error('No network'))
  await expect(result.current.choose()).rejects.toThrow('No network')
})
