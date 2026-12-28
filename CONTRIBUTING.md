# Contributing

## Development

Node 26 or later, and npm. On Windows, also 7-Zip on PATH
(`scoop install 7zip`): `npm run setup` unpacks the Firefox installer
instead of running it, after checking Mozilla's published SHA-256.

```
npm install
npm run setup        # Firefox Developer Edition into .cache/firefox/
npm start            # web-ext on that Firefox, fresh temp profile
```

`npm start` always uses a fresh profile. A reused profile keeps the old
permission grants, so a permission added to the manifest later stays
silently missing. The temp profile also gets `failover_direct=false`,
`allow_bypass=false` and `trr.mode=5`.

| script | |
|---|---|
| `npm test` | unit tests (`node:test`) |
| `npm run test:coverage` | unit tests with coverage |
| `npm run test:e2e` | real Firefox, real relays |
| `npm run lint` | eslint |
| `npm run lint:amo` | addons-linter, must be 0 errors, warnings and notices |
| `npm run typecheck` | tsc over JSDoc, no emit |
| `npm run build` | `dist/bulkhead-<version>.zip` |

## Testing

Unit tests cover `decide()` exhaustively, including a sweep over every
combination of startup state, strict mode, provider, check, health,
attribution, request type and route, asserting nothing defaults to allow.

`npm run test:e2e` drives a real Firefox with a self-test appended to the
background page, in two runs. Cases that need live relays detect the
Mullvad tunnel and skip without it, which is how CI runs them. The second
run needs no tunnel: Tor, the check services and the custom exits are
local stand-ins. Among the cases:

- a dead or wrong exit blocks the container, and an exit changed mid-check
  is checked afresh
- when another extension takes or strips a container's route, the request is
  blocked, and nothing reaches the other proxy or goes direct
- when another extension takes Bulkhead's own check, the check is stopped
  before it connects
- a change in the order Firefox asks proxy extensions fails the run
- two containers, two sites and a worker on Tor each arrive with their own
  login
- a container on Tor is blocked while something else holds the WebRTC or
  prefetch setting
- check services receive no marker, `Origin`, `Referer` or cookie

To test the declared minimum, point it at another build:

```
FIREFOX_CHANNEL=release FIREFOX_VERSION=153.0 npm run setup
FIREFOX_BINARY=.cache/firefox/153.0-win64/core/firefox.exe npm run test:e2e
```

`node test/e2e/transition.mjs --failover-direct=true` is a manual check of
the moment a tunnel drops: it streams exit checks, disconnects through the
`mullvad` CLI and counts any request that escapes. It needs the CLI and a
logged-in app, and puts the tunnel back as it found it. The requests it
counts are Bulkhead's own checks. What Firefox sends for itself is outside
it.

By hand: give two containers different servers and confirm on
`https://am.i.mullvad.net/json` that they differ. Disconnect Mullvad and
reload; you should get the blocked page. Finish with a look at
`about:networking#dns` for lookups that shouldn't be there.
