// Metro resolves the shared TypeScript packages straight from their sources.
const path = require('node:path')
const fs = require('node:fs')
const { getDefaultConfig } = require('expo/metro-config')

const config = getDefaultConfig(__dirname)
const packages = path.resolve(__dirname, '../packages')
const shared = {
  '@biblionox/api-client': path.join(packages, 'api-client/src/index.ts'),
  '@biblionox/ui': path.join(packages, 'ui/src/index.ts')
}
config.watchFolders = [...(config.watchFolders ?? []), path.join(packages, 'api-client/src'), path.join(packages, 'ui/src')]
const resolve = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, name, platform) => {
  if (shared[name]) return { type: 'sourceFile', filePath: shared[name] }
  // The shared packages use Node-style "./x.js" imports for their own TypeScript files.
  if (name.startsWith('.') && name.endsWith('.js') && context.originModulePath.startsWith(packages)) {
    const ts = path.resolve(path.dirname(context.originModulePath), name.replace(/\.js$/, '.ts'))
    if (fs.existsSync(ts)) return { type: 'sourceFile', filePath: ts }
  }
  return (resolve ?? context.resolveRequest)(context, name, platform)
}
module.exports = config
