import { once } from 'node:events'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { serve } from '@hono/node-server'

export interface Listening {
  port: number
  close(): Promise<void>
}

/** 启动本机接口服务（只监听回环地址），监听成功后返回实际端口。port 为 0 时由系统分配。 */
export async function listen(
  fetch: (request: Request) => Response | Promise<Response>,
  opts: { port?: number; hostname?: string } = {},
): Promise<Listening> {
  const hostname = opts.hostname ?? '127.0.0.1'
  const server = serve({ fetch, hostname, port: opts.port ?? 0 }) as unknown as Server
  await once(server, 'listening')
  const { port } = server.address() as AddressInfo
  return {
    port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
        server.closeAllConnections()
      }),
  }
}
