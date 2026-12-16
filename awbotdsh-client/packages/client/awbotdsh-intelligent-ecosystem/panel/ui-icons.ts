// 面板共享图标库：统一 Word / Excel / PPT 头部功能区与标题栏的线性图标。
// 独立浏览器脚本；编辑器在缺失该脚本时会退回原有字符/文案，不影响功能。
(function () {
  'use strict'

  var PATHS: Record<string, string> = {
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v1"/>',
    redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H10a6 6 0 0 0-6 6v1"/>',
    brush: '<path d="M18.4 2.6a2 2 0 0 1 2.8 2.8L10.4 16.2l-3.2 1.1 1.1-3.2Z"/><path d="M4 20c1.6-.4 2.9-1.3 3.7-2.8"/>',
    search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
    cut: '<circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><path d="M8.1 7.6 20 18M8.1 16.4 20 6"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
    paste: '<rect x="6" y="4" width="12" height="17" rx="2"/><path d="M9 4V3h6v1"/><path d="M9 10h6M9 14h6"/>',
    print: '<path d="M7 8V4h10v4"/><rect x="4" y="8" width="16" height="8" rx="2"/><path d="M7 14h10v6H7z"/>',
    alignLeft: '<path d="M4 6h16M4 10h10M4 14h16M4 18h8"/>',
    alignCenter: '<path d="M4 6h16M7 10h10M4 14h16M8 18h8"/>',
    alignRight: '<path d="M4 6h16M10 10h10M4 14h16M12 18h8"/>',
    alignJustify: '<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.1.1l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1"/><path d="M14 11a5 5 0 0 0-7.1-.1l-2 2A5 5 0 0 0 12 20l1.1-1.1"/>',
    image: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="m21 16-4.5-4.5L6 19"/>',
    table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 4v16M15 4v16"/>',
    quote: '<path d="M9 7H5v5h4v5H5"/><path d="M19 7h-4v5h4v5h-4"/>',
    bulletList: '<path d="M9 6h11M9 12h11M9 18h11"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>',
    numberList: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="M4 5h1v3M4 8h2"/><path d="M4 12h2l-2 3h2"/><path d="M4 17h2l-2 3h2"/>',
    code: '<path d="m8 9-4 3 4 3M16 9l4 3-4 3M13 5l-2 14"/>',
    codeBlock: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m9 10-2 2 2 2M15 10l2 2-2 2"/>',
    download: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    duplicate: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>',
    arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>',
    arrowLeft: '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    arrowRight: '<path d="M5 12h14M13 6l6 6-6 6"/>',
    play: '<path d="m8 5 11 7-11 7Z"/>',
    text: '<path d="M5 6h14M12 6v13M9 19h6"/>',
    rect: '<rect x="4" y="6" width="16" height="12" rx="1.5"/>',
    ellipse: '<ellipse cx="12" cy="12" rx="8" ry="6"/>',
    pageBreak: '<path d="M4 6h16M4 18h16"/><path d="M4 12h16" stroke-dasharray="3 3"/>',
    upload: '<path d="M12 21V9"/><path d="m7 14 5-5 5 5"/><path d="M5 3h14"/>',
    spark: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/>',
    bold: '<path d="M7 5h6a3.5 3.5 0 0 1 0 7H7z"/><path d="M7 12h7a3.5 3.5 0 0 1 0 7H7z"/>',
    italic: '<path d="M10 5h7M7 19h7M14 5l-4 14"/>',
    underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4M5 20h14"/>',
    strike: '<path d="M5 12h14M16 6.5A4 4 0 0 0 12 4c-2.2 0-4 1.2-4 3s1.8 2.6 4 3c2.2.4 4 1.2 4 3s-1.8 3-4 3a4 4 0 0 1-4-2.5"/>',
    cloud: '<path d="M7 18a4 4 0 0 1-.4-8 6 6 0 0 1 11.5 1.5A3.5 3.5 0 0 1 17 18Z"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.6-4.2L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.6 4.2L20 16"/><path d="M20 20v-4h-4"/>',
    chart: '<path d="M4 20V4M4 20h16"/><path d="M8 16v-4M12 16V9M16 16v-6"/>',
    filter: '<path d="M4 5h16l-6 7v6l-4 2v-8Z"/>',
    sortAsc: '<path d="M8 5v14M5 8l3-3 3 3"/><path d="M13 7h7M13 12h5M13 17h3"/>',
    sortDesc: '<path d="M8 19V5M5 16l3 3 3-3"/><path d="M13 7h7M13 12h5M13 17h3"/>',
    calculate: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7h8M8 11h2M12 11h2M16 11h0M8 15h2M12 15h2M16 15h0M8 18h2M12 18h6"/>',
    autofit: '<path d="M4 5v14M20 5v14M8 12h8M8 12l2-2M8 12l2 2M16 12l-2-2M16 12l-2 2"/>',
    merge: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 12h16M12 5v14" stroke-dasharray="3 2"/>',
    unmerge: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 12h16"/><path d="M12 5v3M12 16v3" stroke-dasharray="2 2"/>',
    insertRow: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M12 7v10"/>',
    removeRow: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 12h16M8 8l8 8M16 8l-8 8"/>',
    check: '<path d="m5 12 4 4L19 6"/>',
    save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>',
  }

  function icon (name: string, size?: number): HTMLElement {
    var span = document.createElement('span')
    span.className = 'ui-icon'
    span.setAttribute('aria-hidden', 'true')
    var body = PATHS[String(name || '')]
    if (!body) return span
    var side = Number(size) || 14
    span.innerHTML = '<svg xmlns="http://www.w3.org/2000/svg" width="' + side + '" height="' + side + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>'
    return span
  }

  ;(window as any).AwbotdshInsightIcons = { icon: icon, paths: PATHS }
})()
