/**
 * 新建工程模板：为编程卡片提供纯静态网页、Node HTTP、Python CLI 与微信小程序骨架。
 * 只在目标目录写入文本文件，遇到同名文件直接报错，绝不覆盖用户已有内容。
 */
import { mkdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'

export interface TemplateInfo {
  id: string
  name: string
  description: string
  kind: 'web' | 'miniprogram' | 'python' | 'node'
}

interface TemplateFile {
  /** 相对目标目录的路径，统一用 / 分隔。 */
  path: string
  content: string
}

interface TemplateContext {
  /** 清洗后的合法小写包名，用作 package.json 的 name。 */
  packageName: string
  /** 用户输入或目录名，用作页面标题与说明。 */
  title: string
}

interface TemplateDefinition {
  info: TemplateInfo
  files: (context: TemplateContext) => TemplateFile[]
}

/** 把任意名称清洗成 npm 可接受的小写包名；清洗后可能为空字符串，由调用方兜底。 */
function sanitizePackageName (raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+/, '')
    .replace(/[-._]{2,}/g, '-')
    .replace(/[-._]+$/, '')
}

async function pathExists (path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

function jsonFile (path: string, value: unknown): TemplateFile {
  return { path, content: `${JSON.stringify(value, null, 2)}\n` }
}

function webStaticFiles (context: TemplateContext): TemplateFile[] {
  return [
    jsonFile('package.json', {
      name: context.packageName,
      version: '0.1.0',
      private: true,
      description: `${context.title}：纯静态页面`,
      scripts: {
        start: 'node serve.js',
      },
    }),
    {
      path: 'serve.js',
      content: `const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const root = __dirname
const port = Number(process.env.PORT || 3000)
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
}

http.createServer((request, response) => {
  const url = new URL(request.url || '/', 'http://local')
  let file = decodeURIComponent(url.pathname)
  if (file === '/' || file.endsWith('/')) file += 'index.html'
  const target = path.join(root, file)
  if (!target.startsWith(root)) {
    response.writeHead(403)
    response.end('forbidden')
    return
  }
  fs.readFile(target, (error, data) => {
    if (error) {
      response.writeHead(404)
      response.end('not found')
      return
    }
    response.writeHead(200, { 'content-type': types[path.extname(target).toLowerCase()] || 'application/octet-stream' })
    response.end(data)
  })
}).listen(port, () => {
  console.log('Static server running at http://localhost:' + port + '/')
})
`,
    },
    {
      path: 'index.html',
      content: `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${context.title}</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main class="page">
    <h1>${context.title}</h1>
    <p id="message">这是一个纯静态页面，直接双击 index.html 即可预览。</p>
    <button id="action" type="button">点我一下</button>
  </main>
  <script src="script.js"></script>
</body>
</html>
`,
    },
    {
      path: 'style.css',
      content: `:root {
  color-scheme: light dark;
}

body {
  margin: 0;
  font-family: system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
}

.page {
  max-width: 640px;
  margin: 64px auto;
  padding: 0 20px;
  line-height: 1.6;
}

button {
  padding: 8px 16px;
  font-size: 15px;
  border-radius: 6px;
  cursor: pointer;
}
`,
    },
    {
      path: 'script.js',
      content: `const button = document.getElementById('action')
const message = document.getElementById('message')

button.addEventListener('click', () => {
  message.textContent = '按钮已点击，可以继续编辑这个页面。'
})
`,
    },
    {
      path: 'README.md',
      content: `# ${context.title}

纯静态页面模板，只包含 HTML / CSS / JavaScript 三个文件，附带一个零依赖的本地静态服务器。

## 预览

\`\`\`sh
npm start
\`\`\`

默认监听 3000 端口。也可以直接双击 \`index.html\`。

## 结构

- \`index.html\` 页面骨架
- \`style.css\` 样式
- \`script.js\` 交互脚本
- \`serve.js\` 本地静态服务器
`,
    },
  ]
}

function nodeHttpFiles (context: TemplateContext): TemplateFile[] {
  return [
    jsonFile('package.json', {
      name: context.packageName,
      version: '0.1.0',
      private: true,
      description: `${context.title}：Node 内置 HTTP 服务`,
      scripts: {
        start: 'node server.js',
      },
    }),
    {
      path: 'server.js',
      content: `const http = require('node:http')

const port = Number(process.env.PORT || 3000)

const html = [
  '<!doctype html>',
  '<html lang="zh-CN">',
  '<head><meta charset="utf-8"><title>${context.title}</title></head>',
  '<body>',
  '<h1>${context.title}</h1>',
  '<p>Node 内置 http 模块已启动，可以直接修改 server.js。</p>',
  '</body>',
  '</html>',
].join('\\n')

const server = http.createServer((request, response) => {
  response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  response.end(html)
})

server.listen(port, () => {
  console.log('Server running at http://localhost:' + port + '/')
})
`,
    },
    {
      path: 'README.md',
      content: `# ${context.title}

零依赖的 Node HTTP 服务模板，只用内置的 \`node:http\` 模块。

## 运行

\`\`\`sh
npm start
\`\`\`

默认监听 3000 端口，可以通过环境变量修改：

\`\`\`sh
PORT=8080 npm start
\`\`\`

## 结构

- \`server.js\` 创建 HTTP 服务并返回一个简单 HTML 页面
`,
    },
  ]
}

function pythonCliFiles (context: TemplateContext): TemplateFile[] {
  return [
    {
      path: 'main.py',
      content: `"""${context.title}：命令行入口，解析参数后打印 hello。"""

import argparse


def main() -> None:
    parser = argparse.ArgumentParser(description="${context.title}")
    parser.add_argument("--name", default="world", help="要问候的名字")
    args = parser.parse_args()
    print(f"hello, {args.name}")


if __name__ == "__main__":
    main()
`,
    },
    { path: 'requirements.txt', content: '' },
    {
      path: 'README.md',
      content: `# ${context.title}

Python 命令行模板，使用标准库 argparse 解析参数。

## 运行

\`\`\`sh
python main.py
python main.py --name 你的名字
\`\`\`

## 依赖

依赖写在 \`requirements.txt\`（当前为空），安装命令：

\`\`\`sh
python -m pip install -r requirements.txt
\`\`\`
`,
    },
  ]
}

function wechatMiniprogramFiles (context: TemplateContext): TemplateFile[] {
  return [
    jsonFile('project.config.json', {
      appid: 'touristappid',
      projectname: context.packageName,
      miniprogramRoot: './',
      compileType: 'miniprogram',
      setting: {
        urlCheck: false,
        es6: true,
      },
    }),
    jsonFile('app.json', {
      pages: ['pages/index/index'],
      window: {
        navigationBarTitleText: context.title,
        navigationBarBackgroundColor: '#ffffff',
        navigationBarTextStyle: 'black',
      },
      style: 'v2',
    }),
    {
      path: 'app.js',
      content: `App({
  onLaunch () {
    console.log('小程序启动')
  },
})
`,
    },
    {
      path: 'app.wxss',
      content: `page {
  background: #ffffff;
  color: #1f1f1f;
  font-family: -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif;
}
`,
    },
    {
      path: 'pages/index/index.js',
      content: `Page({
  data: {
    message: 'hello, miniprogram',
  },
  onTap () {
    this.setData({ message: '按钮已点击' })
  },
})
`,
    },
    jsonFile('pages/index/index.json', { usingComponents: {} }),
    {
      path: 'pages/index/index.wxml',
      content: `<view class="page">
  <text class="title">${context.title}</text>
  <text class="message">{{message}}</text>
  <button type="primary" bindtap="onTap">点我一下</button>
</view>
`,
    },
    {
      path: 'pages/index/index.wxss',
      content: `.page {
  display: flex;
  flex-direction: column;
  gap: 24rpx;
  padding: 48rpx;
}

.title {
  font-size: 40rpx;
  font-weight: 600;
}

.message {
  font-size: 30rpx;
  color: #666666;
}
`,
    },
    {
      path: 'README.md',
      content: `# ${context.title}

微信小程序模板，appid 使用测试号 \`touristappid\`。

## 打开

用微信开发者工具导入当前目录，或在编程卡片里点击“用开发者工具打开”。

## 结构

- \`app.json\` 全局配置与页面注册
- \`pages/index/index.*\` 首页
`,
    },
  ]
}

const TEMPLATES: TemplateDefinition[] = [
  {
    info: {
      id: 'web-static',
      name: '纯静态网页',
      description: 'HTML + CSS + JavaScript 三个文件，双击即可预览。',
      kind: 'web',
    },
    files: webStaticFiles,
  },
  {
    info: {
      id: 'node-http',
      name: 'Node HTTP 服务',
      description: '零依赖的 node:http 服务，默认监听 3000 端口。',
      kind: 'node',
    },
    files: nodeHttpFiles,
  },
  {
    info: {
      id: 'python-cli',
      name: 'Python 命令行',
      description: 'argparse 解析参数的 Python 命令行工程。',
      kind: 'python',
    },
    files: pythonCliFiles,
  },
  {
    info: {
      id: 'wechat-miniprogram',
      name: '微信小程序',
      description: '测试号 appid 的小程序骨架，含一个示例首页。',
      kind: 'miniprogram',
    },
    files: wechatMiniprogramFiles,
  },
]

/** 列出可用的新建工程模板。 */
export function listTemplates (): TemplateInfo[] {
  return TEMPLATES.map(item => ({ ...item.info }))
}

/** 按模板在目标目录生成工程文件，同名文件已存在时报错而不是覆盖。 */
export async function createProjectFromTemplate (
  input: { template: string; path: string; name?: string },
): Promise<{ path: string; template: string }> {
  const definition = TEMPLATES.find(item => item.info.id === input.template)
  if (!definition) throw new Error(`未知的工程模板：${input.template}`)

  const target = resolve(input.path)
  const fallback = basename(target)
  const title = input.name?.trim() || fallback
  const context: TemplateContext = {
    packageName: sanitizePackageName(title) || sanitizePackageName(fallback) || 'app',
    title,
  }

  const files = definition.files(context)
  const planned = files.map(file => ({ ...file, destination: join(target, ...file.path.split('/')) }))

  for (const file of planned) {
    if (await pathExists(file.destination)) throw new Error(`目标文件已存在：${file.path}`)
  }
  for (const file of planned) {
    await mkdir(dirname(file.destination), { recursive: true })
    await writeFile(file.destination, file.content, 'utf8')
  }

  return { path: target, template: definition.info.id }
}
