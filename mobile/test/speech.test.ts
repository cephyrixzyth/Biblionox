import * as Speech from 'expo-speech'
import { phoneSpeaker, speechParts, voicesFor } from '../src/reader/speech'

jest.mock('expo-speech', () => ({ speak: jest.fn(), stop: jest.fn(async () => undefined), getAvailableVoicesAsync: jest.fn() }))
const speak = jest.mocked(Speech.speak)
const lastOptions = () => speak.mock.calls[speak.mock.calls.length - 1][1]!

beforeEach(() => jest.clearAllMocks())

it('splits a sentence that is too long for the phone at spaces, losing nothing', () => {
  const text = Array.from({ length: 900 }, (_, i) => `word${i}`).join(' ')
  const parts = speechParts(text, 1000)
  expect(parts.every((p) => p.length <= 1000)).toBe(true)
  expect(parts.join(' ')).toBe(text)
  expect(speechParts('x'.repeat(2500), 1000).map((p) => p.length)).toEqual([1000, 1000, 500])
})

it('answers once the sentence is spoken, in the book language unless a voice is chosen', () => {
  const said = jest.fn()
  const settings = { voice: null as string | null, rate: 1.5 }
  const s = phoneSpeaker(() => settings, said)
  s.say(1, 'A lantern.', 'en')
  expect(speak).toHaveBeenCalledWith('A lantern.', expect.objectContaining({ rate: 1.5, language: 'en' }))
  expect(said).not.toHaveBeenCalled()
  lastOptions().onDone!()
  expect(said).toHaveBeenCalledWith(1)
  settings.voice = 'voice-7'
  s.say(2, 'Next.', 'en')
  expect(lastOptions().voice).toBe('voice-7')
  lastOptions().onError!(new Error('no engine'))
  expect(said).toHaveBeenLastCalledWith(2, 'no engine')
})

it('ignores a late answer from a sentence that was stopped', () => {
  const said = jest.fn()
  const s = phoneSpeaker(() => ({ voice: null, rate: 1 }), said)
  s.say(1, 'Old.', null)
  const old = lastOptions()
  s.hush()
  expect(Speech.stop).toHaveBeenCalled()
  s.say(2, 'New.', null)
  old.onDone!()
  expect(said).not.toHaveBeenCalled()
})

it('lists voices for the language of the book, better ones first', async () => {
  const v = (identifier: string, language: string, quality: string) => ({ identifier, name: identifier, language, quality })
  jest.mocked(Speech.getAvailableVoicesAsync).mockResolvedValue([v('a', 'en-US', 'Default'), v('b', 'en_GB', 'Enhanced'), v('c', 'es-ES', 'Default')] as never)
  expect((await voicesFor('en')).map((x) => x.identifier)).toEqual(['b', 'a'])
  expect(await voicesFor('cy')).toHaveLength(3)
})
