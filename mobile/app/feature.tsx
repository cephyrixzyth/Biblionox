import { Redirect, useLocalSearchParams } from 'expo-router'
import { featurePath } from '../src/links'

/** biblionox://feature?feature=...: Google Assistant's "open <feature> in Biblionox". */

export default function Feature() {
  const { feature } = useLocalSearchParams<{ feature?: string }>()
  return <Redirect href={featurePath(feature) as never} />
}
