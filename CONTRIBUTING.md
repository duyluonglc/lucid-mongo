# Contributing

Requirements: Node.js 24 and Docker.

```sh
npm install
npm run services:up   # MongoDB replica set on port 27018
npm run quick:test    # tests only
npm test              # tests and coverage
npm run lint
npm run typecheck
npm run services:down
```

Use `MONGO_VERSION=7 npm run services:up` to test against another version of the server, and
`MONGO_PORT` to use another port.
