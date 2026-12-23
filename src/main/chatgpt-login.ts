import { createServer } from 'node:http'
import { ApiError } from './api/client'

/** How long the server keeps one sign-in open. */
const WAIT = 10 * 60_000

/**
 * Open OpenAI's sign-in page and wait for the browser to come back to this computer. OpenAI only
 * returns to a fixed loopback port; the server that asked for the sign-in may be elsewhere, so
 * the whole address goes back to it and nothing of it is kept or shown here.
 */
export async function browserSignIn(
  page: string,
  answer: string,
  open: (page: string) => Promise<void>,
  cancelled: AbortSignal,
) {
  const address = new URL(page),
    expected = new URL(address.searchParams.get('redirect_uri')!),
    state = address.searchParams.get('state')
  // The server names the page. It opens without a question only because it is OpenAI's.
  if (address.origin !== 'https://auth.openai.com') throw new ApiError('invalid_response')
  const expired = AbortSignal.timeout(WAIT),
    server = createServer()
  try {
    return await new Promise<string>((resolve, reject) => {
      server.on('request', (request, response) => {
        const url = new URL(request.url!, expected)
        if (url.pathname !== expected.pathname || url.searchParams.get('state') !== state) {
          response.writeHead(404, { connection: 'close' }).end()
          return
        }
        response
          .writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            connection: 'close',
          })
          .end(`<!doctype html><meta charset="utf-8"><title>Yuki</title><p>${answer}</p>`)
        resolve(url.toString())
      })
      server.once('error', (error: NodeJS.ErrnoException) =>
        reject(error.code === 'EADDRINUSE' ? new ApiError('chatgpt_login_port_in_use') : error),
      )
      cancelled.addEventListener('abort', () => reject(new ApiError('chatgpt_login_cancelled')))
      expired.addEventListener('abort', () => reject(new ApiError('chatgpt_login_expired')))
      server.listen(Number(expected.port), '127.0.0.1', () => void open(page).catch(reject))
    })
  } finally {
    server.close()
  }
}
