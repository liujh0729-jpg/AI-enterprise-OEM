import { describe, expect, it } from 'vitest'
import { parseLsof, parseNetstat } from '../../src/local-compute/runtime/diagnose.js'

describe('端口表解析', () => {
  it('Windows netstat 只取 TCP 监听行并解析端口与 pid', () => {
    const stdout = [
      '  Proto  Local Address          Foreign Address        State           PID',
      '  TCP    0.0.0.0:11434          0.0.0.0:0              LISTENING       4242',
      '  TCP    127.0.0.1:8188         0.0.0.0:0              LISTENING       5151',
      '  TCP    127.0.0.1:5000         127.0.0.1:64000        ESTABLISHED     6000',
      '  UDP    0.0.0.0:5353           *:*                                    7000',
      '',
    ].join('\r\n')
    expect(parseNetstat(stdout)).toEqual([
      { port: 11434, pid: 4242, address: '0.0.0.0:11434' },
      { port: 8188, pid: 5151, address: '127.0.0.1:8188' },
    ])
  })

  it('lsof 跳过表头并解析监听端口', () => {
    const stdout = [
      'COMMAND   PID USER   FD   TYPE  DEVICE SIZE/OFF NODE NAME',
      'ollama    900 user   4u  IPv4 0x1234      0t0  TCP 127.0.0.1:11434 (LISTEN)',
      'node     1200 user   9u  IPv6 0x5678      0t0  TCP [::1]:8188 (LISTEN)',
    ].join('\n')
    expect(parseLsof(stdout)).toEqual([
      { port: 11434, pid: 900, address: '127.0.0.1:11434' },
      { port: 8188, pid: 1200, address: '[::1]:8188' },
    ])
  })
})
