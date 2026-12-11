import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { migrate } from '../migrate'
import { fetchForGitHub, getGitHubProxy, parseProxyUrl, proxiedFetch, setGitHubProxy } from './proxy'

test('代理地址的校验和归一', () => {
  assert.equal(parseProxyUrl('http://127.0.0.1:7890'), 'http://127.0.0.1:7890/')
  assert.equal(parseProxyUrl(' https://proxy.example.com:8443 '), 'https://proxy.example.com:8443/')
  // 带认证、带路径的也行；查询和锚点、别的协议、纯文本都不行
  assert.equal(parseProxyUrl('http://user:pass@10.0.0.1:8080/sub'), 'http://user:pass@10.0.0.1:8080/sub')
  assert.equal(parseProxyUrl('http://proxy?x=1'), null)
  assert.equal(parseProxyUrl('http://proxy#x'), null)
  assert.equal(parseProxyUrl('ftp://proxy:21'), null)
  assert.equal(parseProxyUrl('socks5://127.0.0.1:1080'), null)
  assert.equal(parseProxyUrl('127.0.0.1:7890'), null)
  assert.equal(parseProxyUrl(''), null)
})

test('代理配置的存取：保存、清除、非法值不写入', () => {
  using db = new DatabaseSync(':memory:')
  migrate(db)

  assert.equal(getGitHubProxy(db), null)
  assert.equal(setGitHubProxy(db, 'http://127.0.0.1:7890'), true)
  assert.equal(getGitHubProxy(db), 'http://127.0.0.1:7890/')

  assert.equal(setGitHubProxy(db, 'not a url'), false)
  assert.equal(getGitHubProxy(db), 'http://127.0.0.1:7890/')

  assert.equal(setGitHubProxy(db, ''), true)
  assert.equal(getGitHubProxy(db), null)
})

/** 假源站：不管请求什么都回一句话，路径能看出来是它回的 */
const origin = http.createServer((req, res) => res.end('direct:' + req.url))

/** 假代理：只处理 CONNECT，把隧道原样接到源站。undici 的 ProxyAgent 对 http 目标也走 CONNECT */
const proxy = http.createServer((req, res) => res.end('should-not-happen'))
proxy.on('connect', (req, socket) => {
  const originPort = (origin.address() as net.AddressInfo).port
  const up = net.connect(originPort, '127.0.0.1', () => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    socket.pipe(up)
    up.pipe(socket)
  })
  up.on('error', () => socket.destroy())
  socket.on('error', () => up.destroy())
})

/** 起一个本机随机器口的服务，回端口号 */
const listen = (s: http.Server): Promise<number> =>
  new Promise((resolve) => s.listen(0, '127.0.0.1', () => resolve((s.address() as net.AddressInfo).port)))

test('配了代理：请求经代理的 CONNECT 隧道走；本机地址绕开代理；没配代理原样返回', async () => {
  const [proxyPort, originPort] = await Promise.all([listen(proxy), listen(origin)])
  using db = new DatabaseSync(':memory:')
  migrate(db)
  setGitHubProxy(db, `http://127.0.0.1:${proxyPort}`)

  const f = fetchForGitHub(db, fetch)
  // 目标不是本机：即使域名解析不到，假代理也会把隧道接到源站——能回话就说明走了代理
  const res = await f('http://github.example.com/hello?q=1')
  assert.equal(res.status, 200)
  assert.equal(await res.text(), 'direct:/hello?q=1')

  // 目标在本机（开发用的仿 GitHub 接口）：绕开代理直连
  const local = await f(`http://127.0.0.1:${originPort}/local`)
  assert.equal(await local.text(), 'direct:/local')

  // 没配代理：返回的就是原来的 fetch
  setGitHubProxy(db, '')
  assert.equal(fetchForGitHub(db, fetch), fetch)
})

test('proxiedFetch 的封装不依赖数据库配置，能直接用', async () => {
  const port = (proxy.address() as net.AddressInfo).port
  const res = await proxiedFetch(`http://127.0.0.1:${port}`, fetch)('http://github.example.com/again')
  assert.equal(await res.text(), 'direct:/again')
})

after(() => {
  origin.close()
  proxy.close()
  // 连接池里的插座进程退出，不用刻意清
})
