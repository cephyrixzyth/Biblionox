# Plugin template

1. Copy this folder into your server's `plugins/` folder (or host `manifest.json` and
   `index.js` at a URL and install it from Admin, Plugins).
2. Change `id`, `name` and `provides` in `manifest.json`, and ask only for the
   `permissions` the plugin needs. An admin approves them before the plugin runs.
3. Register an implementation for each extension point in `index.js`. The methods each
   point must offer are listed in `EXTENSION_METHODS` in the SDK.

Without the `network` permission, `fetch` inside the plugin throws.
