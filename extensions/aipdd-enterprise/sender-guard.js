// 消息来源护栏：后台的 onMessage 在分发前先过这里，只接受本插件自身上下文发来的消息。
// 合法来源只有两类：
//   1) 插件页面（侧边栏 sidepanel.js）：sender.id 是本插件 id、sender.url 为 chrome-extension://<id>/...、无 sender.tab；
//   2) 本插件注入的内容脚本（publisher / collector / metrics / outreach / bridge / rpa-executor）：
//      sender.id 同样是本插件 id，但带 sender.tab。
// 其它插件发来的消息 sender.id 是对方的 id，网页脚本根本不持有 chrome.runtime，一律拒绝。
// 由 background.js 顶部 importScripts 载入，与其它后台模块共用同一个 Service Worker 全局作用域。
(() => {
  if (self.AIPDD_SENDER_GUARD) return;

  // 本地自动化控制指令：只允许插件页面（侧边栏）发起，内容脚本不能驱动本机浏览器。
  const CONTROL_PREFIXES = ["AIPDD_RPA_", "AIPDD_AGENT_"];

  // 例外：这两条指令本来就是页面里的执行器（rpa-executor.js）按用户操作发出的，sender.tab 必然存在。
  // 停止按钮就在被控页面上，录制事件也来自被录页面，都关在 tab 里反而会让用户点不动「停止」。
  const PAGE_ORIGIN_TYPES = new Set(["AIPDD_RPA_STOP", "AIPDD_AGENT_RECORD_EVENT"]);

  /** 是否放行这条消息：先认来源是本插件，再按指令类别区分插件页面与内容脚本。 */
  function allow(message, sender) {
    if (!sender || sender.id !== chrome.runtime.id) return false;
    const type = String(message?.type || "");
    if (!CONTROL_PREFIXES.some((prefix) => type.startsWith(prefix))) return true;
    if (PAGE_ORIGIN_TYPES.has(type)) return true;
    // 无 sender.tab ＝ 插件页面（侧边栏 / 后台）；有 tab ＝ 内容脚本。
    return !sender.tab;
  }

  self.AIPDD_SENDER_GUARD = { allow };
})();
