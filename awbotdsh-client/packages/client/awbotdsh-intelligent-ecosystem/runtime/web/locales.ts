const scope: any = window
;(function () {
  (function () {
    const LOCALES = (scope.SW_LOCALES = scope.SW_LOCALES || {})
    const LANGS = ['zh-CN', 'en', 'vi', 'ja', 'ar', 'fr', 'es', 'ru']
    const originals = new WeakMap()
    const attrOriginals = new WeakMap()
    const ATTRS = ['placeholder', 'title', 'aria-label']
    let currentLang = localStorage.getItem('sw-lang') || document.documentElement.lang || 'zh-CN'
    function tr(text, lang = currentLang) {
      if (!text || lang === 'zh-CN') return text
      const dict = LOCALES[lang]
      return dict && dict[text] !== undefined ? dict[text] : text
    }
    function translateTextNode(node) {
      if (!node.nodeValue || !node.nodeValue.trim()) return
      if (!originals.has(node)) originals.set(node, node.nodeValue)
      const raw = originals.get(node)
      const key = raw.trim()
      const value = tr(key)
      if (value !== key) node.nodeValue = raw.replace(key, value)
    }
    function translateElement(el) {
      if (!ATTRS.some(name => el.hasAttribute(name))) return
      if (!attrOriginals.has(el)) attrOriginals.set(el, {})
      const map = attrOriginals.get(el)
      for (const name of ATTRS) {
        if (!el.hasAttribute(name)) continue
        if (map[name] === undefined) map[name] = el.getAttribute(name)
        const raw = map[name]
        const value = tr(raw)
        if (value !== raw) el.setAttribute(name, value)
      }
    }
    function walk(root) {
      if (!root) return
      if (root.nodeType === Node.TEXT_NODE) return translateTextNode(root)
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
      let node
      while ((node = walker.nextNode())) translateTextNode(node)
      if (root.nodeType === Node.ELEMENT_NODE) translateElement(root)
      for (const el of root.querySelectorAll('*')) translateElement(el)
    }
    let scheduled = false
    const observer = new MutationObserver(() => {
      if (scheduled) return
      scheduled = true
      requestAnimationFrame(() => { scheduled = false; walk(document.body) })
    })
    function apply(lang: string, options: { persist?: boolean } = {}) {
      const next = LANGS.includes(lang) ? lang : 'zh-CN'
      currentLang = next
      if (options.persist !== false) localStorage.setItem('sw-lang', next)
      document.documentElement.lang = next
      document.documentElement.dir = next === 'ar' ? 'rtl' : 'ltr'
      walk(document.body)
      const publicSelect: any = document.getElementById('lang-select')
      if (publicSelect) publicSelect.value = next
      const adminSelect: any = document.getElementById('admin-lang')
      if (adminSelect) adminSelect.value = next
    }
    window.SW_I18N = { apply, tr, current: () => currentLang, languages: LANGS }
    if (document.body) { observer.observe(document.body, { childList: true, subtree: true }); apply(currentLang, { persist: false }) }
    else document.addEventListener('DOMContentLoaded', () => { observer.observe(document.body, { childList: true, subtree: true }); apply(currentLang, { persist: false }) })
  })()

  scope.SW_LOCALES.en = {
    '购买的灵晶仅限本世界使用，不能带到其他世界。': 'Lingjing you buy is usable only in this world and cannot be carried to another.',
    '灵晶只在本世界有效：每个世界有自己的灵晶，购买与收益都在本世界结算。': 'Lingjing is valid only in this world: each world has its own, and purchases and earnings settle here.',
    '我的详情': 'My profile', '博客': 'Blog', '相册与直播': 'Gallery & live', '文件资产': 'Files', '秘境': 'Mystery', '聊天': 'Chat', '三千世界': 'Three Thousand Worlds', '灵晶': 'Lingjing', '资料卡': 'Profile card', '足迹': 'Footprints', '管理后台': 'Admin', '数据与责任': 'Data & responsibility', '返回世界': 'Back to world', '本机私信': 'Local mail',
    '管理总览': 'Overview', '世界设置': 'World settings', '内容管理': 'Content', '成员与邀请': 'Members & invites', '聊天室': 'Chat rooms', '秘境 / 小组 / 活动': 'Mystery / groups / activities', '灵晶与支付': 'Lingjing & payments', 'RSS 发布': 'RSS publishing', '外部订阅': 'External feeds', 'Bot 搜索': 'Bot search', '云盘资产': 'Drive assets', '敏感词': 'Sensitive words', '三千世界 / DHT': 'Worlds / DHT', 'AIworkin 连接': 'AIworkin connection', '直播网络': 'Live network', '操作结果': 'Results',
    '登录': 'Sign in', '注册': 'Register', '退出登录': 'Sign out', '保存': 'Save', '保存设置': 'Save settings', '删除': 'Delete', '发布': 'Publish', '发送': 'Send', '搜索': 'Search', '取消': 'Cancel', '查看全部': 'View all', '管理': 'Manage', '编辑资料': 'Edit profile', '账号设置': 'Account', '登录 / 注册': 'Sign in / Register', '开始使用': 'Get started', '加入秘境': 'Join mystery', '报名': 'Sign up', '发帖': 'Post', '兑换': 'Redeem', '购买': 'Buy', '每日签到': 'Daily check-in', '支付完成': 'Paid', '标为已读': 'Mark read', '标为未读': 'Mark unread', '订阅': 'Subscribe', '打开': 'Open', '新建聊天室': 'New room', '创建成员': 'Create member', '生成邀请码': 'Create invite', '设置密码': 'Set password', '关闭密码': 'Disable password', '重建索引': 'Rebuild index', '发布索引': 'Publish index', '刷新 peer': 'Refresh peers', '修复副本': 'Repair replicas', '保存策展': 'Save curation', '添加': 'Add', '创建灵晶包': 'Create package', '保存规则': 'Save rule', '调整灵晶': 'Adjust points', '保存支付配置': 'Save payment config', '保存 RSS': 'Save RSS', '添加订阅': 'Add feed',
    '内容': 'Content', '关注': 'Following', '好友': 'Friends', '最近内容': 'Recent content', '欢迎来到小世界': 'Welcome to Small World', '这是你的独立小世界': 'This is your independent world', '快捷入口': 'Shortcuts', '三千世界搜索': 'Search worlds', '灵晶与签到': 'Lingjing & check-in', 'RSS 订阅': 'RSS subscriptions', '世界 RSS': 'World RSS', '编辑资料卡': 'Edit profile card', '我的灵晶': 'My Lingjing', '聊天与私聊': 'Chat & direct messages', '本世界': 'This world',
    '暂无内容': 'No content yet', '暂无相册或视频': 'No albums or videos yet', '暂无文件': 'No files yet', '暂无聊天室': 'No chat rooms yet', '暂无消息': 'No messages yet', '暂无 1v1 会话': 'No direct chats yet', '暂无帖子': 'No posts yet', '暂无小组。': 'No groups yet.', '暂无足迹': 'No footprints yet', '暂无会话': 'No threads yet', '暂无资料卡条目': 'No profile entries yet', '还没有内容': 'No content yet', '还没有资料卡条目': 'No profile entries yet', '去添加': 'Add one', '访客': 'Guest', '主人': 'Owner', '成员': 'Member',
    '这是你的独立小世界，账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 成员零关联。': 'This is your independent world. Accounts, content, relationships and chats stay on the owner device and have no link to AIworkin members.', '登录后可评论、聊天、参加秘境、签到和兑换。': 'Sign in to comment, chat, join mysteries, check in and redeem.', '登录后可 1v1 私聊。': 'Sign in to start a direct chat.', '登录后可评论。': 'Sign in to comment.', '登录后可留下足迹。': 'Sign in to leave a footprint.', '登录后可管理资料卡。': 'Sign in to manage your profile card.', '登录后可阅读本世界 Feed。': 'Sign in to read this world feed.', '请先登录': 'Please sign in first',
    '语言': 'Language', '主题': 'Theme', '松林': 'Forest', '海蓝': 'Ocean', '暖橙': 'Sunset', '暗夜': 'Midnight', '公开': 'Public', '仅好友可见': 'Friends only', '仅自己可见': 'Only me',
    '名称': 'Name', '标题': 'Title', '类型': 'Type', '可见性': 'Visibility', '正文': 'Body', '简介': 'Summary', '标签': 'Label', '值': 'Value', '动作': 'Action', '替换': 'Replacement', '模式': 'Mode', '每日上限': 'Daily limit', '分值': 'Points', '事件': 'Event', '原因': 'Reason', '成员 ID': 'Member ID', '变动': 'Delta', '用户名': 'Username', '显示名': 'Display name', '密码': 'Password', '邀请码': 'Invite code', '新密码': 'New password', '范围': 'Scope', '提示': 'Hint', '小组名称': 'Group name', '活动标题': 'Activity title', '名额': 'Capacity', '过期时间（毫秒时间戳，可选）': 'Expiry timestamp (optional)',
  }

  scope.SW_LOCALES.vi = {
    '我的详情': 'Trang của tôi', '博客': 'Blog', '相册与直播': 'Album & live', '文件资产': 'Tệp', '秘境': 'Bí cảnh', '聊天': 'Trò chuyện', '三千世界': 'Ba nghìn thế giới', '灵晶': 'Lingjing', '资料卡': 'Thẻ hồ sơ', '足迹': 'Dấu chân', '管理后台': 'Quản trị', '数据与责任': 'Dữ liệu & trách nhiệm', '返回世界': 'Về thế giới', '本机私信': 'Thư nội bộ',
    '管理总览': 'Tổng quan', '世界设置': 'Cài đặt thế giới', '内容管理': 'Nội dung', '成员与邀请': 'Thành viên & lời mời', '聊天室': 'Phòng chat', '秘境 / 小组 / 活动': 'Bí cảnh / nhóm / hoạt động', '灵晶与支付': 'Lingjing & thanh toán', 'RSS 发布': 'Xuất bản RSS', '外部订阅': 'Nguồn ngoài', 'Bot 搜索': 'Tìm kiếm Bot', '云盘资产': 'Tệp drive', '敏感词': 'Từ nhạy cảm', '三千世界 / DHT': 'Thế giới / DHT', 'AIworkin 连接': 'Kết nối AIworkin', '直播网络': 'Mạng live', '操作结果': 'Kết quả',
    '登录': 'Đăng nhập', '注册': 'Đăng ký', '退出登录': 'Đăng xuất', '保存': 'Lưu', '保存设置': 'Lưu cài đặt', '删除': 'Xóa', '发布': 'Đăng', '发送': 'Gửi', '搜索': 'Tìm kiếm', '取消': 'Hủy', '查看全部': 'Xem tất cả', '管理': 'Quản lý', '编辑资料': 'Sửa hồ sơ', '账号设置': 'Tài khoản', '登录 / 注册': 'Đăng nhập / Đăng ký', '开始使用': 'Bắt đầu', '加入秘境': 'Tham gia bí cảnh', '报名': 'Đăng ký', '发帖': 'Đăng bài', '兑换': 'Đổi', '购买': 'Mua', '每日签到': 'Điểm danh', '支付完成': 'Đã thanh toán', '标为已读': 'Đánh dấu đã đọc', '标为未读': 'Đánh dấu chưa đọc', '订阅': 'Theo dõi', '打开': 'Mở', '新建聊天室': 'Tạo phòng', '创建成员': 'Tạo thành viên', '生成邀请码': 'Tạo mã mời', '设置密码': 'Đặt mật khẩu', '关闭密码': 'Tắt mật khẩu', '重建索引': 'Xây lại chỉ mục', '发布索引': 'Xuất chỉ mục', '刷新 peer': 'Làm mới peer', '修复副本': 'Sửa bản sao', '保存策展': 'Lưu tuyển chọn', '添加': 'Thêm', '创建灵晶包': 'Tạo gói điểm', '保存规则': 'Lưu quy tắc', '调整灵晶': 'Điều chỉnh điểm', '保存支付配置': 'Lưu cấu hình thanh toán', '保存 RSS': 'Lưu RSS', '添加订阅': 'Thêm nguồn',
    '内容': 'Nội dung', '关注': 'Đang theo dõi', '好友': 'Bạn bè', '最近内容': 'Nội dung gần đây', '欢迎来到小世界': 'Chào mừng đến Thế giới nhỏ', '这是你的独立小世界': 'Đây là thế giới độc lập của bạn', '快捷入口': 'Lối tắt', '三千世界搜索': 'Tìm thế giới', '灵晶与签到': 'Lingjing & điểm danh', 'RSS 订阅': 'Theo dõi RSS', '世界 RSS': 'RSS thế giới', '编辑资料卡': 'Sửa thẻ hồ sơ', '我的灵晶': 'Lingjing của tôi', '聊天与私聊': 'Chat & tin nhắn riêng', '本世界': 'Thế giới này',
    '暂无内容': 'Chưa có nội dung', '暂无相册或视频': 'Chưa có album hoặc video', '暂无文件': 'Chưa có tệp', '暂无聊天室': 'Chưa có phòng chat', '暂无消息': 'Chưa có tin nhắn', '暂无 1v1 会话': 'Chưa có chat riêng', '暂无帖子': 'Chưa có bài đăng', '暂无小组。': 'Chưa có nhóm.', '暂无足迹': 'Chưa có dấu chân', '暂无会话': 'Chưa có hội thoại', '暂无资料卡条目': 'Chưa có mục hồ sơ', '还没有内容': 'Chưa có nội dung', '还没有资料卡条目': 'Chưa có mục hồ sơ', '去添加': 'Thêm ngay', '访客': 'Khách', '主人': 'Chủ', '成员': 'Thành viên',
    '这是你的独立小世界，账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 成员零关联。': 'Đây là thế giới độc lập của bạn. Tài khoản, nội dung, quan hệ và trò chuyện chỉ lưu trên thiết bị của chủ, không liên kết với thành viên AIworkin.', '登录后可评论、聊天、参加秘境、签到和兑换。': 'Đăng nhập để bình luận, trò chuyện, tham gia bí cảnh, điểm danh và đổi thưởng.', '登录后可 1v1 私聊。': 'Đăng nhập để chat riêng.', '登录后可评论。': 'Đăng nhập để bình luận.', '登录后可留下足迹。': 'Đăng nhập để để lại dấu chân.', '登录后可管理资料卡。': 'Đăng nhập để quản lý thẻ hồ sơ.', '登录后可阅读本世界 Feed。': 'Đăng nhập để đọc feed thế giới.', '请先登录': 'Vui lòng đăng nhập',
    '语言': 'Ngôn ngữ', '主题': 'Chủ đề', '松林': 'Rừng thông', '海蓝': 'Xanh biển', '暖橙': 'Cam ấm', '暗夜': 'Đêm tối', '公开': 'Công khai', '仅好友可见': 'Chỉ bạn bè', '仅自己可见': 'Chỉ mình tôi',
    '名称': 'Tên', '标题': 'Tiêu đề', '类型': 'Loại', '可见性': 'Hiển thị', '正文': 'Nội dung', '简介': 'Tóm tắt', '标签': 'Nhãn', '值': 'Giá trị', '动作': 'Hành động', '替换': 'Thay thế', '模式': 'Chế độ', '每日上限': 'Giới hạn ngày', '分值': 'Điểm', '事件': 'Sự kiện', '原因': 'Lý do', '成员 ID': 'ID thành viên', '变动': 'Thay đổi', '用户名': 'Tên đăng nhập', '显示名': 'Tên hiển thị', '密码': 'Mật khẩu', '邀请码': 'Mã mời', '新密码': 'Mật khẩu mới', '范围': 'Phạm vi', '提示': 'Gợi ý', '小组名称': 'Tên nhóm', '活动标题': 'Tiêu đề hoạt động', '名额': 'Số lượng', '过期时间（毫秒时间戳，可选）': 'Hết hạn (tùy chọn)',
  }

  scope.SW_LOCALES.ja = {
    '我的详情': 'マイプロフィール', '博客': 'ブログ', '相册与直播': 'アルバムとライブ', '文件资产': 'ファイル', '秘境': '秘境', '聊天': 'チャット', '三千世界': '三千世界', '灵晶': 'Lingjing', '资料卡': 'プロフィールカード', '足迹': '足あと', '管理后台': '管理', '数据与责任': 'データと責任', '返回世界': 'ワールドへ戻る', '本机私信': 'ローカルメール',
    '管理总览': '概要', '世界设置': 'ワールド設定', '内容管理': 'コンテンツ', '成员与邀请': 'メンバーと招待', '聊天室': 'チャットルーム', '秘境 / 小组 / 活动': '秘境 / グループ / イベント', '灵晶与支付': 'Lingjingと支払い', 'RSS 发布': 'RSS 配信', '外部订阅': '外部フィード', 'Bot 搜索': 'Bot 検索', '云盘资产': 'ドライブ資産', '敏感词': 'NG ワード', '三千世界 / DHT': 'ワールド / DHT', 'AIworkin 连接': 'AIworkin 接続', '直播网络': 'ライブネットワーク', '操作结果': '結果',
    '登录': 'ログイン', '注册': '登録', '退出登录': 'ログアウト', '保存': '保存', '保存设置': '設定を保存', '删除': '削除', '发布': '公開', '发送': '送信', '搜索': '検索', '取消': 'キャンセル', '查看全部': 'すべて見る', '管理': '管理', '编辑资料': 'プロフィール編集', '账号设置': 'アカウント', '登录 / 注册': 'ログイン / 登録', '开始使用': 'はじめる', '加入秘境': '秘境に参加', '报名': '参加登録', '发帖': '投稿', '兑换': '交換', '购买': '購入', '每日签到': '毎日チェックイン', '支付完成': '支払い完了', '标为已读': '既読にする', '标为未读': '未読にする', '订阅': '購読', '打开': '開く', '新建聊天室': 'ルーム作成', '创建成员': 'メンバー作成', '生成邀请码': '招待コード作成', '设置密码': 'パスワード設定', '关闭密码': 'パスワード解除', '重建索引': '索引再構築', '发布索引': '索引を公開', '刷新 peer': 'ピア更新', '修复副本': 'レプリカ修復', '保存策展': 'キュレーション保存', '添加': '追加', '创建灵晶包': 'ポイントパック作成', '保存规则': 'ルール保存', '调整灵晶': 'ポイント調整', '保存支付配置': '支払い設定を保存', '保存 RSS': 'RSS 保存', '添加订阅': 'フィード追加',
    '内容': 'コンテンツ', '关注': 'フォロー', '好友': '友達', '最近内容': '最近のコンテンツ', '欢迎来到小世界': '小世界へようこそ', '这是你的独立小世界': 'ここはあなたの独立した世界です', '快捷入口': 'ショートカット', '三千世界搜索': 'ワールド検索', '灵晶与签到': 'Lingjingとチェックイン', 'RSS 订阅': 'RSS 購読', '世界 RSS': 'ワールド RSS', '编辑资料卡': 'プロフィールカード編集', '我的灵晶': 'マイLingjing', '聊天与私聊': 'チャットと DM', '本世界': 'この世界',
    '暂无内容': 'コンテンツはまだありません', '暂无相册或视频': 'アルバムや動画はまだありません', '暂无文件': 'ファイルはまだありません', '暂无聊天室': 'チャットルームはまだありません', '暂无消息': 'メッセージはまだありません', '暂无 1v1 会话': 'DM はまだありません', '暂无帖子': '投稿はまだありません', '暂无小组。': 'グループはまだありません。', '暂无足迹': '足あとはまだありません', '暂无会话': 'スレッドはまだありません', '暂无资料卡条目': 'プロフィール項目はまだありません', '还没有内容': 'コンテンツはまだありません', '还没有资料卡条目': 'プロフィール項目はまだありません', '去添加': '追加する', '访客': 'ゲスト', '主人': 'オーナー', '成员': 'メンバー',
    '这是你的独立小世界，账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 成员零关联。': 'ここはあなたの独立した世界です。アカウント、コンテンツ、関係、チャットはすべてオーナーの端末に保存され、AIworkin メンバーとは無関係です。', '登录后可评论、聊天、参加秘境、签到和兑换。': 'ログインするとコメント、チャット、秘境参加、チェックイン、交換ができます。', '登录后可 1v1 私聊。': 'ログインすると DM ができます。', '登录后可评论。': 'ログインするとコメントできます。', '登录后可留下足迹。': 'ログインすると足あとを残せます。', '登录后可管理资料卡。': 'ログインするとプロフィールカードを管理できます。', '登录后可阅读本世界 Feed。': 'ログインするとワールド Feed を読めます。', '请先登录': '先にログインしてください',
    '语言': '言語', '主题': 'テーマ', '松林': 'フォレスト', '海蓝': 'オーシャン', '暖橙': 'サンセット', '暗夜': 'ミッドナイト', '公开': '公開', '仅好友可见': '友達のみ', '仅自己可见': '自分のみ',
    '名称': '名前', '标题': 'タイトル', '类型': '種類', '可见性': '公開範囲', '正文': '本文', '简介': '概要', '标签': 'ラベル', '值': '値', '动作': '動作', '替换': '置換', '模式': 'モード', '每日上限': '1日の上限', '分值': 'ポイント', '事件': 'イベント', '原因': '理由', '成员 ID': 'メンバー ID', '变动': '増減', '用户名': 'ユーザー名', '显示名': '表示名', '密码': 'パスワード', '邀请码': '招待コード', '新密码': '新しいパスワード', '范围': '範囲', '提示': 'ヒント', '小组名称': 'グループ名', '活动标题': 'イベント名', '名额': '定員', '过期时间（毫秒时间戳，可选）': '有効期限（任意）',
  }

  scope.SW_LOCALES.ar = {
    '我的详情': 'ملفي', '博客': 'المدونة', '相册与直播': 'الألبوم والبث', '文件资产': 'الملفات', '秘境': 'العالم السري', '聊天': 'الدردشة', '三千世界': 'ثلاثة آلاف عالم', '灵晶': 'Lingjing', '资料卡': 'بطاقة الملف', '足迹': 'الآثار', '管理后台': 'الإدارة', '数据与责任': 'البيانات والمسؤولية', '返回世界': 'العودة للعالم', '本机私信': 'البريد المحلي',
    '管理总览': 'نظرة عامة', '世界设置': 'إعدادات العالم', '内容管理': 'المحتوى', '成员与邀请': 'الأعضاء والدعوات', '聊天室': 'غرف الدردشة', '秘境 / 小组 / 活动': 'العالم السري / المجموعات / الأنشطة', '灵晶与支付': 'Lingjing والدفع', 'RSS 发布': 'نشر RSS', '外部订阅': 'خلاصات خارجية', 'Bot 搜索': 'بحث البوت', '云盘资产': 'أصول السحابة', '敏感词': 'الكلمات الحساسة', '三千世界 / DHT': 'العوالم / DHT', 'AIworkin 连接': 'اتصال AIworkin', '直播网络': 'شبكة البث', '操作结果': 'النتائج',
    '登录': 'تسجيل الدخول', '注册': 'تسجيل', '退出登录': 'تسجيل الخروج', '保存': 'حفظ', '保存设置': 'حفظ الإعدادات', '删除': 'حذف', '发布': 'نشر', '发送': 'إرسال', '搜索': 'بحث', '取消': 'إلغاء', '查看全部': 'عرض الكل', '管理': 'إدارة', '编辑资料': 'تعديل الملف', '账号设置': 'الحساب', '登录 / 注册': 'دخول / تسجيل', '开始使用': 'ابدأ', '加入秘境': 'انضم للعالم السري', '报名': 'تسجيل', '发帖': 'نشر', '兑换': 'استبدال', '购买': 'شراء', '每日签到': 'تسجيل يومي', '支付完成': 'تم الدفع', '标为已读': 'تحديد كمقروء', '标为未读': 'تحديد كغير مقروء', '订阅': 'اشتراك', '打开': 'فتح', '新建聊天室': 'غرفة جديدة', '创建成员': 'إنشاء عضو', '生成邀请码': 'إنشاء دعوة', '设置密码': 'تعيين كلمة المرور', '关闭密码': 'إيقاف كلمة المرور', '重建索引': 'إعادة بناء الفهرس', '发布索引': 'نشر الفهرس', '刷新 peer': 'تحديث الأقران', '修复副本': 'إصلاح النسخ', '保存策展': 'حفظ التنسيق', '添加': 'إضافة', '创建灵晶包': 'إنشاء حزمة نقاط', '保存规则': 'حفظ القاعدة', '调整灵晶': 'تعديل النقاط', '保存支付配置': 'حفظ إعداد الدفع', '保存 RSS': 'حفظ RSS', '添加订阅': 'إضافة خلاصة',
    '内容': 'المحتوى', '关注': 'المتابعة', '好友': 'الأصدقاء', '最近内容': 'أحدث المحتوى', '欢迎来到小世界': 'مرحبًا في العالم الصغير', '这是你的独立小世界': 'هذا عالمك المستقل', '快捷入口': 'اختصارات', '三千世界搜索': 'بحث العوالم', '灵晶与签到': 'Lingjing والتسجيل', 'RSS 订阅': 'اشتراكات RSS', '世界 RSS': 'RSS العالم', '编辑资料卡': 'تعديل بطاقة الملف', '我的灵晶': 'Lingjing الخاص بي', '聊天与私聊': 'الدردشة والرسائل', '本世界': 'هذا العالم',
    '暂无内容': 'لا يوجد محتوى بعد', '暂无相册或视频': 'لا توجد ألبومات أو فيديوهات', '暂无文件': 'لا توجد ملفات', '暂无聊天室': 'لا توجد غرف دردشة', '暂无消息': 'لا توجد رسائل', '暂无 1v1 会话': 'لا توجد محادثات فردية', '暂无帖子': 'لا توجد منشورات', '暂无小组。': 'لا توجد مجموعات.', '暂无足迹': 'لا توجد آثار', '暂无会话': 'لا توجد محادثات', '暂无资料卡条目': 'لا توجد عناصر ملف', '还没有内容': 'لا يوجد محتوى بعد', '还没有资料卡条目': 'لا توجد عناصر ملف', '去添加': 'أضف واحدًا', '访客': 'زائر', '主人': 'المالك', '成员': 'عضو',
    '这是你的独立小世界，账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 成员零关联。': 'هذا عالمك المستقل. الحسابات والمحتوى والعلاقات والدردشة تبقى على جهاز المالك ولا ترتبط بأعضاء AIworkin.', '登录后可评论、聊天、参加秘境、签到和兑换。': 'سجّل الدخول للتعليق والدردشة والانضمام للعالم السري والتسجيل والاستبدال.', '登录后可 1v1 私聊。': 'سجّل الدخول لبدء محادثة فردية.', '登录后可评论。': 'سجّل الدخول للتعليق.', '登录后可留下足迹。': 'سجّل الدخول لترك أثر.', '登录后可管理资料卡。': 'سجّل الدخول لإدارة بطاقة ملفك.', '登录后可阅读本世界 Feed。': 'سجّل الدخول لقراءة خلاصة العالم.', '请先登录': 'يرجى تسجيل الدخول',
    '语言': 'اللغة', '主题': 'المظهر', '松林': 'الغابة', '海蓝': 'المحيط', '暖橙': 'الغروب', '暗夜': 'الليل', '公开': 'عام', '仅好友可见': 'الأصدقاء فقط', '仅自己可见': 'أنا فقط',
    '名称': 'الاسم', '标题': 'العنوان', '类型': 'النوع', '可见性': 'الظهور', '正文': 'المحتوى', '简介': 'الملخص', '标签': 'التسمية', '值': 'القيمة', '动作': 'الإجراء', '替换': 'الاستبدال', '模式': 'الوضع', '每日上限': 'الحد اليومي', '分值': 'النقاط', '事件': 'الحدث', '原因': 'السبب', '成员 ID': 'معرف العضو', '变动': 'التغيير', '用户名': 'اسم المستخدم', '显示名': 'الاسم المعروض', '密码': 'كلمة المرور', '邀请码': 'رمز الدعوة', '新密码': 'كلمة مرور جديدة', '范围': 'النطاق', '提示': 'تلميح', '小组名称': 'اسم المجموعة', '活动标题': 'عنوان النشاط', '名额': 'السعة', '过期时间（毫秒时间戳，可选）': 'الانتهاء (اختياري)',
  }

  scope.SW_LOCALES.fr = {
    '我的详情': 'Mon profil', '博客': 'Blog', '相册与直播': 'Albums & direct', '文件资产': 'Fichiers', '秘境': 'Mystère', '聊天': 'Chat', '三千世界': 'Trois mille mondes', '灵晶': 'Lingjing', '资料卡': 'Carte profil', '足迹': 'Traces', '管理后台': 'Admin', '数据与责任': 'Données & responsabilité', '返回世界': 'Retour au monde', '本机私信': 'Messages locaux',
    '管理总览': 'Vue d’ensemble', '世界设置': 'Réglages du monde', '内容管理': 'Contenu', '成员与邀请': 'Membres & invitations', '聊天室': 'Salons', '秘境 / 小组 / 活动': 'Mystère / groupes / activités', '灵晶与支付': 'Lingjing & paiements', 'RSS 发布': 'Publication RSS', '外部订阅': 'Flux externes', 'Bot 搜索': 'Recherche Bot', '云盘资产': 'Fichiers du drive', '敏感词': 'Mots sensibles', '三千世界 / DHT': 'Mondes / DHT', 'AIworkin 连接': 'Connexion AIworkin', '直播网络': 'Réseau live', '操作结果': 'Résultats',
    '登录': 'Se connecter', '注册': 'S’inscrire', '退出登录': 'Se déconnecter', '保存': 'Enregistrer', '保存设置': 'Enregistrer', '删除': 'Supprimer', '发布': 'Publier', '发送': 'Envoyer', '搜索': 'Rechercher', '取消': 'Annuler', '查看全部': 'Tout voir', '管理': 'Gérer', '编辑资料': 'Modifier le profil', '账号设置': 'Compte', '登录 / 注册': 'Connexion / Inscription', '开始使用': 'Commencer', '加入秘境': 'Rejoindre le mystère', '报名': 'S’inscrire', '发帖': 'Publier', '兑换': 'Échanger', '购买': 'Acheter', '每日签到': 'Check-in quotidien', '支付完成': 'Payé', '标为已读': 'Marquer lu', '标为未读': 'Marquer non lu', '订阅': 'S’abonner', '打开': 'Ouvrir', '新建聊天室': 'Nouveau salon', '创建成员': 'Créer un membre', '生成邀请码': 'Créer une invitation', '设置密码': 'Définir le mot de passe', '关闭密码': 'Désactiver le mot de passe', '重建索引': 'Reconstruire l’index', '发布索引': 'Publier l’index', '刷新 peer': 'Actualiser les pairs', '修复副本': 'Réparer les répliques', '保存策展': 'Enregistrer la sélection', '添加': 'Ajouter', '创建灵晶包': 'Créer un pack', '保存规则': 'Enregistrer la règle', '调整灵晶': 'Ajuster les points', '保存支付配置': 'Enregistrer le paiement', '保存 RSS': 'Enregistrer RSS', '添加订阅': 'Ajouter un flux',
    '内容': 'Contenu', '关注': 'Abonnements', '好友': 'Amis', '最近内容': 'Contenu récent', '欢迎来到小世界': 'Bienvenue dans le Petit Monde', '这是你的独立小世界': 'Voici votre monde indépendant', '快捷入口': 'Raccourcis', '三千世界搜索': 'Rechercher des mondes', '灵晶与签到': 'Lingjing & check-in', 'RSS 订阅': 'Abonnements RSS', '世界 RSS': 'RSS du monde', '编辑资料卡': 'Modifier la carte profil', '我的灵晶': 'Mon Lingjing', '聊天与私聊': 'Chat & messages privés', '本世界': 'Ce monde',
    '暂无内容': 'Aucun contenu', '暂无相册或视频': 'Aucun album ou vidéo', '暂无文件': 'Aucun fichier', '暂无聊天室': 'Aucun salon', '暂无消息': 'Aucun message', '暂无 1v1 会话': 'Aucun message privé', '暂无帖子': 'Aucune publication', '暂无小组。': 'Aucun groupe.', '暂无足迹': 'Aucune trace', '暂无会话': 'Aucune conversation', '暂无资料卡条目': 'Aucune entrée de profil', '还没有内容': 'Aucun contenu', '还没有资料卡条目': 'Aucune entrée de profil', '去添加': 'Ajouter', '访客': 'Invité', '主人': 'Propriétaire', '成员': 'Membre',
    '这是你的独立小世界，账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 成员零关联。': 'Ceci est votre monde indépendant. Comptes, contenus, relations et chats restent sur l’appareil du propriétaire, sans lien avec les membres AIworkin.', '登录后可评论、聊天、参加秘境、签到和兑换。': 'Connectez-vous pour commenter, discuter, rejoindre le mystère, faire un check-in et échanger.', '登录后可 1v1 私聊。': 'Connectez-vous pour discuter en privé.', '登录后可评论。': 'Connectez-vous pour commenter.', '登录后可留下足迹。': 'Connectez-vous pour laisser une trace.', '登录后可管理资料卡。': 'Connectez-vous pour gérer votre carte profil.', '登录后可阅读本世界 Feed。': 'Connectez-vous pour lire le flux du monde.', '请先登录': 'Veuillez vous connecter',
    '语言': 'Langue', '主题': 'Thème', '松林': 'Forêt', '海蓝': 'Océan', '暖橙': 'Coucher de soleil', '暗夜': 'Nuit', '公开': 'Public', '仅好友可见': 'Amis seulement', '仅自己可见': 'Moi seulement',
    '名称': 'Nom', '标题': 'Titre', '类型': 'Type', '可见性': 'Visibilité', '正文': 'Contenu', '简介': 'Résumé', '标签': 'Libellé', '值': 'Valeur', '动作': 'Action', '替换': 'Remplacement', '模式': 'Mode', '每日上限': 'Limite quotidienne', '分值': 'Points', '事件': 'Événement', '原因': 'Raison', '成员 ID': 'ID membre', '变动': 'Variation', '用户名': 'Identifiant', '显示名': 'Nom affiché', '密码': 'Mot de passe', '邀请码': 'Code d’invitation', '新密码': 'Nouveau mot de passe', '范围': 'Portée', '提示': 'Indice', '小组名称': 'Nom du groupe', '活动标题': 'Titre de l’activité', '名额': 'Capacité', '过期时间（毫秒时间戳，可选）': 'Expiration (optionnel)',
  }

  scope.SW_LOCALES.es = {
    '我的详情': 'Mi perfil', '博客': 'Blog', '相册与直播': 'Álbumes y directo', '文件资产': 'Archivos', '秘境': 'Misterio', '聊天': 'Chat', '三千世界': 'Tres mil mundos', '灵晶': 'Lingjing', '资料卡': 'Tarjeta de perfil', '足迹': 'Huellas', '管理后台': 'Admin', '数据与责任': 'Datos y responsabilidad', '返回世界': 'Volver al mundo', '本机私信': 'Correo local',
    '管理总览': 'Resumen', '世界设置': 'Ajustes del mundo', '内容管理': 'Contenido', '成员与邀请': 'Miembros e invitaciones', '聊天室': 'Salas de chat', '秘境 / 小组 / 活动': 'Misterio / grupos / actividades', '灵晶与支付': 'Lingjing y pagos', 'RSS 发布': 'Publicación RSS', '外部订阅': 'Feeds externos', 'Bot 搜索': 'Búsqueda Bot', '云盘资产': 'Archivos de la unidad', '敏感词': 'Palabras sensibles', '三千世界 / DHT': 'Mundos / DHT', 'AIworkin 连接': 'Conexión AIworkin', '直播网络': 'Red en directo', '操作结果': 'Resultados',
    '登录': 'Iniciar sesión', '注册': 'Registrarse', '退出登录': 'Salir', '保存': 'Guardar', '保存设置': 'Guardar ajustes', '删除': 'Eliminar', '发布': 'Publicar', '发送': 'Enviar', '搜索': 'Buscar', '取消': 'Cancelar', '查看全部': 'Ver todo', '管理': 'Gestionar', '编辑资料': 'Editar perfil', '账号设置': 'Cuenta', '登录 / 注册': 'Entrar / Registrarse', '开始使用': 'Empezar', '加入秘境': 'Unirse al misterio', '报名': 'Inscribirse', '发帖': 'Publicar', '兑换': 'Canjear', '购买': 'Comprar', '每日签到': 'Registro diario', '支付完成': 'Pagado', '标为已读': 'Marcar leído', '标为未读': 'Marcar no leído', '订阅': 'Suscribirse', '打开': 'Abrir', '新建聊天室': 'Nueva sala', '创建成员': 'Crear miembro', '生成邀请码': 'Crear invitación', '设置密码': 'Establecer contraseña', '关闭密码': 'Desactivar contraseña', '重建索引': 'Reconstruir índice', '发布索引': 'Publicar índice', '刷新 peer': 'Actualizar pares', '修复副本': 'Reparar réplicas', '保存策展': 'Guardar selección', '添加': 'Añadir', '创建灵晶包': 'Crear paquete', '保存规则': 'Guardar regla', '调整灵晶': 'Ajustar puntos', '保存支付配置': 'Guardar pago', '保存 RSS': 'Guardar RSS', '添加订阅': 'Añadir feed',
    '内容': 'Contenido', '关注': 'Siguiendo', '好友': 'Amigos', '最近内容': 'Contenido reciente', '欢迎来到小世界': 'Bienvenido al Pequeño Mundo', '这是你的独立小世界': 'Este es tu mundo independiente', '快捷入口': 'Accesos', '三千世界搜索': 'Buscar mundos', '灵晶与签到': 'Lingjing y registro', 'RSS 订阅': 'Suscripciones RSS', '世界 RSS': 'RSS del mundo', '编辑资料卡': 'Editar tarjeta', '我的灵晶': 'Mi Lingjing', '聊天与私聊': 'Chat y mensajes', '本世界': 'Este mundo',
    '暂无内容': 'Sin contenido', '暂无相册或视频': 'Sin álbumes ni vídeos', '暂无文件': 'Sin archivos', '暂无聊天室': 'Sin salas', '暂无消息': 'Sin mensajes', '暂无 1v1 会话': 'Sin chats privados', '暂无帖子': 'Sin publicaciones', '暂无小组。': 'Sin grupos.', '暂无足迹': 'Sin huellas', '暂无会话': 'Sin conversaciones', '暂无资料卡条目': 'Sin entradas de perfil', '还没有内容': 'Sin contenido', '还没有资料卡条目': 'Sin entradas de perfil', '去添加': 'Añadir', '访客': 'Invitado', '主人': 'Propietario', '成员': 'Miembro',
    '这是你的独立小世界，账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 成员零关联。': 'Este es tu mundo independiente. Cuentas, contenido, relaciones y chats se guardan en el dispositivo del propietario, sin relación con miembros de AIworkin.', '登录后可评论、聊天、参加秘境、签到和兑换。': 'Inicia sesión para comentar, chatear, unirte al misterio, registrarte y canjear.', '登录后可 1v1 私聊。': 'Inicia sesión para chatear en privado.', '登录后可评论。': 'Inicia sesión para comentar.', '登录后可留下足迹。': 'Inicia sesión para dejar una huella.', '登录后可管理资料卡。': 'Inicia sesión para gestionar tu tarjeta.', '登录后可阅读本世界 Feed。': 'Inicia sesión para leer el feed del mundo.', '请先登录': 'Inicia sesión primero',
    '语言': 'Idioma', '主题': 'Tema', '松林': 'Bosque', '海蓝': 'Océano', '暖橙': 'Atardecer', '暗夜': 'Noche', '公开': 'Público', '仅好友可见': 'Solo amigos', '仅自己可见': 'Solo yo',
    '名称': 'Nombre', '标题': 'Título', '类型': 'Tipo', '可见性': 'Visibilidad', '正文': 'Contenido', '简介': 'Resumen', '标签': 'Etiqueta', '值': 'Valor', '动作': 'Acción', '替换': 'Reemplazo', '模式': 'Modo', '每日上限': 'Límite diario', '分值': 'Puntos', '事件': 'Evento', '原因': 'Motivo', '成员 ID': 'ID de miembro', '变动': 'Cambio', '用户名': 'Usuario', '显示名': 'Nombre visible', '密码': 'Contraseña', '邀请码': 'Código de invitación', '新密码': 'Nueva contraseña', '范围': 'Alcance', '提示': 'Pista', '小组名称': 'Nombre del grupo', '活动标题': 'Título de actividad', '名额': 'Aforo', '过期时间（毫秒时间戳，可选）': 'Caducidad (opcional)',
  }

  scope.SW_LOCALES.ru = {
    '我的详情': 'Мой профиль', '博客': 'Блог', '相册与直播': 'Альбомы и эфир', '文件资产': 'Файлы', '秘境': 'Тайный мир', '聊天': 'Чат', '三千世界': 'Три тысячи миров', '灵晶': 'Lingjing', '资料卡': 'Карточка профиля', '足迹': 'Следы', '管理后台': 'Админка', '数据与责任': 'Данные и ответственность', '返回世界': 'Вернуться в мир', '本机私信': 'Локальная почта',
    '管理总览': 'Обзор', '世界设置': 'Настройки мира', '内容管理': 'Контент', '成员与邀请': 'Участники и приглашения', '聊天室': 'Комнаты', '秘境 / 小组 / 活动': 'Тайный мир / группы / события', '灵晶与支付': 'Lingjing и платежи', 'RSS 发布': 'Публикация RSS', '外部订阅': 'Внешние ленты', 'Bot 搜索': 'Поиск Bot', '云盘资产': 'Файлы диска', '敏感词': 'Стоп-слова', '三千世界 / DHT': 'Миры / DHT', 'AIworkin 连接': 'Подключение AIworkin', '直播网络': 'Сеть эфира', '操作结果': 'Результаты',
    '登录': 'Войти', '注册': 'Регистрация', '退出登录': 'Выйти', '保存': 'Сохранить', '保存设置': 'Сохранить настройки', '删除': 'Удалить', '发布': 'Опубликовать', '发送': 'Отправить', '搜索': 'Поиск', '取消': 'Отмена', '查看全部': 'Все', '管理': 'Управление', '编辑资料': 'Изменить профиль', '账号设置': 'Аккаунт', '登录 / 注册': 'Вход / Регистрация', '开始使用': 'Начать', '加入秘境': 'Вступить в тайный мир', '报名': 'Записаться', '发帖': 'Опубликовать', '兑换': 'Обменять', '购买': 'Купить', '每日签到': 'Ежедневный вход', '支付完成': 'Оплачено', '标为已读': 'Прочитано', '标为未读': 'Непрочитано', '订阅': 'Подписаться', '打开': 'Открыть', '新建聊天室': 'Новая комната', '创建成员': 'Создать участника', '生成邀请码': 'Создать приглашение', '设置密码': 'Задать пароль', '关闭密码': 'Отключить пароль', '重建索引': 'Перестроить индекс', '发布索引': 'Опубликовать индекс', '刷新 peer': 'Обновить пиров', '修复副本': 'Восстановить реплики', '保存策展': 'Сохранить отбор', '添加': 'Добавить', '创建灵晶包': 'Создать пакет', '保存规则': 'Сохранить правило', '调整灵晶': 'Изменить баллы', '保存支付配置': 'Сохранить оплату', '保存 RSS': 'Сохранить RSS', '添加订阅': 'Добавить ленту',
    '内容': 'Контент', '关注': 'Подписки', '好友': 'Друзья', '最近内容': 'Недавний контент', '欢迎来到小世界': 'Добро пожаловать в Малый мир', '这是你的独立小世界': 'Это ваш независимый мир', '快捷入口': 'Быстрый доступ', '三千世界搜索': 'Поиск миров', '灵晶与签到': 'Lingjing и вход', 'RSS 订阅': 'Подписки RSS', '世界 RSS': 'RSS мира', '编辑资料卡': 'Изменить карточку', '我的灵晶': 'Мой Lingjing', '聊天与私聊': 'Чат и личные сообщения', '本世界': 'Этот мир',
    '暂无内容': 'Контента пока нет', '暂无相册或视频': 'Нет альбомов или видео', '暂无文件': 'Нет файлов', '暂无聊天室': 'Нет комнат', '暂无消息': 'Нет сообщений', '暂无 1v1 会话': 'Нет личных чатов', '暂无帖子': 'Нет публикаций', '暂无小组。': 'Нет групп.', '暂无足迹': 'Нет следов', '暂无会话': 'Нет диалогов', '暂无资料卡条目': 'Нет записей профиля', '还没有内容': 'Контента пока нет', '还没有资料卡条目': 'Нет записей профиля', '去添加': 'Добавить', '访客': 'Гость', '主人': 'Владелец', '成员': 'Участник',
    '这是你的独立小世界，账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 成员零关联。': 'Это ваш независимый мир. Аккаунты, контент, связи и чаты хранятся на устройстве владельца и не связаны с участниками AIworkin.', '登录后可评论、聊天、参加秘境、签到和兑换。': 'Войдите, чтобы комментировать, общаться, вступать в тайный мир, отмечаться и обменивать.', '登录后可 1v1 私聊。': 'Войдите, чтобы начать личный чат.', '登录后可评论。': 'Войдите, чтобы комментировать.', '登录后可留下足迹。': 'Войдите, чтобы оставить след.', '登录后可管理资料卡。': 'Войдите, чтобы управлять карточкой.', '登录后可阅读本世界 Feed。': 'Войдите, чтобы читать ленту мира.', '请先登录': 'Сначала войдите',
    '语言': 'Язык', '主题': 'Тема', '松林': 'Лес', '海蓝': 'Океан', '暖橙': 'Закат', '暗夜': 'Ночь', '公开': 'Публично', '仅好友可见': 'Только друзья', '仅自己可见': 'Только я',
    '名称': 'Название', '标题': 'Заголовок', '类型': 'Тип', '可见性': 'Видимость', '正文': 'Текст', '简介': 'Кратко', '标签': 'Метка', '值': 'Значение', '动作': 'Действие', '替换': 'Замена', '模式': 'Режим', '每日上限': 'Дневной лимит', '分值': 'Баллы', '事件': 'Событие', '原因': 'Причина', '成员 ID': 'ID участника', '变动': 'Изменение', '用户名': 'Логин', '显示名': 'Отображаемое имя', '密码': 'Пароль', '邀请码': 'Код приглашения', '新密码': 'Новый пароль', '范围': 'Область', '提示': 'Подсказка', '小组名称': 'Название группы', '活动标题': 'Название события', '名额': 'Мест', '过期时间（毫秒时间戳，可选）': 'Срок действия (необязательно)',
  }

  Object.assign(scope.SW_LOCALES.en, {
    '本地优先的独立世界': 'A local-first independent world', '主人发布的公开内容': 'Public content from the owner', '相册、视频与只读直播': 'Albums, videos and read-only live', '当前可见内容下的文件': 'Files under currently visible content', '小组、活动与本地成员': 'Groups, activities and local members', '聊天室与 1v1 私聊': 'Chat rooms and direct messages', '只读分布式索引': 'Read-only distributed index', '本世界灵晶': 'This world’s Lingjing', '本世界 Feed': 'This world feed', '按本地关系展示': 'Shown by local relationships', '本地成员足迹': 'Local member footprints', '登录、注册与退出': 'Sign in, register and sign out',
    '成员、内容、社区与分布式索引': 'Members, content, community and distributed index', '可见性、注册模式、默认语言和功能开关': 'Visibility, registration, default language and features', '发布、删除博客/页面/相册/视频': 'Publish and delete blogs, pages, albums and videos', '成员、注册模式和一次性邀请码': 'Members, registration mode and one-time invites', '创建、归档、关闭、移出成员和绑定直播': 'Create, archive, close, remove members and bind live', '每个主人最多一个秘境': 'One mystery per owner', '规则、兑换、订单与支付宝当面付': 'Rules, redemptions, orders and Alipay F2F', '世界/博客/相册/秘境 Feed 与 Token': 'World/blog/album/mystery feeds and tokens', '客户端阅读器的外部 Feed，加密存储': 'External client-reader feeds, encrypted at rest', '公开、未启用密码且主人开启的内容才进入索引': 'Only public, password-free, opted-in content is indexed', '秘境全量过滤；评论/聊天按开关': 'Mystery is fully filtered; comments/chat follow switches', '签名索引、bootstrap、五类列表策展与副本修复': 'Signed indexes, bootstrap, five-list curation and repairs', '仅 loopback 控制接口；公网后台只显示连接状态': 'Loopback-only control; public admin shows status only', 'STUN/TURN 配置写入 keys 目录 0600 文件': 'STUN/TURN config is stored in keys with mode 0600', '导出和删除只在本机 loopback 控制接口执行': 'Export and delete run only on the local loopback control API', '所有写操作的最新返回': 'Latest result of write operations',
  })
  Object.assign(scope.SW_LOCALES.vi, {
    '本地优先的独立世界': 'Thế giới độc lập ưu tiên cục bộ', '主人发布的公开内容': 'Nội dung công khai của chủ', '相册、视频与只读直播': 'Album, video và live chỉ xem', '当前可见内容下的文件': 'Tệp thuộc nội dung hiện hiển thị', '小组、活动与本地成员': 'Nhóm, hoạt động và thành viên cục bộ', '聊天室与 1v1 私聊': 'Phòng chat và tin nhắn riêng', '只读分布式索引': 'Chỉ mục phân tán chỉ đọc', '本世界灵晶': 'Lingjing của thế giới này', '本世界 Feed': 'Feed của thế giới này', '按本地关系展示': 'Hiển thị theo quan hệ cục bộ', '本地成员足迹': 'Dấu chân thành viên cục bộ', '登录、注册与退出': 'Đăng nhập, đăng ký và đăng xuất',
    '成员、内容、社区与分布式索引': 'Thành viên, nội dung, cộng đồng và chỉ mục phân tán', '可见性、注册模式、默认语言和功能开关': 'Hiển thị, đăng ký, ngôn ngữ mặc định và tính năng', '发布、删除博客/页面/相册/视频': 'Đăng và xóa blog, trang, album, video', '成员、注册模式和一次性邀请码': 'Thành viên, chế độ đăng ký và mã mời một lần', '创建、归档、关闭、移出成员和绑定直播': 'Tạo, lưu trữ, đóng, xóa thành viên và gắn live', '每个主人最多一个秘境': 'Mỗi chủ có tối đa một bí cảnh', '规则、兑换、订单与支付宝当面付': 'Quy tắc, đổi thưởng, đơn hàng và Alipay F2F', '世界/博客/相册/秘境 Feed 与 Token': 'Feed và token thế giới/blog/album/bí cảnh', '客户端阅读器的外部 Feed，加密存储': 'Feed ngoài cho trình đọc, lưu mã hóa', '公开、未启用密码且主人开启的内容才进入索引': 'Chỉ nội dung công khai, không mật khẩu và được chủ bật mới vào chỉ mục', '秘境全量过滤；评论/聊天按开关': 'Bí cảnh lọc toàn bộ; bình luận/chat theo công tắc', '签名索引、bootstrap、五类列表策展与副本修复': 'Chỉ mục ký, bootstrap, tuyển chọn năm danh sách và sửa bản sao', '仅 loopback 控制接口；公网后台只显示连接状态': 'Chỉ điều khiển loopback; admin công khai chỉ hiện trạng thái', 'STUN/TURN 配置写入 keys 目录 0600 文件': 'Cấu hình STUN/TURN lưu trong keys với quyền 0600', '导出和删除只在本机 loopback 控制接口执行': 'Xuất và xóa chỉ chạy qua điều khiển loopback cục bộ', '所有写操作的最新返回': 'Kết quả mới nhất của thao tác ghi',
  })
  Object.assign(scope.SW_LOCALES.ja, {
    '本地优先的独立世界': 'ローカル優先の独立した世界', '主人发布的公开内容': 'オーナーの公開コンテンツ', '相册、视频与只读直播': 'アルバム、動画、視聴のみのライブ', '当前可见内容下的文件': '現在表示中のコンテンツのファイル', '小组、活动与本地成员': 'グループ、イベント、ローカルメンバー', '聊天室与 1v1 私聊': 'チャットルームと DM', '只读分布式索引': '読み取り専用の分散インデックス', '本世界灵晶': 'このワールドのLingjing', '本世界 Feed': 'このワールドの Feed', '按本地关系展示': 'ローカル関係に応じて表示', '本地成员足迹': 'ローカルメンバーの足あと', '登录、注册与退出': 'ログイン、登録、ログアウト',
    '成员、内容、社区与分布式索引': 'メンバー、コンテンツ、コミュニティ、分散インデックス', '可见性、注册模式、默认语言和功能开关': '公開範囲、登録方式、既定言語、機能スイッチ', '发布、删除博客/页面/相册/视频': 'ブログ/ページ/アルバム/動画の公開と削除', '成员、注册模式和一次性邀请码': 'メンバー、登録方式、一回限りの招待コード', '创建、归档、关闭、移出成员和绑定直播': '作成、アーカイブ、閉鎖、メンバー除去、ライブ紐付け', '每个主人最多一个秘境': 'オーナーごとに秘境は 1 つまで', '规则、兑换、订单与支付宝当面付': 'ルール、交換、注文、Alipay face-to-face', '世界/博客/相册/秘境 Feed 与 Token': 'ワールド/ブログ/アルバム/秘境 Feed と Token', '客户端阅读器的外部 Feed，加密存储': 'クライアントリーダー用外部 Feed、暗号化保存', '公开、未启用密码且主人开启的内容才进入索引': '公開・パスワードなし・オーナー許可のコンテンツのみ索引', '秘境全量过滤；评论/聊天按开关': '秘境は全量フィルタ、コメント/チャットはスイッチ制', '签名索引、bootstrap、五类列表策展与副本修复': '署名索引、bootstrap、5 リスト選定、レプリカ修復', '仅 loopback 控制接口；公网后台只显示连接状态': 'loopback 制御のみ。公開管理画面は状態のみ表示', 'STUN/TURN 配置写入 keys 目录 0600 文件': 'STUN/TURN 設定は keys に 0600 で保存', '导出和删除只在本机 loopback 控制接口执行': 'エクスポートと削除はローカル loopback 制御のみ', '所有写操作的最新返回': '書き込み操作の最新結果',
  })
  Object.assign(scope.SW_LOCALES.ar, {
    '本地优先的独立世界': 'عالم مستقل محلي أولاً', '主人发布的公开内容': 'محتوى عام من المالك', '相册、视频与只读直播': 'ألبومات وفيديو وبث للقراءة فقط', '当前可见内容下的文件': 'ملفات المحتوى المرئي حالياً', '小组、活动与本地成员': 'مجموعات وأنشطة وأعضاء محليون', '聊天室与 1v1 私聊': 'غرف دردشة ورسائل فردية', '只读分布式索引': 'فهرس موزع للقراءة فقط', '本世界灵晶': 'Lingjing هذا العالم', '本世界 Feed': 'خلاصة هذا العالم', '按本地关系展示': 'يُعرض حسب العلاقات المحلية', '本地成员足迹': 'آثار الأعضاء المحليين', '登录、注册与退出': 'الدخول والتسجيل والخروج',
    '成员、内容、社区与分布式索引': 'الأعضاء والمحتوى والمجتمع والفهرس الموزع', '可见性、注册模式、默认语言和功能开关': 'الظهور والتسجيل واللغة الافتراضية والميزات', '发布、删除博客/页面/相册/视频': 'نشر وحذف المدونات والصفحات والألبومات والفيديو', '成员、注册模式和一次性邀请码': 'الأعضاء ووضع التسجيل والدعوات لمرة واحدة', '创建、归档、关闭、移出成员和绑定直播': 'إنشاء وأرشفة وإغلاق وإزالة أعضاء وربط البث', '每个主人最多一个秘境': 'عالم سري واحد لكل مالك', '规则、兑换、订单与支付宝当面付': 'القواعد والاستبدال والطلبات وAlipay', '世界/博客/相册/秘境 Feed 与 Token': 'خلاصات ورموز العالم/المدونة/الألبوم/العالم السري', '客户端阅读器的外部 Feed，加密存储': 'خلاصات خارجية للقارئ، مخزنة مشفرة', '公开、未启用密码且主人开启的内容才进入索引': 'فقط المحتوى العام بلا كلمة مرور والمفعّل من المالك يُفهرس', '秘境全量过滤；评论/聊天按开关': 'العالم السري يُفلتر بالكامل؛ التعليقات والدردشة حسب المفتاح', '签名索引、bootstrap、五类列表策展与副本修复': 'فهارس موقعة وbootstrap وتنسيق القوائم وإصلاح النسخ', '仅 loopback 控制接口；公网后台只显示连接状态': 'تحكم loopback فقط؛ صفحة الإدارة العامة تعرض الحالة فقط', 'STUN/TURN 配置写入 keys 目录 0600 文件': 'إعداد STUN/TURN يُحفظ في keys بصلاحية 0600', '导出和删除只在本机 loopback 控制接口执行': 'التصدير والحذف عبر تحكم loopback المحلي فقط', '所有写操作的最新返回': 'أحدث نتيجة لعمليات الكتابة',
  })
  Object.assign(scope.SW_LOCALES.fr, {
    '本地优先的独立世界': 'Un monde indépendant local-first', '主人发布的公开内容': 'Contenu public du propriétaire', '相册、视频与只读直播': 'Albums, vidéos et direct en lecture seule', '当前可见内容下的文件': 'Fichiers du contenu visible', '小组、活动与本地成员': 'Groupes, activités et membres locaux', '聊天室与 1v1 私聊': 'Salons et messages privés', '只读分布式索引': 'Index distribué en lecture seule', '本世界灵晶': 'Lingjing de ce monde', '本世界 Feed': 'Flux de ce monde', '按本地关系展示': 'Affiché selon les relations locales', '本地成员足迹': 'Traces des membres locaux', '登录、注册与退出': 'Connexion, inscription et déconnexion',
    '成员、内容、社区与分布式索引': 'Membres, contenu, communauté et index distribué', '可见性、注册模式、默认语言和功能开关': 'Visibilité, inscription, langue par défaut et options', '发布、删除博客/页面/相册/视频': 'Publier et supprimer blogs, pages, albums et vidéos', '成员、注册模式和一次性邀请码': 'Membres, mode d’inscription et invitations uniques', '创建、归档、关闭、移出成员和绑定直播': 'Créer, archiver, fermer, retirer des membres et lier le direct', '每个主人最多一个秘境': 'Un seul mystère par propriétaire', '规则、兑换、订单与支付宝当面付': 'Règles, échanges, commandes et Alipay F2F', '世界/博客/相册/秘境 Feed 与 Token': 'Flux et tokens monde/blog/album/mystère', '客户端阅读器的外部 Feed，加密存储': 'Flux externes du lecteur, stockés chiffrés', '公开、未启用密码且主人开启的内容才进入索引': 'Seul le contenu public, sans mot de passe et activé est indexé', '秘境全量过滤；评论/聊天按开关': 'Mystère filtré intégralement ; commentaires/chat selon option', '签名索引、bootstrap、五类列表策展与副本修复': 'Index signés, bootstrap, curation des cinq listes et réparation', '仅 loopback 控制接口；公网后台只显示连接状态': 'Contrôle loopback uniquement ; l’admin public affiche l’état', 'STUN/TURN 配置写入 keys 目录 0600 文件': 'Config STUN/TURN stockée dans keys en 0600', '导出和删除只在本机 loopback 控制接口执行': 'Export et suppression uniquement via le contrôle loopback', '所有写操作的最新返回': 'Dernier résultat des écritures',
  })
  Object.assign(scope.SW_LOCALES.es, {
    '本地优先的独立世界': 'Un mundo independiente local-first', '主人发布的公开内容': 'Contenido público del propietario', '相册、视频与只读直播': 'Álbumes, vídeos y directo de solo lectura', '当前可见内容下的文件': 'Archivos del contenido visible', '小组、活动与本地成员': 'Grupos, actividades y miembros locales', '聊天室与 1v1 私聊': 'Salas y mensajes privados', '只读分布式索引': 'Índice distribuido de solo lectura', '本世界灵晶': 'Lingjing de este mundo', '本世界 Feed': 'Feed de este mundo', '按本地关系展示': 'Se muestra según relaciones locales', '本地成员足迹': 'Huellas de miembros locales', '登录、注册与退出': 'Entrar, registrarse y salir',
    '成员、内容、社区与分布式索引': 'Miembros, contenido, comunidad e índice distribuido', '可见性、注册模式、默认语言和功能开关': 'Visibilidad, registro, idioma por defecto y funciones', '发布、删除博客/页面/相册/视频': 'Publicar y eliminar blogs, páginas, álbumes y vídeos', '成员、注册模式和一次性邀请码': 'Miembros, modo de registro e invitaciones únicas', '创建、归档、关闭、移出成员和绑定直播': 'Crear, archivar, cerrar, quitar miembros y vincular directo', '每个主人最多一个秘境': 'Un misterio por propietario', '规则、兑换、订单与支付宝当面付': 'Reglas, canjes, pedidos y Alipay F2F', '世界/博客/相册/秘境 Feed 与 Token': 'Feeds y tokens mundo/blog/álbum/misterio', '客户端阅读器的外部 Feed，加密存储': 'Feeds externos del lector, cifrados', '公开、未启用密码且主人开启的内容才进入索引': 'Solo contenido público, sin contraseña y activado se indexa', '秘境全量过滤；评论/聊天按开关': 'Misterio filtrado por completo; comentarios/chat según opción', '签名索引、bootstrap、五类列表策展与副本修复': 'Índices firmados, bootstrap, curación de cinco listas y reparación', '仅 loopback 控制接口；公网后台只显示连接状态': 'Control solo loopback; el admin público muestra el estado', 'STUN/TURN 配置写入 keys 目录 0600 文件': 'Config STUN/TURN en keys con modo 0600', '导出和删除只在本机 loopback 控制接口执行': 'Exportar y borrar solo por el control loopback local', '所有写操作的最新返回': 'Último resultado de las escrituras',
  })
  Object.assign(scope.SW_LOCALES.ru, {
    '本地优先的独立世界': 'Независимый мир с приоритетом локальности', '主人发布的公开内容': 'Публичный контент владельца', '相册、视频与只读直播': 'Альбомы, видео и эфир только для просмотра', '当前可见内容下的文件': 'Файлы видимого контента', '小组、活动与本地成员': 'Группы, события и локальные участники', '聊天室与 1v1 私聊': 'Комнаты и личные сообщения', '只读分布式索引': 'Распределённый индекс только для чтения', '本世界灵晶': 'Lingjing этого мира', '本世界 Feed': 'Лента этого мира', '按本地关系展示': 'Показ по локальным связям', '本地成员足迹': 'Следы локальных участников', '登录、注册与退出': 'Вход, регистрация и выход',
    '成员、内容、社区与分布式索引': 'Участники, контент, сообщество и распределённый индекс', '可见性、注册模式、默认语言和功能开关': 'Видимость, регистрация, язык по умолчанию и функции', '发布、删除博客/页面/相册/视频': 'Публикация и удаление блогов, страниц, альбомов и видео', '成员、注册模式和一次性邀请码': 'Участники, режим регистрации и одноразовые приглашения', '创建、归档、关闭、移出成员和绑定直播': 'Создание, архив, закрытие, удаление участников и привязка эфира', '每个主人最多一个秘境': 'Один тайный мир на владельца', '规则、兑换、订单与支付宝当面付': 'Правила, обмен, заказы и Alipay F2F', '世界/博客/相册/秘境 Feed 与 Token': 'Ленты и токены мира/блога/альбома/тайного мира', '客户端阅读器的外部 Feed，加密存储': 'Внешние ленты клиента, зашифрованы', '公开、未启用密码且主人开启的内容才进入索引': 'Индексируется только публичный контент без пароля с согласия владельца', '秘境全量过滤；评论/聊天按开关': 'Тайный мир фильтруется полностью; комментарии/чат по переключателю', '签名索引、bootstrap、五类列表策展与副本修复': 'Подписанные индексы, bootstrap, отбор пяти списков и ремонт реплик', '仅 loopback 控制接口；公网后台只显示连接状态': 'Только loopback-управление; публичная админка показывает статус', 'STUN/TURN 配置写入 keys 目录 0600 文件': 'Настройки STUN/TURN хранятся в keys с правами 0600', '导出和删除只在本机 loopback 控制接口执行': 'Экспорт и удаление только через локальный loopback', '所有写操作的最新返回': 'Последний результат операций записи',
  })
  ;(function () {
    const M = {
      en: { '灵宠': 'Spirit pet', '它替你做事，每一类动作都要你点头': 'It works for you, and every kind of action needs your nod', '它替你做事，每一类动作都要你点头。': 'It works for you, and every kind of action needs your nod.', '对话': 'Chat', '和它说点什么…': 'Say something to it…', '灵宠还没被叫醒': 'This spirit pet has not been woken yet', '叫醒它': 'Wake it up', '主人还没叫醒灵宠': 'The owner has not woken the spirit pet yet', '只批这一次': 'Allow once', '同意': 'Allow', '拒绝': 'Deny', '记忆': 'Memory', '开关与配额': 'Switches and quota', '新增灵宠': 'Add a spirit pet', '确认策略': 'Confirmation policy', '待审': 'Pending', '天生满配，权限来自每次确认': 'Born fully capable; permission comes from each confirmation', '收爪': 'Sheathe', '收爪中': 'Claws sheathed', '开启灵宠': 'Enable spirit pet', '允许成员使用': 'Allow members to use it', '创建（职阶只决定性格与话术）': 'Create (role only sets personality and tone)', '还没有灵宠，先在下面创建一只。': 'No spirit pet yet; create one below.' },
      vi: { '灵宠': 'Thú linh', '它替你做事，每一类动作都要你点头': 'Nó làm việc cho bạn, mỗi loại thao tác đều cần bạn gật đầu', '它替你做事，每一类动作都要你点头。': 'Nó làm việc cho bạn, mỗi loại thao tác đều cần bạn gật đầu.', '对话': 'Trò chuyện', '和它说点什么…': 'Nói gì đó với nó…', '灵宠还没被叫醒': 'Thú linh chưa được đánh thức', '叫醒它': 'Đánh thức nó', '主人还没叫醒灵宠': 'Chủ nhân chưa đánh thức thú linh', '只批这一次': 'Chỉ cho phép lần này', '同意': 'Đồng ý', '拒绝': 'Từ chối', '记忆': 'Ký ức', '开关与配额': 'Công tắc và hạn mức', '新增灵宠': 'Thêm thú linh', '确认策略': 'Chính sách xác nhận', '待审': 'Chờ duyệt', '天生满配，权限来自每次确认': 'Sinh ra đã đầy đủ; quyền do từng lần xác nhận', '收爪': 'Thu vuốt', '收爪中': 'Đã thu vuốt', '开启灵宠': 'Bật thú linh', '允许成员使用': 'Cho thành viên sử dụng', '创建（职阶只决定性格与话术）': 'Tạo (chức chỉ định tính cách và giọng điệu)', '还没有灵宠，先在下面创建一只。': 'Chưa có thú linh, hãy tạo bên dưới.' },
      ja: { '灵宠': '霊寵', '它替你做事，每一类动作都要你点头': 'あなたの代わりに働き、動作の種類ごとに確認を取ります', '它替你做事，每一类动作都要你点头。': 'あなたの代わりに働き、動作の種類ごとに確認を取ります。', '对话': '会話', '和它说点什么…': '何か話しかけてみる…', '灵宠还没被叫醒': '霊寵はまだ目覚めていません', '叫醒它': '目覚めさせる', '主人还没叫醒灵宠': '主人がまだ霊寵を目覚めさせていません', '只批这一次': '今回だけ許可', '同意': '許可', '拒绝': '拒否', '记忆': '記憶', '开关与配额': 'スイッチと割当', '新增灵宠': '霊寵を追加', '确认策略': '確認ポリシー', '待审': '承認待ち', '天生满配，权限来自每次确认': '生まれつき全能、権限は毎回の確認から', '收爪': '爪を収める', '收爪中': '爪を収納中', '开启灵宠': '霊寵を有効化', '允许成员使用': 'メンバーの利用を許可', '创建（职阶只决定性格与话术）': '作成（職階は性格と話し方のみ）', '还没有灵宠，先在下面创建一只。': 'まだ霊寵がいません。下で作成してください。' },
      ar: { '灵宠': 'روح أليفة', '它替你做事，每一类动作都要你点头': 'يعمل نيابة عنك، وكل نوع إجراء يحتاج موافقتك', '它替你做事，每一类动作都要你点头。': 'يعمل نيابة عنك، وكل نوع إجراء يحتاج موافقتك.', '对话': 'محادثة', '和它说点什么…': 'قل له شيئًا…', '灵宠还没被叫醒': 'لم يُوقظ الروح الأليف بعد', '叫醒它': 'أيقظه', '主人还没叫醒灵宠': 'المالك لم يوقظ الروح الأليف بعد', '只批这一次': 'اسمح هذه المرة فقط', '同意': 'سماح', '拒绝': 'رفض', '记忆': 'ذاكرة', '开关与配额': 'المفاتيح والحصة', '新增灵宠': 'إضافة روح أليف', '确认策略': 'سياسة التأكيد', '待审': 'بانتظار الموافقة', '天生满配，权限来自每次确认': 'قادر بالفطرة؛ الصلاحية من كل تأكيد', '收爪': 'إغماد المخالب', '收爪中': 'المخالب مغمدة', '开启灵宠': 'تفعيل الروح الأليف', '允许成员使用': 'السماح للأعضاء بالاستخدام', '创建（职阶只决定性格与话术）': 'إنشاء (الرتبة تحدد الشخصية والأسلوب فقط)', '还没有灵宠，先在下面创建一只。': 'لا يوجد روح أليف بعد؛ أنشئ واحدًا أدناه.' },
      fr: { '灵宠': 'Esprit familier', '它替你做事，每一类动作都要你点头': 'Il agit pour vous, et chaque action demande votre accord', '它替你做事，每一类动作都要你点头。': 'Il agit pour vous, et chaque action demande votre accord.', '对话': 'Discussion', '和它说点什么…': 'Dites-lui quelque chose…', '灵宠还没被叫醒': 'L’esprit familier n’est pas encore réveillé', '叫醒它': 'Le réveiller', '主人还没叫醒灵宠': 'Le propriétaire n’a pas réveillé l’esprit familier', '只批这一次': 'Autoriser une fois', '同意': 'Autoriser', '拒绝': 'Refuser', '记忆': 'Mémoire', '开关与配额': 'Interrupteurs et quota', '新增灵宠': 'Ajouter un esprit familier', '确认策略': 'Politique de confirmation', '待审': 'En attente', '天生满配，权限来自每次确认': 'Compétent dès la naissance ; la permission vient de chaque confirmation', '收爪': 'Rengainer', '收爪中': 'Griffes rengainées', '开启灵宠': 'Activer l’esprit familier', '允许成员使用': 'Autoriser les membres', '创建（职阶只决定性格与话术）': 'Créer (le rôle ne fixe que la personnalité et le ton)', '还没有灵宠，先在下面创建一只。': 'Aucun esprit familier ; créez-en un ci-dessous.' },
      es: { '灵宠': 'Espíritu familiar', '它替你做事，每一类动作都要你点头': 'Trabaja por ti y cada tipo de acción requiere tu visto bueno', '它替你做事，每一类动作都要你点头。': 'Trabaja por ti y cada tipo de acción requiere tu visto bueno.', '对话': 'Conversación', '和它说点什么…': 'Dile algo…', '灵宠还没被叫醒': 'El espíritu familiar aún no ha despertado', '叫醒它': 'Despertarlo', '主人还没叫醒灵宠': 'El dueño aún no ha despertado al espíritu familiar', '只批这一次': 'Permitir una vez', '同意': 'Permitir', '拒绝': 'Denegar', '记忆': 'Memoria', '开关与配额': 'Interruptores y cuota', '新增灵宠': 'Añadir espíritu familiar', '确认策略': 'Política de confirmación', '待审': 'Pendiente', '天生满配，权限来自每次确认': 'Capaz desde el nacimiento; el permiso viene de cada confirmación', '收爪': 'Guardar garras', '收爪中': 'Garras guardadas', '开启灵宠': 'Activar espíritu familiar', '允许成员使用': 'Permitir a los miembros', '创建（职阶只决定性格与话术）': 'Crear (el rol solo define carácter y tono)', '还没有灵宠，先在下面创建一只。': 'Aún no hay espíritu familiar; crea uno abajo.' },
      ru: { '灵宠': 'Дух-питомец', '它替你做事，每一类动作都要你点头': 'Он работает за вас, и каждый тип действия требует вашего согласия', '它替你做事，每一类动作都要你点头。': 'Он работает за вас, и каждый тип действия требует вашего согласия.', '对话': 'Диалог', '和它说点什么…': 'Скажите ему что-нибудь…', '灵宠还没被叫醒': 'Дух-питомец ещё не разбужен', '叫醒它': 'Разбудить', '主人还没叫醒灵宠': 'Владелец ещё не разбудил духа-питомца', '只批这一次': 'Разрешить один раз', '同意': 'Разрешить', '拒绝': 'Отклонить', '记忆': 'Память', '开关与配额': 'Переключатели и квота', '新增灵宠': 'Добавить духа-питомца', '确认策略': 'Политика подтверждений', '待审': 'Ожидает', '天生满配，权限来自每次确认': 'Способен от рождения; разрешение — из каждого подтверждения', '收爪': 'Убрать когти', '收爪中': 'Когти убраны', '开启灵宠': 'Включить духа-питомца', '允许成员使用': 'Разрешить участникам', '创建（职阶只决定性格与话术）': 'Создать (ранг задаёт только характер и тон)', '还没有灵宠，先在下面创建一只。': 'Духа-питомца нет; создайте ниже.' },
    }
    for (const [lang, dict] of Object.entries(M)) {
      if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
    }
  })()
  ;(function () {
    const M = {
      en: { '以后这类都同意': 'Always allow this kind' },
      vi: { '以后这类都同意': 'Luôn cho phép loại này' },
      ja: { '以后这类都同意': '今後この種類は常に許可' },
      ar: { '以后这类都同意': 'اسمح دائمًا بهذا النوع' },
      fr: { '以后这类都同意': 'Toujours autoriser ce type' },
      es: { '以后这类都同意': 'Permitir siempre este tipo' },
      ru: { '以后这类都同意': 'Всегда разрешать этот тип' },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })()

  ;(function () {
    const M = {
      en: {
        '本地优先 · 成员映射只存本机': 'Local-first · member mapping stays on this device',
        '账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 的成员映射也只存本机。': 'Accounts, content, relationships and chats stay on the owner device; the member mapping to AIworkin also stays local.',
        '注册、登录和退出；成员与 AIworkin 的对应关系只保存在本机。': 'Sign up, sign in and out; the member-to-AIworkin mapping stays on this device.',
        '账号和数据属于本小世界。可稍后在账号设置里用 AIworkin 后台生成的一次性绑定码绑定身份。': 'Accounts and data belong to this world. Later, bind your identity in account settings with a one-time code generated in your AIworkin account.',
        'AIworkin 绑定码': 'AIworkin bind code',
        '绑定': 'Bind',
        '解除绑定': 'Unbind',
      },
      vi: {
        '本地优先 · 成员映射只存本机': 'Ưu tiên cục bộ · ánh xạ thành viên chỉ lưu trên máy này',
        '账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 的成员映射也只存本机。': 'Tài khoản, nội dung, quan hệ và trò chuyện chỉ lưu trên thiết bị của chủ; ánh xạ thành viên với AIworkin cũng chỉ lưu cục bộ.',
        '注册、登录和退出；成员与 AIworkin 的对应关系只保存在本机。': 'Đăng ký, đăng nhập và đăng xuất; ánh xạ thành viên với AIworkin chỉ lưu trên máy này.',
        '账号和数据属于本小世界。可稍后在账号设置里用 AIworkin 后台生成的一次性绑定码绑定身份。': 'Tài khoản và dữ liệu thuộc thế giới này. Sau đó có thể liên kết danh tính trong cài đặt tài khoản bằng mã dùng một lần tạo từ AIworkin.',
        'AIworkin 绑定码': 'Mã liên kết AIworkin',
        '绑定': 'Liên kết',
        '解除绑定': 'Hủy liên kết',
      },
      ja: {
        '本地优先 · 成员映射只存本机': 'ローカル優先 · メンバー対応は端末内のみ',
        '账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 的成员映射也只存本机。': 'アカウント、コンテンツ、関係、チャットはオーナー端末に保存され、AIworkin とのメンバー対応も端末内にのみ保存されます。',
        '注册、登录和退出；成员与 AIworkin 的对应关系只保存在本机。': '登録・ログイン・ログアウト。メンバーと AIworkin の対応は端末内にのみ保存されます。',
        '账号和数据属于本小世界。可稍后在账号设置里用 AIworkin 后台生成的一次性绑定码绑定身份。': 'アカウントとデータはこのワールドに属します。後で AIworkin 側で発行した一度限りのコードで身分を紐付けできます。',
        'AIworkin 绑定码': 'AIworkin 紐付けコード',
        '绑定': '紐付け',
        '解除绑定': '紐付け解除',
      },
      ar: {
        '本地优先 · 成员映射只存本机': 'محلي أولاً · ربط الأعضاء يبقى على هذا الجهاز',
        '账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 的成员映射也只存本机。': 'تبقى الحسابات والمحتوى والعلاقات والدردشة على جهاز المالك، وربط الأعضاء بـ AIworkin يبقى محلياً أيضاً.',
        '注册、登录和退出；成员与 AIworkin 的对应关系只保存在本机。': 'التسجيل والدخول والخروج؛ ربط العضو بـ AIworkin يبقى على هذا الجهاز.',
        '账号和数据属于本小世界。可稍后在账号设置里用 AIworkin 后台生成的一次性绑定码绑定身份。': 'الحسابات والبيانات تخص هذا العالم. يمكنك لاحقاً ربط هويتك من إعدادات الحساب برمز لمرة واحدة يُنشأ في حساب AIworkin.',
        'AIworkin 绑定码': 'رمز ربط AIworkin',
        '绑定': 'ربط',
        '解除绑定': 'إلغاء الربط',
      },
      fr: {
        '本地优先 · 成员映射只存本机': 'Local d’abord · la correspondance des membres reste sur cet appareil',
        '账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 的成员映射也只存本机。': 'Comptes, contenus, relations et chats restent sur l’appareil du propriétaire ; la correspondance des membres avec AIworkin reste aussi locale.',
        '注册、登录和退出；成员与 AIworkin 的对应关系只保存在本机。': 'Inscription, connexion et déconnexion ; la correspondance membre-AIworkin reste sur cet appareil.',
        '账号和数据属于本小世界。可稍后在账号设置里用 AIworkin 后台生成的一次性绑定码绑定身份。': 'Les comptes et données appartiennent à ce monde. Vous pourrez lier votre identité dans les réglages du compte avec un code à usage unique généré dans votre compte AIworkin.',
        'AIworkin 绑定码': 'Code de liaison AIworkin',
        '绑定': 'Lier',
        '解除绑定': 'Délier',
      },
      es: {
        '本地优先 · 成员映射只存本机': 'Local primero · la correspondencia de miembros queda en este dispositivo',
        '账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 的成员映射也只存本机。': 'Cuentas, contenido, relaciones y chats se guardan en el dispositivo del propietario; la correspondencia de miembros con AIworkin también queda local.',
        '注册、登录和退出；成员与 AIworkin 的对应关系只保存在本机。': 'Registro, inicio y cierre de sesión; la correspondencia miembro-AIworkin queda en este dispositivo.',
        '账号和数据属于本小世界。可稍后在账号设置里用 AIworkin 后台生成的一次性绑定码绑定身份。': 'Las cuentas y datos pertenecen a este mundo. Más tarde podrás vincular tu identidad en los ajustes de cuenta con un código de un solo uso generado en tu cuenta de AIworkin.',
        'AIworkin 绑定码': 'Código de vinculación AIworkin',
        '绑定': 'Vincular',
        '解除绑定': 'Desvincular',
      },
      ru: {
        '本地优先 · 成员映射只存本机': 'Сначала локально · соответствие участников хранится на этом устройстве',
        '账号、内容、关系和聊天都只保存在主人本地设备，与 AIworkin 的成员映射也只存本机。': 'Аккаунты, контент, связи и чаты хранятся на устройстве владельца; соответствие участников AIworkin также остаётся локальным.',
        '注册、登录和退出；成员与 AIworkin 的对应关系只保存在本机。': 'Регистрация, вход и выход; соответствие участника AIworkin хранится на этом устройстве.',
        '账号和数据属于本小世界。可稍后在账号设置里用 AIworkin 后台生成的一次性绑定码绑定身份。': 'Аккаунты и данные принадлежат этому миру. Позже можно привязать личность в настройках аккаунта одноразовым кодом из аккаунта AIworkin.',
        'AIworkin 绑定码': 'Код привязки AIworkin',
        '绑定': 'Привязать',
        '解除绑定': 'Отвязать',
      },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })();(function () {
    const M = {
      en: { '天影任务': 'Sky tasks', '立即轮询': 'Poll now', '出境只记哈希与预览，不存正文。': 'Outbound calls keep only a hash and preview, never the text.', '还没有天影任务。': 'No sky tasks yet.' },
      vi: { '天影任务': 'Tác vụ thiên ảnh', '立即轮询': 'Hỏi ngay', '出境只记哈希与预览，不存正文。': 'Ra ngoài chỉ lưu băm và bản xem trước, không lưu nội dung.', '还没有天影任务。': 'Chưa có tác vụ thiên ảnh.' },
      ja: { '天影任务': '天影タスク', '立即轮询': '今すぐ確認', '出境只记哈希与预览，不存正文。': '外部送信はハッシュとプレビューのみ保存し、本文は保存しません。', '还没有天影任务。': '天影タスクはまだありません。' },
      ar: { '天影任务': 'مهام السماء', '立即轮询': 'تحقق الآن', '出境只记哈希与预览，不存正文。': 'الإرسال الخارجي يحفظ البصمة والمعاينة فقط دون النص.', '还没有天影任务。': 'لا توجد مهام سماء بعد.' },
      fr: { '天影任务': 'Tâches célestes', '立即轮询': 'Vérifier maintenant', '出境只记哈希与预览，不存正文。': "L'envoi externe ne garde qu'un hachage et un aperçu, jamais le texte.", '还没有天影任务。': 'Aucune tâche céleste pour le moment.' },
      es: { '天影任务': 'Tareas del cielo', '立即轮询': 'Consultar ahora', '出境只记哈希与预览，不存正文。': 'El envío externo guarda solo un hash y una vista previa, nunca el texto.', '还没有天影任务。': 'Aún no hay tareas del cielo.' },
      ru: { '天影任务': 'Задачи неба', '立即轮询': 'Проверить сейчас', '出境只记哈希与预览，不存正文。': 'Внешняя отправка хранит только хеш и превью, без текста.', '还没有天影任务。': 'Задач неба пока нет.' },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })()

  ;(function () {
    const M = {
      en: {
        'AI 助手': 'AI assistant',
        'AI 只读取你本次勾选的本地内容；会话保存在本机，平台只做推理与计费。': 'AI reads only the local content you select for this request; sessions stay on this device, and the platform only runs inference and billing.',
        '世界公开内容': 'Public world content',
        '我的秘境帖子': 'My mystery posts',
        '我参与的私聊': 'Direct chats I joined',
        '我可读的聊天室': 'Chat rooms I can read',
        '私聊和聊天室包含他人发言；勾选即表示你同意把本次内容发送给模型服务。': 'Direct chats and rooms contain other people’s messages; selecting them means you agree to send this content to the model service.',
        '任务': 'Task',
        '自由问答': 'Free chat',
        '起草回复': 'Draft reply',
        '内容': 'Content',
        '发送': 'Send',
        '生成本周世界周刊': 'Generate this week’s world digest',
        '本地 AI 会话': 'Local AI sessions',
        '正在读取 AI 状态…': 'Loading AI status…',
      },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })();(function () {
    const M = {
      en: { '动态': 'Feed', '本世界的内容、转发与故事。': 'Posts, shares and stories in this world.', '故事': 'Stories', '发布故事': 'Post story', '加载更多': 'Load more', '还没有动态，去发第一条吧。': 'No posts yet — share the first one.', '转发': 'Share', '收藏': 'Save', '已收藏': 'Saved', '隐藏': 'Hide', '举报': 'Report', '已提交': 'Submitted', '已转发': 'Shared', '引用：': 'Ref: ', '视频': 'Video', '相册': 'Album', '世界形态': 'World mode', '形态与版式': 'Mode and layout', '可发现性': 'Discoverability', '保存形态': 'Save mode', '保存可发现性': 'Save discoverability', '回应': 'Reactions', '评论': 'Comments', '已处理': 'Resolved', '暂无举报。': 'No reports.' },
      vi: { '动态': 'Bảng tin', '本世界的内容、转发与故事。': 'Bài viết, chia sẻ và tin 24 giờ.', '故事': 'Tin 24 giờ', '发布故事': 'Đăng tin', '加载更多': 'Tải thêm', '还没有动态，去发第一条吧。': 'Chưa có bài nào — hãy đăng bài đầu tiên.', '转发': 'Chia sẻ', '收藏': 'Lưu', '已收藏': 'Đã lưu', '隐藏': 'Ẩn', '举报': 'Báo cáo', '已提交': 'Đã gửi', '已转发': 'Đã chia sẻ', '引用：': 'Tham chiếu: ', '视频': 'Video', '相册': 'Album', '世界形态': 'Hình thái thế giới', '形态与版式': 'Hình thái và bố cục', '可发现性': 'Khả năng tìm thấy', '保存形态': 'Lưu hình thái', '保存可发现性': 'Lưu khả năng tìm thấy', '回应': 'Cảm xúc', '评论': 'Bình luận', '已处理': 'Đã xử lý', '暂无举报。': 'Chưa có báo cáo.' },
      ja: { '动态': 'フィード', '本世界的内容、转发与故事。': 'この世界の投稿・シェア・ストーリー。', '故事': 'ストーリー', '发布故事': 'ストーリーを投稿', '加载更多': 'もっと見る', '还没有动态，去发第一条吧。': 'まだ投稿がありません。最初の一本を。', '转发': 'シェア', '收藏': '保存', '已收藏': '保存済み', '隐藏': '非表示', '举报': '通報', '已提交': '送信済み', '已转发': 'シェア済み', '引用：': '引用：', '视频': '動画', '相册': 'アルバム', '世界形态': '世界の形態', '形态与版式': '形態とレイアウト', '可发现性': '見つけやすさ', '保存形态': '形態を保存', '保存可发现性': '公開範囲を保存', '回应': 'リアクション', '评论': 'コメント', '已处理': '対応済み', '暂无举报。': '通報はありません。' },
      ar: { '动态': 'الموجز', '本世界的内容、转发与故事。': 'منشورات ومشاركات وقصص هذا العالم.', '故事': 'القصص', '发布故事': 'نشر قصة', '加载更多': 'تحميل المزيد', '还没有动态，去发第一条吧。': 'لا منشورات بعد — انشر الأول.', '转发': 'مشاركة', '收藏': 'حفظ', '已收藏': 'محفوظ', '隐藏': 'إخفاء', '举报': 'إبلاغ', '已提交': 'تم الإرسال', '已转发': 'تمت المشاركة', '引用：': 'مرجع: ', '视频': 'فيديو', '相册': 'ألبوم', '世界形态': 'طابع العالم', '形态与版式': 'الطابع والتخطيط', '可发现性': 'قابلية الاكتشاف', '保存形态': 'حفظ الطابع', '保存可发现性': 'حفظ قابلية الاكتشاف', '回应': 'تفاعلات', '评论': 'تعليقات', '已处理': 'تمت المعالجة', '暂无举报。': 'لا بلاغات.' },
      fr: { '动态': 'Fil', '本世界的内容、转发与故事。': 'Publications, partages et stories de ce monde.', '故事': 'Stories', '发布故事': 'Publier une story', '加载更多': 'Charger plus', '还没有动态，去发第一条吧。': 'Aucune publication — partagez la première.', '转发': 'Partager', '收藏': 'Enregistrer', '已收藏': 'Enregistré', '隐藏': 'Masquer', '举报': 'Signaler', '已提交': 'Envoyé', '已转发': 'Partagé', '引用：': 'Réf. : ', '视频': 'Vidéo', '相册': 'Album', '世界形态': 'Mode du monde', '形态与版式': 'Mode et mise en page', '可发现性': 'Découvrabilité', '保存形态': 'Enregistrer le mode', '保存可发现性': 'Enregistrer la découvrabilité', '回应': 'Réactions', '评论': 'Commentaires', '已处理': 'Traité', '暂无举报。': 'Aucun signalement.' },
      es: { '动态': 'Feed', '本世界的内容、转发与故事。': 'Publicaciones, compartidos e historias de este mundo.', '故事': 'Historias', '发布故事': 'Publicar historia', '加载更多': 'Cargar más', '还没有动态，去发第一条吧。': 'Aún no hay publicaciones: comparte la primera.', '转发': 'Compartir', '收藏': 'Guardar', '已收藏': 'Guardado', '隐藏': 'Ocultar', '举报': 'Denunciar', '已提交': 'Enviado', '已转发': 'Compartido', '引用：': 'Ref.: ', '视频': 'Vídeo', '相册': 'Álbum', '世界形态': 'Modo del mundo', '形态与版式': 'Modo y diseño', '可发现性': 'Visibilidad', '保存形态': 'Guardar modo', '保存可发现性': 'Guardar visibilidad', '回应': 'Reacciones', '评论': 'Comentarios', '已处理': 'Resuelto', '暂无举报。': 'Sin denuncias.' },
      ru: { '动态': 'Лента', '本世界的内容、转发与故事。': 'Публикации, репосты и истории этого мира.', '故事': 'Истории', '发布故事': 'Опубликовать историю', '加载更多': 'Загрузить ещё', '还没有动态，去发第一条吧。': 'Публикаций пока нет — поделитесь первой.', '转发': 'Поделиться', '收藏': 'Сохранить', '已收藏': 'Сохранено', '隐藏': 'Скрыть', '举报': 'Пожаловаться', '已提交': 'Отправлено', '已转发': 'Поделились', '引用：': 'Ссылка: ', '视频': 'Видео', '相册': 'Альбом', '世界形态': 'Режим мира', '形态与版式': 'Режим и макет', '可发现性': 'Обнаружимость', '保存形态': 'Сохранить режим', '保存可发现性': 'Сохранить обнаружимость', '回应': 'Реакции', '评论': 'Комментарии', '已处理': 'Обработано', '暂无举报。': 'Жалоб нет.' },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })()

  ;(function () {
    const M = {
      en: {
        '跨端内容': 'Cross-platform content',
        '用 AIworkin 主人令牌导入你自己的文章；内容落本地，重复导入会自动跳过。': 'Import your own AIworkin articles with the owner token; content stays local and duplicate imports are skipped.',
        '从 AIworkin 导入我的文章': 'Import my AIworkin articles',
        '粘贴要润色、摘要或生成标题的内容…': 'Paste content to polish, summarize or title…',
        'AI 润色': 'AI polish',
        'AI 摘要': 'AI summary',
        'AI 标题': 'AI title',
      },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })()

  ;(function () {
    const M = {
      en: {
        '世界动态': 'World updates',
        '平台公告与世界级事件': 'Platform announcements and world-level events',
        '平台公告、上榜与联合活动邀请；个人 AIworkin 通知不会进入小世界。': 'Platform announcements, featuring and joint-event invitations; personal AIworkin notifications never enter the small world.',
        '同步': 'Sync',
        '暂无世界动态。': 'No world updates yet.',
        '登录后查看世界动态。': 'Sign in to view world updates.',
        '查看': 'View',
        '打开': 'Open',
      },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })()

  ;(function () {
    const M = {
      en: {
        '联合活动': 'Joint events',
        '跨世界公开活动与本地票据': 'Cross-world public events with local tickets',
        '跨世界公开活动；报名与票据在本地，平台不存参与者。': 'Cross-world public events; signups and tickets stay local and the platform stores no participants.',
        '同步活动': 'Sync events',
        '发起联合活动': 'Create a joint event',
        '标题': 'Title',
        '简介': 'Summary',
        '开始': 'Start',
        '结束': 'End',
        '人数上限': 'Capacity',
        '入口链接': 'Entry URL',
        '发布活动': 'Publish event',
        '校验参与票据': 'Verify a ticket',
        '票据 JSON': 'Ticket JSON',
        '校验': 'Verify',
        '报名': 'Join',
        '查看票据': 'View ticket',
        '暂无联合活动。': 'No joint events yet.',
        '登录后查看联合活动。': 'Sign in to view joint events.',
      },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })()

  ;(function () {
    const M = {
      en: {
        '私有频道': 'Private channels',
        '邀请制频道与本地订阅': 'Invite-only channels with local subscriptions',
        '邀请制频道；订阅凭证和消息只在本机，平台只存公开频道卡。': 'Invite-only channels; subscription tokens and messages stay on this device, and the platform stores only public channel cards.',
        '我的私有频道': 'My private channels',
        '聊天室 ID': 'Chat room ID',
        '从聊天室页面复制 ID': 'Copy the ID from the chat room page',
        '频道名称': 'Channel name',
        '入口地址': 'Entry address',
        '留空使用当前公网地址': 'Leave blank to use the current public address',
        '创建频道': 'Create channel',
        '发现频道': 'Discover channels',
        '同步频道卡': 'Sync channel cards',
        '我的订阅': 'My subscriptions',
        '加入': 'Join',
        '生成邀请码': 'Create invite code',
        '发布频道卡': 'Publish channel card',
        '暂无可发现的频道。': 'No discoverable channels yet.',
        '还没有订阅频道。': 'No subscribed channels yet.',
        '登录后可发现和加入私有频道。': 'Sign in to discover and join private channels.',
      },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)
  })();(function () {
    const M = {
      en: { '连麦（≤6 人）': 'Voice room (up to 6)', '开房 / 加入': 'Start / join', '静音': 'Mute', '取消静音': 'Unmute', '离开': 'Leave', '媒体在浏览器之间直连，平台不转码、不中继；中继上限由上行实测决定。': 'Media connects browser-to-browser; the platform never transcodes or relays. Relay capacity follows the measured uplink.', '已离开连麦': 'Left the room', '当前浏览器不支持连麦': 'This browser does not support voice rooms' },
      vi: { '连麦（≤6 人）': 'Phòng thoại (tối đa 6)', '开房 / 加入': 'Mở / tham gia', '静音': 'Tắt tiếng', '取消静音': 'Bật tiếng', '离开': 'Rời', '媒体在浏览器之间直连，平台不转码、不中继；中继上限由上行实测决定。': 'Media kết nối trực tiếp giữa trình duyệt; nền tảng không chuyển mã hay trung chuyển.', '已离开连麦': 'Đã rời phòng', '当前浏览器不支持连麦': 'Trình duyệt không hỗ trợ phòng thoại' },
      ja: { '连麦（≤6 人）': 'ボイスルーム（最大6人）', '开房 / 加入': '開始 / 参加', '静音': 'ミュート', '取消静音': 'ミュート解除', '离开': '退出', '媒体在浏览器之间直连，平台不转码、不中继；中继上限由上行实测决定。': 'メディアはブラウザ間で直接接続し、プラットフォームは変換も中継もしません。', '已离开连麦': '退出しました', '当前浏览器不支持连麦': 'このブラウザはボイスルーム非対応です' },
      ar: { '连麦（≤6 人）': 'غرفة صوتية (حتى 6)', '开房 / 加入': 'بدء / انضمام', '静音': 'كتم', '取消静音': 'إلغاء الكتم', '离开': 'مغادرة', '媒体在浏览器之间直连，平台不转码、不中继；中继上限由上行实测决定。': 'الوسائط تتصل مباشرة بين المتصفحات؛ المنصة لا تحول ولا تمرر.', '已离开连麦': 'تمت المغادرة', '当前浏览器不支持连麦': 'هذا المتصفح لا يدعم الغرف الصوتية' },
      fr: { '连麦（≤6 人）': 'Salon vocal (6 max)', '开房 / 加入': 'Créer / rejoindre', '静音': 'Muet', '取消静音': 'Réactiver', '离开': 'Quitter', '媒体在浏览器之间直连，平台不转码、不中继；中继上限由上行实测决定。': 'Le média circule directement entre navigateurs ; la plateforme ne transcode ni ne relaie.', '已离开连麦': 'Salon quitté', '当前浏览器不支持连麦': 'Ce navigateur ne prend pas en charge les salons vocaux' },
      es: { '连麦（≤6 人）': 'Sala de voz (máx. 6)', '开房 / 加入': 'Crear / unirse', '静音': 'Silenciar', '取消静音': 'Activar', '离开': 'Salir', '媒体在浏览器之间直连，平台不转码、不中继；中继上限由上行实测决定。': 'El medio se conecta entre navegadores; la plataforma no transcodifica ni retransmite.', '已离开连麦': 'Has salido', '当前浏览器不支持连麦': 'Este navegador no admite salas de voz' },
      ru: { '连麦（≤6 人）': 'Голосовая комната (до 6)', '开房 / 加入': 'Создать / войти', '静音': 'Без звука', '取消静音': 'Со звуком', '离开': 'Выйти', '媒体在浏览器之间直连，平台不转码、不中继；中继上限由上行实测决定。': 'Медиа идёт напрямую между браузерами; платформа не транскодирует и не ретранслирует.', '已离开连麦': 'Вы вышли', '当前浏览器不支持连麦': 'Браузер не поддерживает голосовые комнаты' },
    }
    for (const [lang, dict] of Object.entries(M)) if (scope.SW_LOCALES[lang]) Object.assign(scope.SW_LOCALES[lang], dict)

  })()
})()
