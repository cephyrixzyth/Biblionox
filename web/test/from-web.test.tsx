import { describe, expect, it } from 'vitest'
import { bookmark, pendingShared, sharedAddress, takeShared } from '../src/web/shared'

describe('an address shared to the app', () => {
  it('is found wherever the phone puts it, and nothing else is taken for one', () => {
    expect(sharedAddress('?save=https%3A%2F%2Fpost.example%2Fa%3Fb%3D1')).toBe('https://post.example/a?b=1')
    expect(sharedAddress('?title=Lamp&text=The%20Last%20Lamp%20https%3A%2F%2Fpost.example%2Fa')).toBe('https://post.example/a')
    expect(sharedAddress('?save=javascript:alert(1)')).toBeNull()
    expect(sharedAddress('?code=abc')).toBeNull()
  })

  it('waits for the page that saves articles, once', () => {
    window.history.replaceState(null, '', '/?save=https%3A%2F%2Fpost.example%2Fa')
    takeShared()
    expect(window.location.search + window.location.hash).toBe('#/from-web')
    expect([pendingShared(), pendingShared()]).toEqual(['https://post.example/a', ''])
    expect(bookmark('https://books.example')).toBe('javascript:void(open("https://books.example/?save="+encodeURIComponent(location.href)))')
  })
})
