/**
 * Turns a link from the server (a web app path such as "#/work/<id>") into a screen of this app.
 * Paths with no phone screen open the notification list.
 */
export function appPathFor(link: string | null | undefined): string {
  const parts = (link ?? '').replace(/^#?\/?/, '').split('/').filter(Boolean).map(decodeURIComponent)
  switch (parts[0]) {
    case 'work':
      return parts[1] ? `/book/${encodeURIComponent(parts[1])}` : '/library'
    case 'read':
      return parts[1] ? `/book/${encodeURIComponent(parts[1])}` : '/library'
    // From the alarm on this phone.
    case 'resume':
      return '/resume'
    case 'requests':
      return '/requests'
    case 'library':
      return '/library'
    case 'community':
      return '/community'
    case 'achievements':
      return '/achievements'
    case 'search':
      return parts[1] ? `/search?q=${encodeURIComponent(parts.slice(1).join('/'))}` : '/search'
    case undefined:
    case 'home':
      return '/'
    default:
      return '/notifications'
  }
}

/** Maps a feature name Google Assistant passes to a screen. */
export function featurePath(feature: string | undefined): string {
  const f = (feature ?? '').toLowerCase()
  if (/resume|continue|listen|audiobook/.test(f)) return '/resume'
  if (/download|offline|saved/.test(f)) return '/downloads'
  if (/notification|alert/.test(f)) return '/notifications'
  if (/search|find/.test(f)) return '/search'
  if (/request/.test(f)) return '/requests'
  if (/communit|recommend|together/.test(f)) return '/community'
  if (/achievement|badge/.test(f)) return '/achievements'
  if (/library|books/.test(f)) return '/library'
  return '/'
}

