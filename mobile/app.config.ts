import type { ExpoConfig } from 'expo/config'

/**
 * App config. Store builds carry no source plugins and no store-import tools: those run on the
 * server only (see scripts/store-safe.mjs, which CI runs on every change).
 */
const config: ExpoConfig = {
  name: 'Biblionox',
  slug: 'biblionox',
  scheme: 'biblionox',
  version: '0.1.0',
  orientation: 'default',
  icon: './assets/icon.png',
  userInterfaceStyle: 'automatic',
  backgroundColor: '#12111A',
  ios: {
    bundleIdentifier: 'com.biblionox.app',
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
    adaptiveIcon: {
      backgroundColor: '#12111A',
      foregroundImage: './assets/android-icon-foreground.png',
      monochromeImage: './assets/android-icon-monochrome.png'
    },
    predictiveBackGestureEnabled: true,
    permissions: ['android.permission.CAMERA']
  },
  plugins: [
    'expo-router',
    'expo-secure-store',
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
    ]
  ],
  experiments: { typedRoutes: false }
}

export default config
