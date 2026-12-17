# liddie

This package re-exports [`@liddie/sdk`](https://www.npmjs.com/package/@liddie/sdk), the official Liddie library for Node.js. Both names give you the same code.

The canonical name is `@liddie/sdk`. Prefer it in new projects:

```bash
npm install @liddie/sdk
```

```js
import { LiddieClient, verifyWebhook, decideFulfilment } from '@liddie/sdk'
```

If you already installed `liddie`, the same imports work from `'liddie'`.

- Documentation: https://docs.liddie.io/sdks
- Source: https://github.com/Liddie-dot-io/liddie-node
- Security reports: security@liddie.io

License: MIT.
