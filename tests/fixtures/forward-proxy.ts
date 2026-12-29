import { createServer, request as forward, type IncomingMessage } from 'node:http'

// Faults are applied after forwarding to the real integration backend. This
// proxy has no business responses, identity, model or receipt implementation.
export async function forwardProxy(target: string, prefix: string) {
  const root = new URL(target)
  const calls: { path: string; method: string; bearer: boolean; requestId?: string }[] = []
  const outcomes: { path: string; status: number }[] = []
  const completed = new Set<(typeof calls)[number]>()
  const faults = {
    offline: false,
    unavailable: new Set<string>(),
    holdReceipts: false,
    holdRequestIds: new Set<string>(),
    holdResponses: new Set<string>(),
    holdResponseSuffixes: new Set<string>(),
    rejectPostSuffixes: new Set<string>(),
    loseNextSuffix: '',
    loseNextReadSuffix: '',
    minDesktop: null as string | null,
  }
  const lostStatuses: number[] = []
  const held = new Map<string, ((fail?: boolean) => void)[]>()
  const responses = new Map<string, Set<IncomingMessage>>()
  const server = createServer((req, res) => {
    const path = (req.url ?? '/').slice(prefix.length)
    const parsed = new URL(path, root)
    const call = {
      path,
      method: req.method ?? 'GET',
      bearer: !!req.headers.authorization,
      requestId: parsed.searchParams.get('request_id') ?? undefined,
    }
    calls.push(call)
    res.once('finish', () => outcomes.push({ path, status: res.statusCode }))
    res.once('finish', () => completed.add(call))
    if (
      faults.offline ||
      faults.unavailable.has(parsed.pathname) ||
      (req.method === 'POST' &&
        [...faults.rejectPostSuffixes].some((suffix) => path.endsWith(suffix))) ||
      (path.includes('/requests/') &&
        (faults.holdReceipts || faults.holdRequestIds.has(path.split('/').at(-1)!)))
    ) {
      res.writeHead(503, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ problem: { code: 'unavailable' } }))
      return
    }
    if (req.method !== 'GET') {
      const chunks: Buffer[] = []
      req.on('data', (part) => chunks.push(Buffer.from(part)))
      req.on('end', () => {
        try {
          call.requestId = JSON.parse(Buffer.concat(chunks).toString()).request_id
        } catch {
          /* GET has no body */
        }
      })
    }
    const loseRead =
      !!faults.loseNextReadSuffix &&
      parsed.pathname.endsWith(faults.loseNextReadSuffix) &&
      req.method === 'GET'
    const loseWrite =
      !!faults.loseNextSuffix &&
      parsed.pathname.endsWith(faults.loseNextSuffix) &&
      req.method !== 'GET'
    const loseResponse = loseRead || loseWrite
    if (loseRead) faults.loseNextReadSuffix = ''
    if (loseWrite) {
      faults.loseNextSuffix = ''
      faults.holdReceipts = true
    }
    const upstream = forward(
      new URL(root.pathname + path, root),
      { method: req.method, headers: { ...req.headers, host: root.host } },
      (response) => {
        const active = responses.get(path) ?? new Set<IncomingMessage>()
        active.add(response)
        responses.set(path, active)
        // A killed upstream may end an SSE stream without its final HTTP chunk.
        // Propagate that broken stream to the app so it can actually reconnect.
        response.once('error', () => res.destroy())
        response.once('close', () => {
          active.delete(response)
          if (!active.size) responses.delete(path)
        })
        if (faults.minDesktop && path.endsWith('/client/v1/meta')) {
          const chunks: Buffer[] = []
          response.on('data', (part) => chunks.push(Buffer.from(part)))
          response.on('end', () => {
            const body = JSON.parse(Buffer.concat(chunks).toString())
            body.data.min_client.desktop = faults.minDesktop
            const headers = { ...response.headers }
            delete headers['content-length']
            res.writeHead(response.statusCode!, headers)
            res.end(JSON.stringify(body))
          })
        } else if (loseResponse) {
          lostStatuses.push(response.statusCode!)
          response.resume()
          response.on('end', () => {
            res.writeHead(503, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify({ problem: { code: 'unknown' } }))
          })
        } else {
          const relay = () => {
            res.writeHead(response.statusCode!, response.headers)
            response.pipe(res)
          }
          if (
            faults.holdResponses.has(path) ||
            [...faults.holdResponseSuffixes].some((suffix) => path.endsWith(suffix))
          ) {
            response.pause()
            const pending = held.get(path) ?? []
            pending.push((fail) => {
              if (!fail) return relay()
              response.resume()
              res.writeHead(503, { 'Content-Type': 'application/json' })
              res.end(JSON.stringify({ problem: { code: 'unavailable' } }))
            })
            held.set(path, pending)
            server.emit('held-response', path)
          } else relay()
        }
      },
    )
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    res.on('close', () => upstream.destroy())
    req.pipe(upstream)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('No proxy port')
  return {
    base: `http://127.0.0.1:${address.port}${prefix}`,
    calls,
    completed,
    lostStatuses,
    outcomes,
    held,
    waitForHeldResponse(path: string) {
      return new Promise<void>((resolve) => {
        const observed = (heldPath: string) => {
          if (heldPath !== path) return
          server.off('held-response', observed)
          resolve()
        }
        server.on('held-response', observed)
        if (held.has(path)) observed(path)
      })
    },
    replay(kind: string, data: unknown) {
      const frame = Buffer.from(`event: ${kind}\ndata: ${JSON.stringify(data)}\n\n`)
      for (const [path, active] of responses)
        if (path.startsWith('/client/v1/stream'))
          for (const response of active) response.emit('data', frame)
    },
    disconnectStreams() {
      for (const [path, active] of responses)
        if (path.startsWith('/client/v1/stream'))
          for (const response of active) response.destroy(Error('interrupted test stream'))
    },
    pauseActive(path: string) {
      const active = responses.get(path)
      for (const response of active ?? []) response.pause()
      return active?.size ?? 0
    },
    resumeActive(path: string) {
      for (const response of responses.get(path) ?? []) response.resume()
    },
    releaseResponses(path: string, fail = false) {
      faults.holdResponses.delete(path)
      held.get(path)?.forEach((resume) => resume(fail))
      held.delete(path)
    },
    faults,
    close: async () => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()))
      server.closeAllConnections()
      await closed
    },
  }
}
