import { installSdkPeerHook } from './sdk-peer-hook.js'

// Imported by `bin.ts`, for its effect, before anything can load an optional package. The shared
// module is `sdk-peer.js` beside the entry (`dist/` in a build); `import.meta.url` here is
// rewritten by the bundle to this file's place in the old layout, so the address is the dist root's.
installSdkPeerHook({ peerUrl: new URL('./sdk-peer.js', import.meta.url) })
