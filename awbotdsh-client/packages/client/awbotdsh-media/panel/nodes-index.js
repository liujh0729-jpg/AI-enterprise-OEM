/**
 * 画布节点插件引导：拉取 `/drama/nodes/manifest`，按清单顺序动态插入
 * `/drama/nodes/<file>`。节点脚本只调 DP.registerNode，不改共享文件。
 * 清单或单个脚本失败都只告警，内置 9 节点照常工作。
 */
(function () {
  'use strict'

  var DP = window.DramaPanel
  if (!DP || typeof DP.registerNode !== 'function') return

  var NODE_FILE = /^[a-z0-9][a-z0-9_-]*\.js$/
  var loaded = {}
  var queue = []
  var running = false

  function warn(message) {
    if (window.console && typeof window.console.warn === 'function') window.console.warn('[drama] ' + message)
  }

  function loadOne(file) {
    return new Promise(function (resolve) {
      if (loaded[file]) { resolve(); return }
      loaded[file] = true
      var script = document.createElement('script')
      script.src = '/drama/nodes/' + encodeURIComponent(file)
      // 顺序加载：节点顺序由注册顺序决定，脚本必须串行执行。
      script.async = false
      script.onload = function () { resolve() }
      script.onerror = function () {
        warn('节点脚本加载失败：' + file)
        resolve()
      }
      ;(document.head || document.body).appendChild(script)
    })
  }

  function drain() {
    if (running) return
    var next = queue.shift()
    if (!next) return
    running = true
    loadOne(next).then(function () {
      running = false
      drain()
    })
  }

  function enqueue(file) {
    queue.push(file)
    drain()
  }

  function start() {
    if (typeof window.fetch !== 'function') return
    // 网络出口统一在 core（DP.requestJson）；这里只拉清单，不直接 fetch。
    DP.requestJson('/drama/nodes/manifest', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (data) {
        var files = data && Array.isArray(data.files) ? data.files : []
        files.forEach(function (file) {
          // 服务端已做白名单，这里再守一次，避免清单被篡改成任意脚本。
          if (typeof file === 'string' && NODE_FILE.test(file)) enqueue(file)
        })
      })
      .catch(function () {
        // 清单不可用不是致命错误：内置节点不依赖扩展节点。
        warn('节点清单不可用，仅加载内置节点')
      })
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start)
  else start()
})()
