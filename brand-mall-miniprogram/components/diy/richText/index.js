const diy = require("../../../utils/diy-render");

/**
 * 富文本：后端下发的 HTML 在这里再做一道端上白名单清洗。
 * rich-text 不执行脚本，但仍可被 <image src> 外链、恶意 href 做成钓鱼/跟踪像素，
 * 因此标签、属性、协议全部按白名单重建，只保留常见排版标签与 https 资源。
 */

// 连内容一起丢：里面的“文字”是代码或标记，不能以正文形式漏出来。
var DROPPED_WITH_CONTENT = ["script", "style", "noscript", "template", "svg", "math"];

// 只脱壳、保留文字：这些元素的能力（外联/表单/媒体）必须杀掉，但正文不能丢。
var DROPPED_KEEPING_TEXT = [
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "form",
  "input",
  "textarea",
  "select",
  "option",
  "optgroup",
  "button",
  "link",
  "meta",
  "base",
  "audio",
  "video",
  "canvas",
  "marquee",
  "details",
  "summary",
  "dialog",
];

// 允许保留的标签 → 允许的属性；不在表内的标签整体脱壳。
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

// 行内样式只放行排版类声明，挡掉 position/expression/background url 等。
var ALLOWED_STYLE_PROPERTIES = [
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

var ATTRIBUTE_RE = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function entityToChar(code) {
  // 只用于协议判定：超出 BMP 的码点一律当作可疑字符。
  if (!(code > 0) || code > 0xffff) return "\uffff";
  return String.fromCharCode(code);
}

function decodeEntities(text) {
  return String(text)
    .replace(/&#x([0-9a-f]+);/gi, function (match, hex) {
      return entityToChar(parseInt(hex, 16));
    })
    .replace(/&#(\d+);/g, function (match, dec) {
      return entityToChar(parseInt(dec, 10));
    })
    .replace(/&([a-z]+);/gi, function (match, name) {
      var value = NAMED_ENTITIES[name.toLowerCase()];
      return value === undefined ? match : value;
    });
}

function escapeAttrValue(value) {
  return String(value)
    // 已成立的实体不动，只补裸 &，避免多轮重写把 & 吃成 &amp;amp;。
    .replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** 只接受 https 资源；先解实体再去空白，挡掉 `java&#115;cript:` 这类编码绕过。 */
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
    if (ALLOWED_STYLE_PROPERTIES.indexOf(prop) < 0) continue;
    if (/url\(|expression|javascript:|@|<|>|\\/i.test(rawValue)) continue;
    if (!/^[\w\s#(),.%/-]+$/.test(rawValue)) continue;
    kept.push(prop + ":" + rawValue);
  }
  return kept.join(";");
}

/** 单遍标签重写：白名单内重建标签与属性，白名单外整体脱壳。 */
function rewriteTags(html) {
  return String(html).replace(
    /<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^>]*)>/g,
    function (match, closing, nameRaw, attrText) {
      var name = nameRaw.toLowerCase();
      var allowedAttrs = ALLOWED_TAGS[name];
      if (!allowedAttrs) return "";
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

        if (allowedAttrs.indexOf(attr) < 0) continue;
        if (attr === "href") {
          var href = safeHttpsUrl(value);
          if (!href) continue;
          kept.push('href="' + escapeAttrValue(href) + '"');
          kept.push('rel="noopener noreferrer nofollow"');
        } else if (attr === "src") {
          var src = safeHttpsUrl(value);
          if (!src) continue;
          kept.push('src="' + escapeAttrValue(src) + '"');
        } else if (attr === "alt") {
          kept.push('alt="' + escapeAttrValue(value.slice(0, 200)) + '"');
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
          if (style) kept.push('style="' + escapeAttrValue(style) + '"');
        } else if (attr === "color") {
          if (!/^#[0-9a-f]{3,8}$|^[a-z]+$/i.test(value.trim())) continue;
          kept.push('color="' + escapeAttrValue(value.trim()) + '"');
        }
      }

      if (name === "br" || name === "img" || name === "hr") selfClosing = true;
      return "<" + name + (kept.length ? " " + kept.join(" ") : "") + (selfClosing ? "/" : "") + ">";
    },
  );
}

function sanitizeRichHtml(input) {
  if (!input) return "";
  var html = String(input)
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<![^>]*>/g, "")
    .replace(/<\?[\s\S]*?\?>/g, "");

  for (var i = 0; i < DROPPED_WITH_CONTENT.length; i += 1) {
    var drop = DROPPED_WITH_CONTENT[i];
    // 先处理未闭合的开标签：一路丢到文尾，避免 `<script>alert(1)` 只剩 alert(1)。
    html = html.replace(
      new RegExp("<" + drop + "\\b(?![\\s\\S]*<\\/" + drop + "\\s*>)[\\s\\S]*$", "gi"),
      "",
    );
    html = html.replace(
      new RegExp("<" + drop + "\\b[^>]*>[\\s\\S]*?<\\/" + drop + "\\s*>", "gi"),
      "",
    );
    html = html.replace(new RegExp("<" + drop + "\\b[^>]*/?>", "gi"), "");
  }

  for (var j = 0; j < DROPPED_KEEPING_TEXT.length; j += 1) {
    var strip = DROPPED_KEEPING_TEXT[j];
    html = html.replace(
      new RegExp("<" + strip + "\\b[^>]*>([\\s\\S]*?)<\\/" + strip + "\\s*>", "gi"),
      "$1",
    );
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

Component({
  properties: {
    props: { type: Object, value: {} },
    ctx: { type: Object, value: {} },
  },
  data: {
    html: "",
  },
  attached() {
    const props = this.properties.props || {};
    this.setData({ html: sanitizeRichHtml(diy.str(props.html).trim()) });
  },
});
