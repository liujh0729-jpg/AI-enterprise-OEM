/**
 * 富文本端上清洗：rich-text 不执行脚本，但后端 HTML 仍可能带外链图片、钓鱼 href、
 * 跟踪像素和奇怪的内联样式，所以标签、属性、协议全部按白名单重建。
 * 规则与 brand-mall-miniprogram/components/diy/richText/index.js 同一套（精简版）；
 * 原生小程序包没有构建步骤，每个终端各放一份，改规则时四处一起改。
 *
 * 纯 ES5：老基础库直接执行这份文件。
 */

/* 连内容一起丢：里面的“文字”是代码或标记，不能以正文形式漏出来。 */
var DROP_WITH_CONTENT = ["script", "style", "noscript", "template", "svg", "math"];

/* 允许保留的标签 → 允许的属性；不在表内的标签整体脱壳（保留内部文字）。 */
var ALLOWED_TAGS = {
  p: [],
  div: [],
  br: [],
  span: ["style"],
  b: [],
  strong: [],
  i: [],
  em: [],
  u: [],
  s: [],
  strike: [],
  del: [],
  sub: [],
  sup: [],
  mark: [],
  h1: [],
  h2: [],
  h3: [],
  h4: [],
  h5: [],
  h6: [],
  ul: [],
  ol: [],
  li: [],
  blockquote: [],
  code: [],
  pre: [],
  hr: [],
  table: [],
  thead: [],
  tbody: [],
  tfoot: [],
  tr: [],
  caption: [],
  td: ["colspan", "rowspan"],
  th: ["colspan", "rowspan"],
  a: ["href"],
  font: ["color"],
  img: ["src", "alt", "width", "height", "style"],
};

/* 行内样式只放行排版类声明，挡掉 position / expression / background url 等。 */
var ALLOWED_STYLES = [
  "color",
  "background-color",
  "font-weight",
  "font-style",
  "text-decoration",
  "text-align",
  "max-width",
];

var NAMED_ENTITIES = {
  colon: ":",
  tab: "\t",
  newline: "\n",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

var ATTRIBUTE_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g;

/* 只用于协议判定：超出 BMP 的码点一律当作可疑字符。 */
function entityChar(code) {
  if (!(code > 0) || code > 0xffff) return "\uffff";
  return String.fromCharCode(code);
}

function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, function (all, hex) {
      return entityChar(parseInt(hex, 16));
    })
    .replace(/&#(\d+);/g, function (all, dec) {
      return entityChar(parseInt(dec, 10));
    })
    .replace(/&([a-z]+);/gi, function (all, name) {
      var value = NAMED_ENTITIES[name.toLowerCase()];
      return value === undefined ? all : value;
    });
}

function escapeAttr(value) {
  return String(value)
    /* 已成立的实体不动，只补裸 &，避免多轮重写把 & 吃成 &amp;amp;。 */
    .replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/* 只接受 https 资源；先解实体再去空白，挡掉 `java&#115;cript:` 这类编码绕过。 */
function safeHttpsUrl(raw) {
  var value = String(raw || "").trim();
  if (!value) return "";
  var decoded = decodeEntities(value)
    .replace(/[\u0000-\u0020\u007f]+/g, "")
    .toLowerCase();
  if (decoded.indexOf("https://") !== 0) return "";
  if (/(javascript|vbscript|data):/.test(decoded)) return "";
  return value;
}

function sanitizeStyle(value) {
  var kept = [];
  var declarations = String(value).split(";");
  for (var i = 0; i < declarations.length; i += 1) {
    var declaration = declarations[i];
    var index = declaration.indexOf(":");
    if (index < 0) continue;
    var prop = declaration.slice(0, index).trim().toLowerCase();
    var rawValue = declaration.slice(index + 1).trim();
    if (ALLOWED_STYLES.indexOf(prop) < 0) continue;
    if (/url\(|expression|javascript:|@|<|>|\\/i.test(rawValue)) continue;
    if (!/^[\w\s#(),.%/-]+$/.test(rawValue)) continue;
    kept.push(prop + ":" + rawValue);
  }
  return kept.join(";");
}

/* 单遍标签重写：白名单内重建标签与属性，白名单外整体脱壳。 */
function rewriteTags(html) {
  return String(html).replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g,
    function (all, closing, rawName, attrText) {
      var name = rawName.toLowerCase();
      var allowed = ALLOWED_TAGS[name];
      if (!allowed) return "";
      if (closing) return "</" + name + ">";

      var selfClosing = /\/\s*$/.test(attrText);
      var body = selfClosing ? attrText.replace(/\/\s*$/, "") : attrText;
      var kept = [];

      ATTRIBUTE_RE.lastIndex = 0;
      var token = ATTRIBUTE_RE.exec(body);
      while (token !== null) {
        var attr = token[1].toLowerCase();
        var value =
          token[2] !== undefined
            ? token[2]
            : token[3] !== undefined
              ? token[3]
              : token[4] !== undefined
                ? token[4]
                : "";
        // 先推进再处理，下面的 continue 不会卡住循环。
        token = ATTRIBUTE_RE.exec(body);

        if (allowed.indexOf(attr) < 0) continue;
        if (attr === "href") {
          var href = safeHttpsUrl(value);
          if (!href) continue;
          kept.push('href="' + escapeAttr(href) + '"');
          kept.push('rel="noopener noreferrer nofollow"');
        } else if (attr === "src") {
          var src = safeHttpsUrl(value);
          if (!src) continue;
          kept.push('src="' + escapeAttr(src) + '"');
        } else if (attr === "alt") {
          kept.push('alt="' + escapeAttr(value.slice(0, 200)) + '"');
        } else if (
          attr === "width" ||
          attr === "height" ||
          attr === "colspan" ||
          attr === "rowspan"
        ) {
          if (!/^\d{1,5}$/.test(value.trim())) continue;
          kept.push(attr + '="' + value.trim() + '"');
        } else if (attr === "style") {
          var style = sanitizeStyle(value);
          if (style) kept.push('style="' + escapeAttr(style) + '"');
        } else if (attr === "color") {
          if (!/^#[0-9a-f]{3,8}$|^[a-z]+$/i.test(value.trim())) continue;
          kept.push('color="' + escapeAttr(value.trim()) + '"');
        }
      }

      if (name === "br" || name === "img" || name === "hr") selfClosing = true;
      return "<" + name + (kept.length ? " " + kept.join(" ") : "") + (selfClosing ? "/" : "") + ">";
    }
  );
}

/** 入口：任意后端 HTML → 可安全交给 <rich-text nodes> 的字符串。 */
function sanitize(input) {
  if (!input) return "";
  var html = String(input)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<![^>]*>/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "");

  for (var i = 0; i < DROP_WITH_CONTENT.length; i += 1) {
    var drop = DROP_WITH_CONTENT[i];
    // 先处理未闭合的开标签：一路丢到文尾，避免 `<script>alert(1)` 只剩 alert(1)。
    html = html.replace(
      new RegExp("<" + drop + "\\b(?![\\s\\S]*<\\/" + drop + "\\s*>)[\\s\\S]*$", "gi"),
      ""
    );
    html = html.replace(
      new RegExp("<" + drop + "\\b[^>]*>[\\s\\S]*?<\\/" + drop + "\\s*>", "gi"),
      ""
    );
    html = html.replace(new RegExp("<" + drop + "\\b[^>]*/?>", "gi"), "");
  }

  // 反复重写直到稳定，堵 `<scr<pt>ipt>` 这类跨 token 拼回来的绕过。
  var pass = html;
  for (var k = 0; k < 6; k += 1) {
    var next = rewriteTags(pass);
    if (next === pass) break;
    pass = next;
  }

  return pass
    .replace(/(?:<br\/?>\s*){3,}/gi, "<br><br>")
    .replace(/(?:<p><\/p>\s*){3,}/gi, "<p></p>")
    .trim();
}

module.exports = { sanitize: sanitize };
