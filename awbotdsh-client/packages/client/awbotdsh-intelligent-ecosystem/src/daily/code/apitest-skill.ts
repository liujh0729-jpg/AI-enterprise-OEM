/**
 * API/UI 测试技能：告诉 Agent 如何用编程卡片的 `daily_code_apitest` 工具
 * 编写、保存、运行 HttpRunner 风格的接口测试并逐项断言。
 */

export const API_TEST_SKILL_NAME = 'api-ui-testing'

export const API_TEST_SKILL_DESCRIPTION = '用编程卡片内置的 API/UI 测试框架（熔炼自 HttpRunner v5，工具 daily_code_apitest）编写并运行 HTTP 接口测试，支持变量、内置函数、提取、断言、嵌套用例，并可调用 AWBotDSH 的工具（含受管 Chromium 浏览器）、模型网关与宿主 shell。'

export const API_TEST_SKILL_WHEN_TO_USE = '当用户要求测试接口、写 API 测试用例、回归接口、用浏览器做端到端测试，或需要验证某个 HTTP 接口的返回状态码、响应体字段、响应头时使用。'

export const API_TEST_SYSTEM_PROMPT_NAME = 'api-ui-testing'

export const API_TEST_SYSTEM_PROMPT = '编程卡片已接入 API/UI 测试框架（熔炼自 HttpRunner v5，MCP 工具 daily_code_apitest，延迟加载）。需要测试接口或页面时优先使用它：action=list/read/save/run/runs/run-detail/template/remove；用例保存到工程目录的 .awbotdsh/apitest/（JSON 或 YAML）。用例步骤支持 request（method/url/params/headers/cookies/body/timeout/verify）、tool（调用 AWBotDSH 已注册工具，如 awbotdsh_browser_* 受管 Chromium 浏览器）、shell（宿主命令）、function（内置函数与 ${llm(...)} 模型网关、tool(name, args) 等）与 testcase（嵌套用例）；extract 与 validate 使用 HttpRunner 表达式（status_code、headers."Content-Type"、body.data.id）与断言名（equals、contains、length_equals、regex_match 等）。需要完整说明时读取技能 api-ui-testing。'

export const API_TEST_SKILL_CONTENT = `# API/UI 测试框架（熔炼自 HttpRunner v5）

本框架是编程工作台内置的接口 / 页面自动化测试能力，通过 MCP 工具 \`daily_code_apitest\` 使用；本机实现为纯 TypeScript，不依赖 Go 二进制或 Python 环境。

## 工具动作（daily_code_apitest）

| action | 说明 | 必填参数 |
| --- | --- | --- |
| \`list\` | 列出工程下 \`.awbotdsh/apitest/\` 里的用例文件 | \`projectId\` |
| \`read\` | 读取一份用例文本 | \`projectId\`, \`path\` |
| \`save\` | 校验并保存用例（JSON 或 YAML） | \`projectId\`, \`path\`, \`text\` |
| \`run\` | 运行用例：\`path\` 或 \`text\` 二选一，可带 \`variables\` | \`projectId\` |
| \`runs\` | 查看运行记录（最近 50 条） | \`projectId\` |
| \`run-detail\` | 查看一次运行的完整步骤、请求、响应、断言明细 | \`projectId\`, \`runId\` |
| \`clear-runs\` | 清空该工程的运行记录 | \`projectId\` |
| \`template\` | 取默认模板（\`format\`: json / yaml） | \`projectId\` |
| \`remove\` | 删除用例文件 | \`projectId\`, \`path\` |

## 用例格式（与 HttpRunner 对齐）

\`\`\`json
{
  "config": {
    "name": "用户接口测试",
    "base_url": "http://127.0.0.1:3000",
    "headers": { "User-Agent": "AWBotDSH-ApiTest" },
    "variables": { "expected": 200 },
    "request_timeout": 20,
    "case_timeout": 600
  },
  "teststeps": [
    {
      "name": "创建并提取 id",
      "request": {
        "method": "POST",
        "url": "/users",
        "params": { "from": "apitest" },
        "headers": { "Content-Type": "application/json" },
        "body": { "name": "Alice" }
      },
      "extract": { "userId": "body.data.id" },
      "validate": [
        { "check": "status_code", "assert": "equals", "expect": "$expected", "msg": "状态码 200" },
        { "check": "headers.\\"content-type\\"", "assert": "startswith", "expect": "application/json" },
        { "check": "body.data.name", "assert": "equals", "expect": "Alice" }
      ]
    }
  ]
}
\`\`\`

### 请求字段
- \`method\`、\`url\`（相对路径与 \`config.base_url\` 拼接，绝对地址直接使用）；
- \`params\`（查询串）、\`headers\`、\`cookies\`；
- \`body\`（对象/数组按 JSON 发送；\`Content-Type: application/x-www-form-urlencoded\` 时按表单发送；字符串原样发送）、\`json\` / \`data\` 为别名；
- \`timeout\`（秒）、\`allow_redirects\`（默认 true）、\`verify\`（TLS 校验，默认 true）。

### 步骤类型
- \`request\`：HTTP 请求（默认）；
- \`tool\`：\`{ "tool": { "name": "awbotdsh_browser_capabilities", "args": {} } }\`，调用 AWBotDSH 已注册的全部工具（受管 Chromium 浏览器 \`awbotdsh_browser_*\`、RPA \`awbotdsh_rpa_*\`、知识库、办公、模型相关等）；
- \`shell\`：\`{ "shell": "npm test" }\`，在工程目录执行宿主命令（仅桌面端有 shell 执行器）；
- \`function\`：\`{ "function": "gen_random_string(8)" }\`，调用内置函数或服务函数；
- \`testcase\`：\`{ "testcase": "child.json" }\`，运行同目录下的另一个用例并合并它的变量（最多嵌套 3 层）。
- 通用字段：\`variables\`（步骤变量）、\`extract\`（变量名 → 表达式）、\`validate\`（断言列表）、\`export\`（导出变量名）、\`loops\`（重复次数）。

### 变量与函数插值
- \`$var\`、\`$\{var\}\` 引用变量；整串只有一个变量时保留原始类型（数字/对象）。
- \`$$name\` 转义为字面量 \`$name\`。
- \`$\{func(arg1, arg2)\}\` 调用函数；参数支持变量（如 \`$\{max($a, $b)\}\`）。
- \`config.variables\` 与步骤 \`variables\` 按引用关系自动排序求值；自引用与循环引用会明确报错。

### 内置函数（HttpRunner 兼容）
\`get_timestamp()\`、\`sleep(n)\`、\`gen_random_string(n)\`、\`random_int(n)\`、\`random_range(a, b)\`、\`max(a, b)\`、\`md5(s)\`、\`split_by_comma(s)\`、\`environ(name)\` / \`ENV(name)\`、\`uuid()\`。

### 服务函数（调用 AWBotDSH 的服务）
- \`llm(prompt)\` / \`llm_complete(prompt)\`：调用宿主模型网关生成文本；
- \`tool(name, argsObjectOrJsonString)\` / \`call_tool(...)\`：调用 AWBotDSH 已注册的任意工具（如 \`tool('awbotdsh_browser_read', {"mode":"text"})\`）；
- \`browser_capabilities()\`、\`browser_read(mode?, selector?)\`、\`browser_click(selector)\`、\`browser_fill(selector, value)\`、\`browser_screenshot()\`：受管 Chromium 浏览器；
- \`shell(command)\`：执行宿主命令并返回输出。

### 提取与断言表达式
- 响应对象字段：\`status_code\`、\`headers\`、\`cookies\`、\`body\`、\`elapsed_ms\`、\`content_size\`、\`text\`（工具/函数步骤为 \`body\` 或结果对象）。
- 路径语法：\`body.data.list[0].id\`、\`headers."Content-Type"\`（头名大小写不敏感）。
- 断言名：\`equals\`/\`eq\`/\`equal\`、\`not_equal\`/\`ne\`、\`less_than\`/\`lt\`、\`less_or_equals\`/\`le\`、\`greater_than\`/\`gt\`、\`greater_or_equals\`/\`ge\`、\`str_eq\`/\`string_equals\`、\`equal_fold\`、\`contains\`、\`contained_by\`、\`type_match\`、\`regex_match\`、\`startswith\`、\`endswith\`、\`length_equals\`/\`len_eq\`/\`length_equal\`、\`length_greater_than\`/\`len_gt\`/\`count_gt\`、\`length_greater_or_equals\`/\`len_ge\`/\`count_ge\`、\`length_less_than\`/\`len_lt\`/\`count_lt\`、\`length_less_or_equals\`/\`len_le\`/\`count_le\`。

## 推荐流程
1. 先 \`action=template\` 或 \`action=list\` 了解现状；
2. 写好覆盖主流程与异常分支的用例，\`action=save\` 保存；
3. \`action=run\` 运行，逐条检查 \`details[].validators\`；
4. 失败时用 \`action=run-detail\` 查看请求、响应与断言实际值，修复代码或断言；
5. 完成后用中文汇报通过的用例、失败原因和覆盖范围。

> 用例文件只写在工程目录的 \`.awbotdsh/apitest/\` 下；路径禁止 \`..\` 与绝对路径，扩展名只支持 \`.json\` / \`.yaml\` / \`.yml\`。
`
