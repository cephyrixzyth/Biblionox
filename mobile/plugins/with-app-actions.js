// Android App Actions: lets Google Assistant open Biblionox features ("open downloads in
// Biblionox", "search Biblionox for dune") and adds the same entries as static app shortcuts.
// Writes res/xml/shortcuts.xml and points the launcher activity at it. Every action is a deep
// link the app already handles (see app/search.tsx, app/resume.tsx).
const { AndroidConfig, withAndroidManifest, withDangerousMod } = require('expo/config-plugins')
const fs = require('node:fs')
const path = require('node:path')


function shortcutsXml(scheme, pkg, features) {
  const shortcut = (f) => `
  <shortcut android:shortcutId="${f.id}" android:enabled="true" android:shortcutShortLabel="@string/app_action_${f.id}">
    <intent android:action="android.intent.action.VIEW" android:targetPackage="${pkg}" android:targetClass="${pkg}.MainActivity" android:data="${scheme}://${f.path}" />
    <capability-binding android:key="actions.intent.OPEN_APP_FEATURE">
      <parameter-binding android:key="feature" android:value="@array/app_action_${f.id}_names" />
    </capability-binding>
  </shortcut>`
  return `<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
  <capability android:name="actions.intent.OPEN_APP_FEATURE">
    <intent android:action="android.intent.action.VIEW" android:targetPackage="${pkg}" android:targetClass="${pkg}.MainActivity">
      <url-template android:value="${scheme}://feature{?feature}" />
      <parameter android:name="feature" android:key="feature" />
    </intent>
  </capability>
  <capability android:name="actions.intent.GET_THING">
    <intent android:action="android.intent.action.VIEW" android:targetPackage="${pkg}" android:targetClass="${pkg}.MainActivity">
      <url-template android:value="${scheme}://search{?q}" />
      <parameter android:name="thing.name" android:key="q" />
    </intent>
  </capability>
${features.map(shortcut).join('\n')}
</shortcuts>
`
}

const FEATURES = [
  { id: 'resume', path: 'resume', label: 'Resume listening', names: ['resume listening', 'my audiobook', 'continue listening'] },
  { id: 'downloads', path: 'downloads', label: 'Downloads', names: ['downloads', 'offline books', 'saved books'] },
  { id: 'notifications', path: 'notifications', label: 'Notifications', names: ['notifications', 'alerts'] }
]

const xmlEscape = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')

module.exports = function withAppActions(config) {
  config = withDangerousMod(config, [
    'android',
    async (c) => {
      const res = path.join(c.modRequest.platformProjectRoot, 'app/src/main/res')
      const pkg = c.android?.package
      const scheme = Array.isArray(c.scheme) ? c.scheme[0] : c.scheme
      fs.mkdirSync(path.join(res, 'xml'), { recursive: true })
      fs.writeFileSync(path.join(res, 'xml/shortcuts.xml'), shortcutsXml(scheme, pkg, FEATURES))
      fs.mkdirSync(path.join(res, 'values'), { recursive: true })
      const strings = FEATURES.map((f) => `  <string name="app_action_${f.id}">${xmlEscape(f.label)}</string>`).join('\n')
      const arrays = FEATURES.map((f) => `  <string-array name="app_action_${f.id}_names">\n${f.names.map((n) => `    <item>${xmlEscape(n)}</item>`).join('\n')}\n  </string-array>`).join('\n')
      fs.writeFileSync(path.join(res, 'values/app_actions.xml'), `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${strings}\n${arrays}\n</resources>\n`)
      return c
    }
  ])
  return withAndroidManifest(config, (c) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(c.modResults)
    activity['meta-data'] = (activity['meta-data'] ?? []).filter((m) => m.$['android:name'] !== 'android.app.shortcuts')
    activity['meta-data'].push({ $: { 'android:name': 'android.app.shortcuts', 'android:resource': '@xml/shortcuts' } })
    return c
  })
}

module.exports.shortcutsXml = shortcutsXml
module.exports.FEATURES = FEATURES
