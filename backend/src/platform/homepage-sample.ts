import { buildStoreZip } from '../private-mini/package-builder';

/** 样例 zip 的下载路径与文件名：首页设置 → 自定义html官网 下方的「下载样例 zip 包」。 */
export const HOMEPAGE_SAMPLE_ZIP_PATH = '/api/public/homepage-site-sample.zip';
export const HOMEPAGE_SAMPLE_ZIP_NAME = 'homepage-sample.zip';

/** 标准 CRM 线索接口（机器通道 /api/v1，需带 ek_ API Key）：样例表单提交到这里，写入 Key 所属账号自己的 CRM。 */
export const HOMEPAGE_SAMPLE_LEAD_API = '/api/v1/crm/leads';
/** 样例里的 API Key 占位符：部署后替换成在「API Key 管理」生成的 ek_ Key。 */
export const HOMEPAGE_SAMPLE_API_KEY_PLACEHOLDER = 'ek_请替换成你的APIKey';

const SAMPLE_INDEX_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>我的企业官网 · 样例</title>
  <meta name="description" content="自定义html官网样例包：展示目录结构、相对路径引用与 CRM 客户留资表单。" />
  <!-- 静态资源一律使用相对路径（assets/...），不要写 /assets/... 或绝对域名 -->
  <link rel="stylesheet" href="assets/css/style.css" />
</head>
<body>
  <header class="site-header">
    <a class="brand" href="#top">我的企业官网</a>
    <nav class="nav">
      <a href="#about">关于我们</a>
      <a href="#research">加入共创调研</a>
      <a href="#contact">联系我们</a>
      <a class="login" href="/login">登录</a>
    </nav>
  </header>

  <main id="top">
    <section class="hero">
      <h1>这是你的自定义官网首页</h1>
      <p>上传 zip 包并切换为「自定义html官网」后，访客访问站点根地址会自动打开这个页面。</p>
      <div class="actions">
        <a class="btn primary" href="#research">加入共创调研</a>
        <a class="btn" href="/login?mode=register">免费注册</a>
      </div>
    </section>

    <section id="about" class="section">
      <h2>关于我们</h2>
      <p>这是样例包内置的一段说明，替换成你自己的内容即可。</p>
      <button id="hello-btn" class="btn" type="button">点我试试 JS</button>
      <p id="hello-output" class="muted" aria-live="polite"></p>
    </section>

    <!-- 客户留资表单：提交到标准 CRM 线索接口 POST /api/v1/crm/leads（机器通道，需带 x-api-key），
         线索进入 Key 所属账号自己的 CRM「线索」，来源「官网留资」。
         注意：必须在 assets/js/main.js 顶部配置 LEAD_API_KEY（ek_ 开头的 API Key），
         否则提交会失败并提示先配置 API Key。 -->
    <section id="research" class="section">
      <div class="form-card">
        <h2>加入共创调研</h2>
        <p class="muted">提交后 1 个工作日内由产业顾问联系你</p>
        <!-- 部署提示：配好 API Key 后可删除这一行 -->
        <p class="muted deploy-tip" id="lead-key-tip">上线前请先在 <code>assets/js/main.js</code> 顶部把 <code>LEAD_API_KEY</code> 替换为「模型服务 → API Key 管理」生成的 <code>ek_</code> API Key，否则无法通过 CRM 收集线索。</p>
        <form id="lead-form" method="post" action="/api/v1/crm/leads" novalidate>
          <div class="field-row">
            <label class="field">
              <span class="field-label">姓名 / 企业简称</span>
              <input class="input" name="name" placeholder="例如：李总 / 云茶商贸" maxlength="60" autocomplete="name" required />
            </label>
            <label class="field">
              <span class="field-label">手机号</span>
              <input class="input" name="phone" placeholder="11 位手机号" maxlength="11" inputmode="tel" autocomplete="tel" required />
            </label>
          </div>
          <label class="field">
            <span class="field-label">企业名称（选填）</span>
            <input class="input" name="company" placeholder="用于匹配同行业案例" maxlength="200" />
          </label>
          <div class="field-row">
            <label class="field">
              <span class="field-label">关注产业</span>
              <select class="input" name="industry">
                <option value="tea">茶叶产业</option>
                <option value="flower">鲜花产业</option>
                <option value="coffee">咖啡产业</option>
                <option value="herb">中药材产业</option>
                <option value="travel">旅游产业</option>
                <option value="agri">农业产业</option>
                <option value="other">其他产业</option>
              </select>
            </label>
            <label class="field">
              <span class="field-label">合作意向</span>
              <select class="input" name="intent">
                <option value="growth">增长与获客</option>
                <option value="supply">供应链与门店</option>
                <option value="joint">产业联合运营</option>
                <option value="other">其他 / 想先了解</option>
              </select>
            </label>
          </div>
          <label class="field">
            <span class="field-label">想先解决的问题（选填）</span>
            <input class="input" name="note" placeholder="例如：经销返利总算不清" maxlength="2000" />
          </label>
          <button class="btn primary submit" type="submit">提交并领取诊断报告</button>
          <p class="muted tip">我们只用这些信息联系你，不做营销外呼。提交即表示同意《隐私说明》。</p>
          <p id="lead-status" class="form-status" role="status" aria-live="polite" hidden></p>
        </form>
      </div>
    </section>

    <section id="contact" class="section">
      <h2>联系我们</h2>
      <p>邮箱：hello@example.com · 电话：010-00000000</p>
    </section>
  </main>

  <footer class="site-footer">
    <p>© <span id="year"></span> 我的企业 · 样例官网</p>
  </footer>

  <script src="assets/js/main.js" defer></script>
</body>
</html>
`;

const SAMPLE_CSS = `/* 自定义html官网样例样式：使用相对路径引用，无需任何构建工具 */
:root {
  --ink: #0f172a;
  --muted: #64748b;
  --brand: #2563eb;
  --brand-ink: #ffffff;
  --line: #e2e8f0;
  --bg: #f8fafc;
  --card: #ffffff;
  --danger: #dc2626;
  --success: #16a34a;
}

* {
  box-sizing: border-box;
}

html {
  scroll-behavior: smooth;
}

body {
  margin: 0;
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
  color: var(--ink);
  background: var(--bg);
  line-height: 1.7;
}

.site-header {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 24px;
  background: rgba(255, 255, 255, 0.92);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--line);
}

.brand {
  font-weight: 700;
  color: var(--ink);
  text-decoration: none;
}

.nav {
  display: flex;
  align-items: center;
  gap: 18px;
  font-size: 14px;
}

.nav a {
  color: var(--ink);
  text-decoration: none;
}

.nav a:hover {
  color: var(--brand);
}

.nav .login {
  padding: 6px 14px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: #fff;
}

.hero {
  max-width: 960px;
  margin: 0 auto;
  padding: 96px 24px 64px;
  text-align: center;
}

.hero h1 {
  font-size: clamp(28px, 5vw, 48px);
  margin: 0 0 16px;
  letter-spacing: -0.02em;
}

.hero p {
  max-width: 640px;
  margin: 0 auto 28px;
  color: var(--muted);
  font-size: 16px;
}

.actions {
  display: flex;
  justify-content: center;
  gap: 12px;
  flex-wrap: wrap;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 10px 20px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: #fff;
  color: var(--ink);
  font-size: 14px;
  text-decoration: none;
  cursor: pointer;
}

.btn.primary {
  border-color: var(--brand);
  background: var(--brand);
  color: var(--brand-ink);
}

.btn:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.section {
  max-width: 960px;
  margin: 0 auto;
  padding: 48px 24px;
  border-top: 1px solid var(--line);
}

.section h2 {
  margin: 0 0 12px;
  font-size: 22px;
}

.muted {
  color: var(--muted);
  font-size: 14px;
}

/* 客户留资表单 */
.form-card {
  max-width: 640px;
  margin: 0 auto;
  padding: 28px;
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 16px;
  box-shadow: 0 12px 32px rgba(15, 23, 42, 0.06);
}

.form-card h2 {
  margin: 0 0 4px;
}

.field-row {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 14px;
}

.field-label {
  font-size: 13px;
  color: var(--ink);
}

.input {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  font-size: 14px;
  color: var(--ink);
  background: #fff;
  font-family: inherit;
}

.input:focus {
  outline: 2px solid rgba(37, 99, 235, 0.25);
  border-color: var(--brand);
}

.submit {
  width: 100%;
  margin-top: 20px;
  padding: 12px 20px;
  font-size: 15px;
}

.tip {
  margin: 12px 0 0;
}

.form-status {
  margin: 12px 0 0;
  font-size: 14px;
}

.form-status[data-tone="ok"] {
  color: var(--success);
}

.form-status[data-tone="err"] {
  color: var(--danger);
}

.deploy-tip {
  margin: 0 0 4px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px dashed #f59e0b;
  background: #fffbeb;
  color: #92400e;
  font-size: 13px;
  line-height: 1.7;
}

.deploy-tip code {
  padding: 1px 5px;
  border-radius: 4px;
  background: rgba(146, 64, 14, 0.1);
  font-size: 12px;
}

.site-footer {
  padding: 28px 24px;
  text-align: center;
  color: var(--muted);
  font-size: 13px;
  border-top: 1px solid var(--line);
}

@media (max-width: 640px) {
  .field-row {
    grid-template-columns: 1fr;
  }

  .site-header {
    flex-wrap: wrap;
  }
}
`;

const SAMPLE_JS = `/* 自定义html官网样例脚本：使用相对路径引用，无需构建工具 */
(function () {
  "use strict";

  /** 标准 CRM 线索接口（机器通道）：POST /api/v1/crm/leads，需在请求头带 ek_ API Key。 */
  var LEAD_API = "/api/v1/crm/leads";
  /** 在「API Key 管理」(/developer/keys) 生成 ek_ Key 后替换这里；否则提交会提示先配置 API Key。其他场景可放自己的服务端转发，不要泄露 Key。 */
  var LEAD_API_KEY = "ek_请替换成你的APIKey";
  var LEAD_API_KEY_PLACEHOLDER = "ek_请替换成你的APIKey";

  var yearEl = document.getElementById("year");
  if (yearEl) yearEl.textContent = String(new Date().getFullYear());

  var helloBtn = document.getElementById("hello-btn");
  var helloOutput = document.getElementById("hello-output");
  if (helloBtn && helloOutput) {
    helloBtn.addEventListener("click", function () {
      helloOutput.textContent = "样式与脚本都已正常加载：assets/css/style.css + assets/js/main.js";
    });
  }

  /* ── 客户留资表单：提交到平台公开的 CRM 留资接口 ── */
  var form = document.getElementById("lead-form");
  var statusEl = document.getElementById("lead-status");
  if (!form || !statusEl) return;

  function showStatus(tone, text) {
    statusEl.hidden = false;
    statusEl.dataset.tone = tone;
    statusEl.textContent = text;
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var data = new FormData(form);
    var name = String(data.get("name") || "").trim();
    var phone = String(data.get("phone") || "").trim();
    if (name.length < 2) {
      showStatus("err", "请填写姓名或企业简称（至少 2 个字）。");
      return;
    }
    if (!/^1[3-9]\\d{9}$/.test(phone)) {
      showStatus("err", "请填写 11 位手机号码，便于我们回电。");
      return;
    }
    if (!LEAD_API_KEY || LEAD_API_KEY === LEAD_API_KEY_PLACEHOLDER) {
      showStatus(
        "err",
        "尚未配置 CRM API Key：请先在 assets/js/main.js 顶部把 LEAD_API_KEY 替换为「模型服务 → API Key 管理」生成的 ek_ Key，再提交。",
      );
      return;
    }
    var company = String(data.get("company") || "").trim();
    var industry = String(data.get("industry") || "").trim();
    var intent = String(data.get("intent") || "").trim();
    var note = String(data.get("note") || "").trim();
    // 标准 CRM 线索字段：name / contactName / phone / source / remark；
    // 本表单独有的字段放进 custom（任意 JSON 对象，原样入库）。
    var payload = {
      name: company || name,
      contactName: name,
      phone: phone,
      source: "官网留资",
      stage: "NEW",
      remark: [
        company ? "企业名称：" + company : "",
        industry ? "关注产业：" + industry : "",
        intent ? "合作意向：" + intent : "",
        note ? "想先解决的问题：" + note : "",
      ]
        .filter(Boolean)
        .join("\\n"),
      custom: {
        company: company,
        industry: industry,
        intent: intent,
        note: note,
        page: window.location.href,
      },
    };
    var button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = true;
    showStatus("ok", "正在提交…");

    // 用 window["fetch"] 调用标准 Fetch API（等价于 fetch，纯浏览器 JS 即可调用，无需 SDK）
    window["fetch"](LEAD_API, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": LEAD_API_KEY,
      },
      body: JSON.stringify(payload),
    })
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (body) {
            if (!response.ok || (body && typeof body.code === "number" && body.code !== 0)) {
              throw new Error((body && body.message) || "HTTP " + response.status);
            }
            return body;
          });
      })
      .then(function () {
        showStatus("ok", "已收到，我们会在 1 个工作日内联系你（工作时间 9:00–18:30）。");
        form.reset();
      })
      .catch(function (error) {
        showStatus("err", "提交失败：" + (error && error.message ? error.message : "请稍后重试") + "。可直接致电 18487298667。");
      })
      .then(function () {
        if (button) button.disabled = false;
      });
  });
})();
`;

const SAMPLE_README = `# 自定义html官网 · 样例 ZIP 包

把一个静态官网打包成 zip 上传到「平台管理后台 → 系统设置 → 首页设置 → 自定义html官网」即可替换站点首页。

## 目录结构

\`\`\`
index.html              页面入口（必须；默认入口为 index.html）
assets/
  css/style.css        样式
  js/main.js           脚本（含客户留资表单提交）
README.md               本说明（不会在页面上展示）
\`\`\`

## 规则

1. **入口文件**：zip 根目录必须有 \`index.html\`；没有时系统会取包内第一个 html 作为入口。
2. **相对路径**：页面里的样式、脚本、图片请使用相对路径（如 \`assets/css/style.css\`、\`assets/js/main.js\`、\`assets/img/logo.png\`），不要写 \`/assets/...\` 这类站内绝对路径。
3. **站内链接**：指向登录 / 注册可直接写 \`/login\`、\`/login?mode=register\`。
4. **体积限制**：zip 包不超过 100MB，解压后不超过 512MB，文件条目不超过 20000 个。
5. **压缩方式**：标准 store / deflate 的 zip 即可（Windows「压缩为 ZIP」、macOS 右键「压缩」、\`zip -r\` 都可以）。
6. **上传生效**：选择「自定义html官网」后上传 zip 包会自动保存并生效；访客访问站点根地址会自动打开自定义官网。

## 客户留资（标准 CRM 线索 API）

CRM 是标准 REST API，不只为官网服务：任何客户端（浏览器、脚本、机器人）都可以用 JSON 直接调用，
不需要 SDK。每个账号的 CRM 相互独立——Key 属于哪个账号，线索就写进那个账号自己的 CRM。

- 新建线索：\`POST ${HOMEPAGE_SAMPLE_LEAD_API}\`
- 查询线索：\`GET ${HOMEPAGE_SAMPLE_LEAD_API}\`（支持 \`page\`、\`pageSize\`、\`view\`、\`stage\`、\`keyword\`）
- 鉴权：请求头 \`x-api-key: ek_...\`（也可用 \`Authorization: Bearer ek_...\`），Key 在「API Key 管理」（\`/developer/keys\`）生成。
- 身份：Key 所属账号；线索归属该账号当前主体下的 CRM，受该账号 CRM 成员与角色权限约束。
- 接口清单与在线调试：平台「模型服务 → API-MCP-Skill → API」页签，或 \`GET /api/openapi.json\`。

样例表单 \`assets/js/main.js\` 里的 \`LEAD_API_KEY\` 请替换成你自己的 \`ek_\` Key。
**注意：Key 写在前端页面会被访问者看到**，公开官网建议改成自己的服务端代为转发，或用表单收集后由服务端调用本接口。

请求体（JSON，\`name\` 必填）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| \`name\` | 是 | 线索名称（1–120 字），如企业名或联系人名 |
| \`contactName\` | 否 | 联系人姓名 |
| \`phone\` | 否 | 联系电话 |
| \`email\` | 否 | 联系邮箱 |
| \`source\` | 否 | 来源，默认 \`API\`；样例传「官网留资」 |
| \`stage\` | 否 | 阶段：\`NEW\` / \`FOLLOWING\` / \`INTERESTED\` / \`SUCCESS\` / \`FAIL\`，默认 \`NEW\` |
| \`ownerId\` | 否 | 负责人账号 id，默认 Key 所属账号本人 |
| \`poolId\` | 否 | 线索池 id，大于 0 时线索入池 |
| \`products\` | 否 | 意向产品数组 |
| \`remark\` | 否 | 备注（最多 2000 字） |
| \`custom\` | 否 | 自定义字段（任意 JSON 对象，原样入库，可放表单独有字段） |

请求示例（纯 JS / fetch）：

\`\`\`js
await window.fetch("${HOMEPAGE_SAMPLE_LEAD_API}", {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "x-api-key": "ek_你的Key",
  },
  body: JSON.stringify({
    name: "云茶商贸",
    contactName: "李总",
    phone: "13800138000",
    source: "官网留资",
    remark: "想先解决经销返利对账",
    custom: { industry: "tea", intent: "growth", page: location.href },
  }),
});
\`\`\`

curl 示例：

\`\`\`bash
curl -X POST "http://127.0.0.1:1690${HOMEPAGE_SAMPLE_LEAD_API}" \\
  -H "Content-Type: application/json" \\
  -H "x-api-key: ek_你的Key" \\
  -d '{"name":"云茶商贸","contactName":"李总","phone":"13800138000","source":"官网留资","custom":{"industry":"tea"}}'
\`\`\`

成功响应：统一信封 \`{"code":0,"message":"ok","data":{...线索字段}}\`；
失败时 \`code\` 非 0，\`message\` 为中文说明（如 \`401\` Key 无效、\`403\` 无 CRM 权限、\`422\` 参数格式不正确）。

跨域调用说明：官网与平台同域部署时可直接使用相对地址 \`${HOMEPAGE_SAMPLE_LEAD_API}\`；
官网部署在其它域名时，需把官网域名加入后端环境变量 \`CORS_ORIGIN_PATTERNS\`。
`;

/**
 * 生成「自定义html官网」样例 zip 包：包含可运行的 index.html（含客户留资表单）、样式、脚本与说明，
 * 管理员下载后参照结构修改再上传。
 * 每次现场生成（buildStoreZip 是纯内存 store 模式），不在仓库里存二进制。
 * @returns zip 文件字节。
 */
export function buildHomepageSampleZip(): Buffer {
  const mtime = new Date('2026-01-01T00:00:00Z');
  return buildStoreZip([
    {
      name: 'index.html',
      content: Buffer.from(SAMPLE_INDEX_HTML, 'utf8'),
      mtime,
    },
    {
      name: 'assets/css/style.css',
      content: Buffer.from(SAMPLE_CSS, 'utf8'),
      mtime,
    },
    {
      name: 'assets/js/main.js',
      content: Buffer.from(SAMPLE_JS, 'utf8'),
      mtime,
    },
    { name: 'README.md', content: Buffer.from(SAMPLE_README, 'utf8'), mtime },
  ]);
}
