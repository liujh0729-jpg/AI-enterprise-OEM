/**
 * 测试用端口分配：spec 并发执行，固定端口会互相抢占；
 * 监听 0 端口取系统分配值，关闭后再交给被测服务。
 */
import { createServer } from 'node:net'

/**
 * 申请一个当前空闲的本地端口。
 * @returns {Promise<number>} 绑定 127.0.0.1 且已释放的端口号。
 */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => { resolve(port) })
    })
  })
}
