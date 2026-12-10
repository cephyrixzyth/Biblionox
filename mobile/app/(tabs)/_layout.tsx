import Ionicons from '@expo/vector-icons/Ionicons'
import { Tabs } from 'expo-router/tabs'
import { t } from '../../src/i18n'
import { MiniPlayer } from '../../src/MiniPlayer'
import { usePalette } from '../../src/theme'
import { View, type ColorValue } from 'react-native'
import { BottomTabBar } from 'expo-router/tabs'

type IconName = keyof typeof Ionicons.glyphMap

export default function TabsLayout() {
  const p = usePalette()
  const icon = (name: IconName) =>
    function TabIcon({ color, size }: { color: ColorValue; size: number }) {
      return <Ionicons name={name} color={color as string} size={size} />
    }
  return (
    <Tabs
      tabBar={(props) => (
        <View>
          <MiniPlayer />
          <BottomTabBar {...props} />
        </View>
      )}
      screenOptions={{
        tabBarActiveTintColor: p.accent,
        tabBarInactiveTintColor: p.muted,
        tabBarStyle: { backgroundColor: p.bg },
        headerStyle: { backgroundColor: p.bg },
        headerTitleStyle: { color: p.text },
        sceneStyle: { backgroundColor: p.bg }
      }}
    >
      <Tabs.Screen name="index" options={{ title: t('tabs.home'), tabBarIcon: icon('home'), tabBarButtonTestID: 'tab-home' }} />
      <Tabs.Screen name="library" options={{ title: t('tabs.library'), tabBarIcon: icon('library'), tabBarButtonTestID: 'tab-library' }} />
      <Tabs.Screen name="downloads" options={{ title: t('tabs.downloads'), tabBarIcon: icon('download'), tabBarButtonTestID: 'tab-downloads' }} />
      <Tabs.Screen name="more" options={{ title: t('tabs.more'), tabBarIcon: icon('ellipsis-horizontal'), tabBarButtonTestID: 'tab-more' }} />
    </Tabs>
  )
}
