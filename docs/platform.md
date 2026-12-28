# Providing a platform

The package never imports a native module. The host passes the platform in once, before it imports anything else from the package. Reading a facade before that throws `PlatformNotRegisteredError`.

```ts
import { registerPlatform } from './lib/platform';

registerPlatform({
  env: process.env,
  appState,          // foreground and background events
  sentry,            // error reporting
  fetch,             // network
  asyncStorage,      // key-value storage
  secureStore,       // secrets
  getLocales,
  auth,              // session token and cookie
  apolloClient,      // GraphQL client
  createDatabaseAdapter, // database adapter for WatermelonDB
  i18n,              // i18next instance
  // optional: netInfo, onDeviceModel, showDialog, hapticLight, hydrateHostState, ...
});
```

The full shape is `PlatformHost` in `lib/platform/index.ts`. Each file in `lib/platform/` is a facade. It exports the names of one native or app module and forwards each call to the registered host.

`registerPlatform` can be called once. A second call throws.

