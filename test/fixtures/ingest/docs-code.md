<!-- {"title":"Configuring the queue","canonicalUrl":"https://example.com/docs-code","siteName":"Acme Docs","lang":"en"} words=259 images=[] -->

The queue stores jobs in Postgres, so there is no extra service to run. Every job has a name, a payload and a retry policy. This page explains how to set up the queue, how to choose retry settings, and how to watch jobs while they run. Most applications only need the defaults, but long-running jobs and jobs that call slow third-party services usually need a longer timeout and fewer retries.

## Install

Install the package and create the schema once. The migration is idempotent, so running it twice is safe and you can include it in your deploy script without a guard.

```shell
npm install acme-queue
npx acme-queue migrate
```

## Options

Pass options when you create the queue. Every option has a default, listed after its name.

-   `retryLimit` (default 3): how many times a failed job runs again.
    -   Set it to 0 for jobs that must not repeat, such as sending email.
-   `expireIn` (default 15 minutes): how long one attempt may take.
-   `retention` (default 14 days): how long finished jobs stay in the table.

```ts
import { Queue } from 'acme-queue'

const queue = new Queue({ retryLimit: 1, expireIn: '1 hour' })
await queue.send('ingest', { url })
// Template literals with backticks: `${url}`
```

## Monitoring

The dashboard lists jobs by state. Failed jobs keep their last error, so you can see why they stopped without reading the server logs. See [alerts](https://docs.acme.dev/v2/monitoring#alerts) to get notified when the failure rate goes up, and the [old version of this page](https://docs.acme.dev/v1/queue) if you are still on v1.

### Monitoring

A second heading with the same text gets its own anchor, numbered after the first one.
