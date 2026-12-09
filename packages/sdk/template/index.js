// A plugin is an ES module whose default export has register(api).
// It runs in its own worker; the server calls the methods you register.
export default {
  register(api) {
    api.register('notifier', {
      async notify(message) {
        const prefix = api.settings().prefix ?? '[hello]'
        api.log('info', `${prefix} ${message.title}: ${message.body}`)
        return { delivered: true, text: `${prefix} ${message.title}` }
      }
    })
  }
}
