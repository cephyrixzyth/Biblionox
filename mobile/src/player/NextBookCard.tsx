import { useEffect, useState } from 'react'
import { View } from 'react-native'
import { t } from '../i18n'
import { space } from '../theme'
import { Body, Button, Title } from '../ui'
import { dismissOffer, playOffer, usePlayer } from './controller'

/** Offers the next book of a series when one ends. The player itself keeps the countdown. */
export function NextBookCard() {
  const { offer } = usePlayer()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!offer?.at) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [offer?.at])
  if (!offer) return null
  return (
    <View testID="next-book" accessibilityLiveRegion="polite" style={{ gap: space[2] }}>
      <Body muted>{t('player.nextInSeries', { series: offer.next.seriesName })}</Body>
      <Title>{offer.next.work.title}</Title>
      {offer.at ? <Body muted>{t('player.startsIn', { seconds: Math.max(0, Math.ceil((offer.at - now) / 1000)) })}</Body> : null}
      <Button label={t('player.playNow')} onPress={() => void playOffer()} />
      <Button kind="secondary" label={t('player.notNow')} onPress={dismissOffer} />
    </View>
  )
}
