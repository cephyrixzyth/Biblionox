import type { ExpoConfig } from 'expo/config'

/**
 * App config. Store builds carry no source plugins and no store-import tools: those run on the
 * server only (see scripts/store-safe.mjs, which CI runs on every change).
 */
// Release builds pass the version of the tag (APP_VERSION) and a build number that only goes up
// (APP_BUILD), so a newer app installs over an older one. Other builds keep the defaults.
const version = process.env.APP_VERSION || '0.1.0'
const build = Number(process.env.APP_BUILD) || 1

const config: ExpoConfig = {
  name: 'Biblionox',
  slug: 'biblionox',
  scheme: 'biblionox',
  version,
  orientation: 'default',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#12111A',
  ios: {
    bundleIdentifier: 'com.biblionox.app',
    buildNumber: String(build),
    supportsTablet: true,
    infoPlist: {
      UIBackgroundModes: ['audio'],
      // Self-hosted servers are often reached by a LAN address over plain HTTP.
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: true, NSAllowsLocalNetworking: true },
      ITSAppUsesNonExemptEncryption: false
    }
  },
  android: {
    package: 'com.biblionox.app',
    versionCode: build,
    adaptiveIcon: {
      backgroundColor: '#1A1D2E',
      foregroundImage: './assets/android-icon-foreground.png',
      monochromeImage: './assets/android-icon-monochrome.png'
    },
    predictiveBackGestureEnabled: true,
    permissions: ['android.permission.CAMERA', 'android.permission.VIBRATE']
  },
  plugins: [
    'expo-router',
    // The app lock asks for a face or fingerprint through it.
    ['expo-secure-store', { faceIDPermission: 'Biblionox uses Face ID to unlock the app, if you turn that on.' }],
    // Single sign-on opens in the system browser.
    'expo-web-browser',
    'expo-image',
    ['expo-splash-screen', { image: './assets/splash-icon.png', imageWidth: 160, backgroundColor: '#12111A', resizeMode: 'contain' }],
    ['expo-camera', { cameraPermission: 'Biblionox uses the camera to scan the barcodes of your printed books.', microphonePermission: false, recordAudioAndroid: false }],
    ['expo-build-properties', { android: { usesCleartextTraffic: true } }],
    [
      'react-native-nitro-player',
      {
        android: { castEnabled: true, androidAutoEnabled: true, playbackResumptionEnabled: true },
        ios: { castEnabled: true, carPlayEnabled: true, localNetworkUsageDescription: 'Biblionox looks for Cast devices on your network so you can listen on them.' }
      }
    ],
    // Push notifications. The phone registers with the server after sign-in (src/push.ts).
    ['expo-notifications', { color: '#7C6CF2', defaultChannel: 'default' }],
    // Home screen widget (iOS and Android) and the Live Activity while listening (iOS).
    [
      'expo-widgets',
      {
        enableAndroid: true,
        widgets: [
          {
            name: 'Continue',
            displayName: 'Continue',
            description: 'The books you are reading and listening to.',
            ios: { supportedFamilies: ['systemSmall', 'systemMedium', 'systemLarge', 'accessoryRectangular'] },
            android: { minWidth: 180, minHeight: 110, targetCellWidth: 3, targetCellHeight: 2, resizeMode: 'both' }
          }
        ]
      }
    ],
    // Siri and Shortcuts actions, declared in app-intents/.
    'expo-app-intents',
    // The long-press menu on the app icon.
    'expo-quick-actions',
    // Google Assistant App Actions and static Android shortcuts.
    './plugins/with-app-actions'
  ],
  // Push tokens are issued for an Expo project; set EXPO_PROJECT_ID when building to turn push on.
  extra: process.env.EXPO_PROJECT_ID ? { eas: { projectId: process.env.EXPO_PROJECT_ID } } : {},
  experiments: { typedRoutes: false, inlineModules: { watchedDirectories: ['app-intents'] } }
}

export default config
