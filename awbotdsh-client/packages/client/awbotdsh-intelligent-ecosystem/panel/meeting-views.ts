// 日常工作·会议：邀请制小会议（视频 6 / 投屏+语音 8 / 纯语音 12），mesh 直连，主持人为信令节点。
// 接口：主持人动作走 /api/intelligent-work/meeting/*，受邀者动作用受邀者入口 /api/awbotdsh-meeting/*。
if (!(window as any).AwbotdshInsightMeetingViews) (function () {
  'use strict'

  function install (kit: import('./types/kit.ts').PanelKit) {
    var h = kit.h
    var t = kit.t
    var toast = kit.toast
    var showModal = kit.showModal
    var reportError = kit.reportError
    var render = kit.render

    var TYPE_LABEL: Record<string, string> = { video: 'video', screen: 'screen', voice: 'voice' }

    /** 会议类型只在英文界面加中文括注（方便对中文资料），中文界面直接用本地化名称。 */
    function typeLabel (type: string): string {
      var key = TYPE_LABEL[type] || 'video'
      var label = t('meeting.type.' + key)
      var zh = String(document.documentElement.lang || '').toLowerCase().indexOf('zh') === 0
      if (zh) return label
      var hint = key === 'video' ? '视频' : key === 'screen' ? '投屏' : '语音'
      return label + '（' + hint + '）'
    }

    var M: any = {
      page: 'home',
      state: null,
      error: '',
      loading: false,
      busy: false,
      form: { type: '', title: '', ice: '', ttlHours: 12 },
      publicHost: loadStored('awbotdsh.meeting.publicHost') || '',
      guest: { host: loadStored('awbotdsh.meeting.host') || '', meetingId: '', code: '', name: '', pasted: '' },
      room: null,
    }

    function loadStored (key: string): string {
      try { return window.localStorage.getItem(key) || '' } catch (error) { void error; return '' }
    }

    function store (key: string, value: string): void {
      try { window.localStorage.setItem(key, value) } catch (error) { void error }
    }

    /** 错误提示统一格式：消息 + 服务端给的可行动建议（guidance）。 */
    function errorText (error: any): string {
      var message = error && error.message ? String(error.message) : String(error)
      var guidance = error && error.guidance ? String(error.guidance) : ''
      return guidance && message.indexOf(guidance) < 0 ? message + ' ' + guidance : message
    }

    /** 点击处理器兜底：同步异常变成可见提示，绝不让按钮“点了没反应”。 */
    function safe (fn: (...args: any[]) => any): (...args: any[]) => any {
      return function () {
        try {
          return fn.apply(null, arguments as any)
        } catch (error) {
          toast(errorText(error), 'error')
          return undefined
        }
      }
    }

    /** 把网络类错误与常见服务端错误翻译成可行动的文案。 */
    function friendlyError (error: any): string {
      var code = error && error.code
      if (code === 'meeting.invite-invalid' || code === 'meeting.invite-expired') return t('meeting.errInvite')
      if (code === 'meeting.full') return t('meeting.errFull')
      if (code === 'meeting.rate-limited') return t('meeting.errRate')
      if (code === 'meeting.p2p-off') return t('meeting.p2pOffBody')
      if (code === 'meeting.address-unresolved') return t('meeting.errResolve')
      if (code === 'meeting.peer-kicked') return t('meeting.errKicked')
      var message = errorText(error)
      if (/failed to fetch|networkerror|load failed|network request failed/i.test(message)) {
        return t('meeting.errNetwork', { host: cleanHost(M.guest.host) })
      }
      return message
    }

    /** 统一成 origin：补协议、裸 IPv6 自动加方括号、去掉路径与尾斜杠。 */
    function cleanHost (value: string): string {
      var raw = String(value || '').trim()
      if (!raw) return ''
      var match = raw.match(/^(https?:\/\/)/i)
      var scheme = match ? match[1] : ''
      var rest = match ? raw.slice(scheme.length) : raw
      var authority = rest.split('/')[0] || ''
      if (authority && authority.indexOf('[') !== 0 && (authority.match(/:/g) || []).length >= 2) {
        authority = '[' + authority + ']'
      }
      var candidate = (scheme || 'http://') + authority
      try {
        return new URL(candidate).origin
      } catch (error) {
        void error
        return candidate.replace(/\/+$/, '')
      }
    }

    /** 可分享的会议链接：受邀者粘贴到邀请信息框即可自动填入。 */
    function meetingLink (meeting: any, code: string): string {
      var host = cleanHost(M.publicHost) || cleanHost((M.state && M.state.baseUrl) || window.location.origin)
      return 'awbotdsh://meeting?' + new URLSearchParams({ host: host, meeting: meeting.id, code: normalizeCode(code) }).toString()
    }

    function normalizeCode (value: string): string {
      return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '')
    }

    function randomNonce (): string {
      var bytes = new Uint8Array(12)
      window.crypto.getRandomValues(bytes)
      return Array.prototype.map.call(bytes, function (byte: number) { return ('0' + byte.toString(16)).slice(-2) }).join('')
    }

    function copyText (value: string): void {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(function () { toast(t('meeting.copied'), 'ok') }, function () { toast(value, 'ok') })
      } else {
        toast(value, 'ok')
      }
    }

    /** 一段可直接发给对方的邀请信息；受邀者整段粘贴即可自动拆分。 */
    function inviteText (meeting: any, code: string): string {
      var host = cleanHost(M.publicHost) || cleanHost((M.state && M.state.baseUrl) || window.location.origin)
      return [
        '【AWBotDSH 会议邀请】',
        '地址：' + host,
        '会议号：' + meeting.id,
        '邀请码：' + code,
        '链接：' + meetingLink(meeting, code),
      ].join('\n')
    }

    function parseInvite (text: string): boolean {
      var value = String(text || '')
      // 分享链接优先：awbotdsh://meeting?host=...&meeting=...&code=...
      var link = value.match(/awbotdsh:\/\/meeting\?([^\s]+)/i)
      if (link) {
        var params = new URLSearchParams(link[1])
        M.guest.host = cleanHost(params.get('host') || '')
        M.guest.meetingId = params.get('meeting') || ''
        M.guest.code = params.get('code') || ''
        return true
      }
      var host = value.match(/(https?:\/\/[^\s，,；;]+)/)
      var meetingId = value.match(/会议号[:：]\s*([0-9a-zA-Z-]{6,40})/) || value.match(/(?:meeting\s*id)[:：]\s*([0-9a-z-]{6,40})/i)
      var code = value.match(/邀请码[:：]\s*([0-9A-Za-z-]{8,32})/) || value.match(/(?:invite\s*code)[:：]\s*([0-9a-z-]{8,32})/i)
      if (!host && !meetingId && !code) return false
      if (host) M.guest.host = cleanHost(host[1])
      if (meetingId) M.guest.meetingId = meetingId[1]
      if (code) M.guest.code = code[1]
      return true
    }

    function typeCapacity (type: string): number {
      var caps = (M.state && M.state.types) || { video: 6, screen: 8, voice: 12 }
      return caps[type] || 0
    }

    /* ------------------------------------------------ 主持人状态 */

    function loadState (): Promise<any> {
      M.loading = true
      return kit.apiGet('meeting/state').then(function (state) {
        M.state = state
        M.loading = false
        if (state && state.meeting && state.meeting.iceServers && !M.form.ice) {
          M.form.ice = JSON.stringify(state.meeting.iceServers)
        }
        render()
        return state
      }).catch(function (error) {
        M.loading = false
        M.error = errorText(error)
        render()
      })
    }

    function createMeeting (): void {
      if (!M.form.type) { M.error = t('meeting.pickTypeFirst'); render(); return }
      var ice: unknown
      var rawIce = String(M.form.ice || '').trim()
      if (rawIce) {
        try { ice = JSON.parse(rawIce) } catch (error) { M.error = t('meeting.iceInvalid'); render(); return }
      } else {
        ice = []
      }
      M.busy = true
      M.error = ''
      // 先画一次：请求未返回期间按钮要显示进行中文案并被禁用，否则看起来“点了没反应”。
      render()
      kit.api('meeting/create', { type: M.form.type, title: M.form.title, iceServers: ice, ttlSec: (M.form.ttlHours || 12) * 3600 }).then(function (state) {
        M.state = state
        M.busy = false
        render()
        // 创建即入会：邀请码可以在会议室里继续生成。
        enterRoom()
      }).catch(function (error) {
        M.busy = false
        M.error = errorText(error)
        render()
      })
    }

    function issueInvite (): void {
      M.busy = true
      render()
      kit.api('meeting/invite', {}).then(function () {
        M.busy = false
        return loadState()
      }).catch(function (error) {
        M.busy = false
        M.error = errorText(error)
        render()
      })
    }

    function revokeInvite (id: string): void {
      kit.api('meeting/revoke', { inviteId: id }).then(function () { return loadState() }).catch(reportError)
    }

    function endMeeting (): void {
      showModal(t('meeting.endConfirmTitle'), h('p', null, t('meeting.endConfirmBody')), [
        { label: t('common.cancel') },
        {
          label: t('meeting.end'),
          kind: 'danger',
          onClick: function (close: () => void) {
            close()
            stopCall(null)
            kit.api('meeting/end', {}).then(function () { return loadState() }).catch(reportError)
          },
        },
      ])
    }

    function kick (peerId: string): void {
      kit.api('meeting/kick', { peerId: peerId }).then(function () { return loadState() }).catch(reportError)
    }

    /** 会议室里也能继续邀请：生成邀请码并给出整段邀请信息。 */
    function inviteInRoom (): void {
      kit.api('meeting/invite', {}).then(function (invite: any) {
        var host = cleanHost(M.publicHost) || cleanHost((M.state && M.state.baseUrl) || window.location.origin)
        var build = function (value: string) {
          return ['【AWBotDSH 会议邀请】', '地址：' + value, '会议号：' + call.meeting.id, '邀请码：' + invite.code].join('\n')
        }
        var pre: any
        var linkPre: any
        var linkFor = function (value: string) {
          return 'awbotdsh://meeting?' + new URLSearchParams({
            host: cleanHost(value),
            meeting: call.meeting.id,
            code: normalizeCode(invite.code),
          }).toString()
        }
        var input = h('input', {
          value: host,
          oninput: function (event: any) {
            pre.textContent = build(cleanHost(event.target.value))
            linkPre.textContent = linkFor(event.target.value)
          },
        })
        pre = h('pre', { class: 'meeting-invite-text' }, build(host))
        linkPre = h('pre', { class: 'meeting-invite-text' }, linkFor(host))
        showModal(t('meeting.invite'), h('div', null,
          h('p', { class: 'muted' }, t('meeting.inviteReady')),
          h('label', { class: 'field' }, h('span', null, t('meeting.publicHostLabel')), input),
          pre,
          h('p', { class: 'muted' }, t('meeting.linkHint')),
          linkPre), [
          { label: t('meeting.copyInvite'), kind: 'primary', onClick: function (close: () => void) { copyText(pre.textContent); close() } },
          { label: t('meeting.copyLink'), onClick: function () { copyText(linkPre.textContent) } },
          { label: t('common.cancel') },
        ])
      }).catch(reportError)
    }

    /* ------------------------------------------------ 首页视图 */

    function ownerSection () {
      var state = M.state
      if (!state) return h('div', { class: 'panel' }, M.loading ? t('common.loading') : t('common.none'))
      if (!state.identity || !state.identity.available) {
        return h('div', { class: 'panel' },
          h('h3', null, t('meeting.p2pOffTitle')),
          h('p', { class: 'muted' }, t('meeting.p2pOffBody')))
      }
      if (!state.meeting) return createForm()
      return meetingPanel(state)
    }

    var TTL_OPTIONS = [1, 2, 4, 8, 12, 24]

    function createForm () {
      var types = ['video', 'screen', 'voice']
      return h('div', { class: 'panel' },
        h('h3', null, t('meeting.createTitle')),
        h('p', { class: 'muted' }, t('meeting.createHint')),
        h('div', { class: 'meeting-types' }, types.map(function (type) {
          var selected = M.form.type === type
          return h('button', {
            type: 'button',
            class: 'meeting-type' + (selected ? ' active' : ''),
            onclick: function () { M.form.type = type; render() },
          },
          h('strong', null, typeLabel(type)),
          h('span', null, t('meeting.typeHint.' + type)),
          h('small', null, t('meeting.capacity', { count: typeCapacity(type) })))
        })),
        h('label', { class: 'field' }, h('span', null, t('meeting.titleLabel')),
          h('input', {
            value: M.form.title,
            placeholder: t('meeting.titlePlaceholder'),
            oninput: function (event: any) { M.form.title = event.target.value },
          })),
        // 有效期是创建时的固定上限：到期即回收，成员需要重新建会。
        h('label', { class: 'field' }, h('span', null, t('meeting.ttlLabel')),
          h('select', {
            onchange: function (event: any) { M.form.ttlHours = Number(event.target.value) || 12 },
          }, TTL_OPTIONS.map(function (hours: number) {
            return h('option', { value: String(hours), selected: hours === M.form.ttlHours }, t('meeting.ttlOption', { hours: String(hours) }))
          }))),
        h('details', null,
          h('summary', null, t('meeting.iceTitle')),
          h('p', { class: 'muted' }, t('meeting.iceHint')),
          h('textarea', {
            rows: 3,
            value: M.form.ice,
            placeholder: '[{ "urls": "stun:stun.example.org:3478" }]',
            oninput: function (event: any) { M.form.ice = event.target.value },
          })),
        h('div', { class: 'actions' },
          h('button', { class: 'btn primary', disabled: M.busy || !M.form.type, onclick: createMeeting }, M.busy ? t('meeting.creating') : t('meeting.create'))))
    }

    function meetingPanel (state: any) {
      var meeting = state.meeting
      var activeInvites = (state.invites || []).filter(function (item: any) { return !item.usedAt })
      var usedInvites = (state.invites || []).filter(function (item: any) { return item.usedAt })
      return h('div', { class: 'panel' },
        h('h3', null, meeting.title),
        h('div', { class: 'meta' },
          h('span', { class: 'pill' }, typeLabel(meeting.type)),
          h('span', { class: 'pill' }, t('meeting.capacity', { count: meeting.capacity })),
          h('span', { class: 'pill' }, t('meeting.people', { count: (state.participants || []).length }))),
        h('p', { class: 'muted' }, t('meeting.inviteOnlyHint')),
        h('div', { class: 'meeting-invite-line' },
          h('code', null, t('meeting.meetingId', { id: meeting.id })),
          h('button', { class: 'btn small', onclick: function () { copyText(meeting.id) } }, t('meeting.copy'))),
        h('div', { class: 'actions' },
          h('button', { class: 'btn primary', disabled: M.busy, onclick: enterRoom }, M.busy ? t('meeting.connecting') : t('meeting.enter')),
          h('button', { class: 'btn', disabled: M.busy || activeInvites.length >= meeting.capacity - 1, onclick: issueInvite }, t('meeting.invite')),
          h('button', { class: 'btn danger', onclick: endMeeting }, t('meeting.end'))),
        h('h4', null, t('meeting.invitesTitle')),
        activeInvites.length
          ? h('div', { class: 'meeting-invites' }, activeInvites.map(function (item: any) {
            return h('div', { class: 'meeting-invite' },
              h('code', null, item.code),
              h('span', { class: 'muted' }, t('meeting.expiresAt', { time: kit.formatTime(item.expiresAt) })),
              h('button', { class: 'btn small', onclick: function () { copyText(item.code) } }, t('meeting.copy')),
              h('button', { class: 'btn small', onclick: function () { copyText(inviteText(meeting, item.code)) } }, t('meeting.copyInvite')),
              h('button', { class: 'btn small', onclick: function () { revokeInvite(item.id) } }, t('meeting.revoke')))
          }))
          : h('p', { class: 'muted' }, t('meeting.noInvites')),
        usedInvites.length ? h('p', { class: 'muted' }, t('meeting.usedInvites', { count: usedInvites.length })) : null,
        h('h4', null, t('meeting.membersTitle')),
        (state.participants || []).length
          ? h('div', { class: 'meeting-members' }, state.participants.map(function (item: any) {
            return h('div', { class: 'meeting-member' },
              h('span', null, item.name),
              h('code', { class: 'muted' }, item.peerId.slice(0, 10)),
              state.identity && state.identity.peerId === item.peerId
                ? h('span', { class: 'pill' }, t('meeting.hostTag'))
                : h('button', { class: 'btn small', onclick: function () { kick(item.peerId) } }, t('meeting.kick')))
          }))
          : h('p', { class: 'muted' }, t('meeting.noMembers')),
        h('label', { class: 'field' }, h('span', null, t('meeting.publicHostLabel')),
          h('input', {
            value: M.publicHost,
            placeholder: t('meeting.publicHostPlaceholder'),
            oninput: function (event: any) {
              M.publicHost = event.target.value
              store('awbotdsh.meeting.publicHost', event.target.value)
            },
          })),
        h('p', { class: 'muted meeting-address' }, t('meeting.publicHostHint')),
        h('p', { class: 'muted meeting-address' }, t('meeting.addressHint', { url: state.baseUrl || '' })))
    }

    function guestSection () {
      return h('div', { class: 'panel' },
        h('h3', null, t('meeting.guestTitle')),
        h('p', { class: 'muted' }, t('meeting.guestHint')),
        h('label', { class: 'field' }, h('span', null, t('meeting.pasteLabel')),
          h('textarea', {
            rows: 3,
            value: M.guest.pasted,
            placeholder: t('meeting.pastePlaceholder'),
            oninput: function (event: any) { M.guest.pasted = event.target.value },
            onpaste: function (event: any) {
              var target = event.target
              window.setTimeout(function () {
                M.guest.pasted = target.value
                if (parseInvite(target.value)) render()
              }, 0)
            },
            onblur: function (event: any) {
              M.guest.pasted = event.target.value
              if (parseInvite(event.target.value)) render()
            },
          })),
        h('label', { class: 'field' }, h('span', null, t('meeting.hostLabel')),
          h('input', {
            value: M.guest.host,
            placeholder: t('meeting.hostPlaceholder'),
            oninput: function (event: any) { M.guest.host = event.target.value },
          })),
        h('label', { class: 'field' }, h('span', null, t('meeting.meetingIdLabel')),
          h('input', {
            value: M.guest.meetingId,
            oninput: function (event: any) { M.guest.meetingId = event.target.value.trim() },
          })),
        h('label', { class: 'field' }, h('span', null, t('meeting.codeLabel')),
          h('input', {
            value: M.guest.code,
            placeholder: 'XXXXX-XXXXX',
            oninput: function (event: any) { M.guest.code = event.target.value },
          })),
        h('label', { class: 'field' }, h('span', null, t('meeting.nameLabel')),
          h('input', {
            value: M.guest.name,
            placeholder: t('meeting.namePlaceholder'),
            oninput: function (event: any) { M.guest.name = event.target.value },
          })),
        h('div', { class: 'actions' },
          h('button', { class: 'btn primary', disabled: M.busy, onclick: joinAsGuest }, M.busy ? t('meeting.connecting') : t('meeting.join'))))
    }

    function home () {
      return h('div', { class: 'page' },
        h('section', { class: 'hero' },
          h('h2', null, t('meeting.title')),
          h('p', null, t('meeting.desc'))),
        M.error ? h('div', { class: 'notice error' }, M.error) : null,
        ownerSection(),
        guestSection())
    }

    /* ------------------------------------------------ 信令与媒体 */

    var GUEST_PATH = '/api/awbotdsh-meeting'

    var call: any = {
      active: false,
      isOwner: false,
      token: '',
      baseUrl: '',
      self: null,
      meeting: null,
      participants: [],
      sharer: null,
      iceServers: [],
      pcs: new Map(),
      streams: new Map(),
      signalQueues: new Map(),
      preview: null,
      timer: null,
      after: 0,
      polling: false,
      micTrack: null,
      camTrack: null,
      screenTrack: null,
      fileVideoTrack: null,
      fileAudioTrack: null,
      fileEl: null,
      fileName: '',
      micReady: false,
      needTap: false,
      knownNames: new Map(),
      micOn: true,
      camOn: false,
      sharing: false,
      playing: false,
      shareViaFile: false,
      listenOnly: false,
      status: '',
      /** 通话状态：idle 未入会 / connecting 入会中 / connected 已入会。 */
      phase: 'idle',
      /** 入会成功的时间（毫秒）；界面据此显示通话时长。 */
      startedAt: 0,
      /** 每条信令的发送时间：超过阈值仍无应答就给出可行动提示。 */
      pendingSignal: new Map(),
      /** 协商类错误（ICE/SDP）是否已提示过：只提示一次，避免刷屏。 */
      iceErrorShown: false,
      /** AI 会议助手：录音、转写与纪要。 */
      recorder: null,
      recording: false,
      recordChunks: [],
      transcript: '',
      minutesList: [],
      minutes: null,
      assistantBusy: '',
      assistantError: '',
    }

    function guestPost (action: string, body: Record<string, unknown>): Promise<any> {
      return fetch(call.baseUrl + GUEST_PATH + '/' + action, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }).then(readGuest)
    }

    function guestGet (action: string, query: Record<string, string>): Promise<any> {
      var search = new URLSearchParams(query).toString()
      return fetch(call.baseUrl + GUEST_PATH + '/' + action + '?' + search).then(readGuest)
    }

    function readGuest (response: any): Promise<any> {
      return response.json().catch(function () { return null }).then(function (data: any) {
        if (!response.ok) {
          var error: any = new Error((data && data.error) || ('HTTP ' + response.status))
          error.code = data && data.code
          error.status = response.status
          throw error
        }
        return data
      })
    }

    /** 按 Peer 串行发送：并发请求不保证到达顺序，offer/answer/ice 乱序会让协商失败。 */
    function signal (toPeerId: string, kind: string, payload: unknown): void {
      if (!call.active) return
      var token = call.token
      var chain = call.signalQueues.get(toPeerId) || Promise.resolve()
      var next = chain.then(function () {
        // 队列可能跨越一次挂断：token 已更换说明这是上一次会话的旧信令，丢弃。
        if (!call.active || call.token !== token) return
        return guestPost('signal', { token: token, toPeerId: toPeerId, kind: kind, payload: payload }).catch(function (error) {
          if (error.status === 401) stopCall(t('meeting.endedByHost'))
        })
      })
      call.signalQueues.set(toPeerId, next)
    }

    function ensurePeer (peerId: string): any {
      var existing = call.pcs.get(peerId)
      if (existing) return existing
      var pc = new RTCPeerConnection({ iceServers: call.iceServers || [] })
      var audioSender = pc.addTransceiver('audio', { direction: 'sendrecv' }).sender
      var videoSender = pc.addTransceiver('video', { direction: 'sendrecv' }).sender
      var meta = { pc: pc, audioSender: audioSender, videoSender: videoSender, pendingIce: [] as any[] }
      call.pcs.set(peerId, meta)
      if (call.micTrack) audioSender.replaceTrack(call.micTrack).catch(function () {})
      var video = videoOut()
      if (video) videoSender.replaceTrack(video).catch(function () {})
      pc.ontrack = function (event: any) {
        var stream = call.streams.get(peerId)
        if (!stream) { stream = new MediaStream(); call.streams.set(peerId, stream) }
        stream.addTrack(event.track)
        render()
        attachStreams()
      }
      pc.onicecandidate = function (event: any) {
        if (event.candidate) signal(peerId, 'ice', { candidate: event.candidate })
      }
      pc.onconnectionstatechange = function () {
        if (pc.connectionState === 'connected') tune(pc)
        if (pc.connectionState === 'failed') {
          // 区分原因：成员已不在会议里 vs 网络不可达，提示才能指导下一步。
          call.status = call.participants.some(function (participant: any) { return participant.peerId === peerId })
            ? t('meeting.peerFailed')
            : t('meeting.peerGone')
          render()
        }
      }
      return meta
    }

    function offerTo (peerId: string): Promise<void> {
      var meta = ensurePeer(peerId)
      call.pendingSignal.set(peerId, Date.now())
      return meta.pc.createOffer().then(function (offer: any) {
        return meta.pc.setLocalDescription(offer)
      }).then(function () {
        signal(peerId, 'offer', { offer: meta.pc.localDescription })
      }).catch(function (error) { call.pendingSignal.delete(peerId); call.status = errorText(error); render() })
    }

    function tune (pc: any): void {
      var type = call.meeting && call.meeting.type
      call.pcs.forEach(function (meta: any) {
        if (meta.pc !== pc) return
        try {
          var params = meta.videoSender.getParameters()
          if (!params.encodings || !params.encodings.length) params.encodings = [{}]
          params.encodings[0].maxBitrate = type === 'screen' ? 1500000 : 600000
          meta.videoSender.setParameters(params).catch(function () {})
        } catch (error) { void error }
      })
    }

    /**
     * ICE 候选必须等 remoteDescription 设好后才能灌入；先到的候选排队，不丢弃。
     * 失败（例如远端 SDP 已过期）时提示一次并清空队列，避免一直堆积。
     */
    function addRemoteIce (meta: any, candidate: any): void {
      if (!candidate) return
      if (meta.pc.remoteDescription) {
        meta.pc.addIceCandidate(candidate).catch(function (error) { iceFailed(error) })
        return
      }
      meta.pendingIce.push(candidate)
    }

    function drainRemoteIce (meta: any): void {
      var queued = meta.pendingIce
      meta.pendingIce = []
      queued.forEach(function (candidate: any) {
        meta.pc.addIceCandidate(candidate).catch(function (error) { iceFailed(error) })
      })
    }

    /** 协商错误只提示一次：反复失败的候选不该刷屏，也不该让通话静默黑屏。 */
    function iceFailed (error: any): void {
      if (call.iceErrorShown) return
      call.iceErrorShown = true
      call.status = t('meeting.connectFailed', { reason: errorText(error) })
      render()
    }

    function handleMessage (message: any): void {
      if (!message || message.from === call.self.peerId) return
      var meta: any
      if (message.kind === 'offer') {
        meta = ensurePeer(message.from)
        meta.pc.setRemoteDescription(message.payload.offer).then(function () {
          drainRemoteIce(meta)
          return meta.pc.createAnswer()
        }).then(function (answer: any) {
          return meta.pc.setLocalDescription(answer)
        }).then(function () {
          signal(message.from, 'answer', { answer: meta.pc.localDescription })
        }).catch(function (error) { call.status = errorText(error); render() })
      } else if (message.kind === 'answer') {
        meta = call.pcs.get(message.from)
        call.pendingSignal.delete(message.from)
        if (meta) {
          meta.pc.setRemoteDescription(message.payload.answer).then(function () {
            drainRemoteIce(meta)
          }).catch(function (error) {
            call.pendingSignal.delete(message.from)
            call.status = t('meeting.connectFailed', { reason: errorText(error) })
            render()
          })
        }
      } else if (message.kind === 'ice') {
        meta = call.pcs.get(message.from)
        if (meta) addRemoteIce(meta, message.payload.candidate)
      } else if (message.kind === 'leave') {
        dropPeer(message.from)
        render()
      }
    }

    function dropPeer (peerId: string): void {
      var meta = call.pcs.get(peerId)
      if (meta) { try { meta.pc.close() } catch (error) { void error } }
      call.pcs.delete(peerId)
      call.streams.delete(peerId)
      call.signalQueues.delete(peerId)
      call.pendingSignal.delete(peerId)
    }

    function roomSignature (): string {
      return JSON.stringify([
        call.participants.map(function (participant: any) { return participant.peerId + ':' + participant.name }).sort(),
        call.sharer,
      ])
    }

    function pollTick (): void {
      if (!call.active || call.polling) return
      call.polling = true
      guestGet('poll', { token: call.token, after: String(call.after) }).then(function (result: any) {
        call.polling = false
        if (call.phase !== 'connected') { call.phase = 'connected'; call.startedAt = Date.now() }
        var previous = roomSignature()
        call.after = result.cursor
        call.participants = result.participants || []
        call.sharer = result.sharer || null
        if (result.meeting) call.meeting = result.meeting
        ;(result.messages || []).forEach(handleMessage)
        var names: Map<string, string> = new Map()
        call.participants.forEach(function (participant: any) {
          if (participant.peerId !== call.self.peerId) names.set(participant.peerId, participant.name)
        })
        var known: Map<string, string> = call.knownNames
        known.forEach(function (name: string, peerId: string) {
          if (!names.has(peerId)) toast(t('meeting.left', { name: name }), '')
        })
        names.forEach(function (name: string, peerId: string) {
          if (!known.has(peerId)) toast(t('meeting.joined', { name: name }), 'ok')
        })
        call.knownNames = names
        var present: Record<string, boolean> = {}
        call.participants.forEach(function (participant: any) { present[participant.peerId] = true })
        var knownPeers: string[] = []
        call.pcs.forEach(function (_meta: any, peerId: string) { knownPeers.push(peerId) })
        knownPeers.forEach(function (peerId) {
          if (!present[peerId]) dropPeer(peerId)
        })
        call.participants.forEach(function (participant: any) {
          if (participant.peerId === call.self.peerId) return
          if (!call.pcs.has(participant.peerId) && participant.seq < call.self.seq) void offerTo(participant.peerId)
        })
        // 发出 offer 后长时间没有 answer：多半是对方网络不通（NAT/防火墙），给出可行动提示。
        var now = Date.now()
        call.pendingSignal.forEach(function (sentAt: number, peerId: string) {
          if (now - sentAt > 20000 && call.pcs.has(peerId) && call.pcs.get(peerId).pc.signalingState === 'have-local-offer') {
            call.status = t('meeting.peerTimeout')
          }
        })
        if (roomSignature() !== previous) {
          render()
          attachStreams()
        }
      }).catch(function (error) {
        call.polling = false
        if (error.status === 401) {
          // 会议到期与会话失效给不同原因，用户才知道该找主持人还是重新入会。
          stopCall(error.code === 'meeting.expired' ? t('meeting.endedExpired') : t('meeting.endedByHost'))
        } else if (!call.status) {
          call.status = friendlyError(error)
          render()
        }
      })
    }

    function startCall (result: any, baseUrl: string, isOwner: boolean, name: string): void {
      if (!result || !result.token || !result.self) {
        toast(t('meeting.notReady'), 'error')
        return
      }
      stopCall(null)
      call.active = true
      call.phase = 'connecting'
      call.startedAt = 0
      call.pendingSignal.clear()
      call.iceErrorShown = false
      call.isOwner = isOwner
      call.token = result.token
      call.baseUrl = cleanHost(baseUrl)
      call.self = { ...result.self, name: result.self.name || name || t('meeting.me') }
      call.meeting = result.meeting
      call.participants = result.participants || []
      call.sharer = result.sharer || null
      call.iceServers = result.iceServers || []
      call.after = 0
      call.knownNames = new Map()
      call.participants.forEach(function (participant: any) {
        if (participant.peerId !== call.self.peerId) call.knownNames.set(participant.peerId, participant.name)
      })
      call.playing = false
      call.shareViaFile = false
      call.preview = null
      call.camOn = false
      call.sharing = false
      call.micOn = true
      call.status = ''
      M.room = { name: name }
      M.page = 'room'
      render()
      acquireMic().then(function () {
        call.participants.forEach(function (participant: any) {
          if (participant.peerId !== call.self.peerId && participant.seq < call.self.seq) void offerTo(participant.peerId)
        })
      })
      if (call.timer) clearInterval(call.timer)
      call.timer = setInterval(pollTick, 900)
      void pollTick()
    }

    function stopCall (message: string | null): void {
      if (call.timer) { clearInterval(call.timer); call.timer = null }
      if (call.elapsedTimer) { window.clearInterval(call.elapsedTimer); call.elapsedTimer = null }
      if (call.active) guestPost('leave', { token: call.token }).catch(function () {})
      call.pcs.forEach(function (meta: any) { try { meta.pc.close() } catch (error) { void error } })
      call.pcs.clear()
      call.streams.clear()
      call.signalQueues.clear()
      stopTrack('micTrack'); stopTrack('camTrack'); stopTrack('screenTrack')
      stopFile()
      call.fileVideoTrack = null
      call.fileAudioTrack = null
      call.preview = null
      call.active = false
      call.phase = 'idle'
      call.startedAt = 0
      call.pendingSignal.clear()
      call.iceErrorShown = false
      call.token = ''
      call.polling = false
      call.after = 0
      call.status = ''
      M.page = 'home'
      M.room = null
      loadState().catch(function () {})
      if (message) { M.error = message; toast(message, 'error'); render() }
    }

    function stopTrack (key: string): void {
      var track = call[key]
      if (track) { try { track.stop() } catch (error) { void error } }
      call[key] = null
    }

    /* ------------------------------------------------ 媒体采集 */

    function acquireMic (): Promise<void> {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        call.listenOnly = true
        call.micReady = true
        call.status = window.isSecureContext === false ? t('meeting.insecureContext') : t('meeting.mediaUnsupported')
        render()
        return Promise.resolve()
      }
      return navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(function (stream) {
        call.micTrack = stream.getAudioTracks()[0] || null
        call.listenOnly = !call.micTrack
        call.micReady = true
        syncSenders()
      }).catch(function () {
        call.listenOnly = true
        call.micReady = true
        call.status = t('meeting.micDenied')
        render()
        syncSenders()
      })
    }

    function videoOut (): MediaStreamTrack | null {
      var type = call.meeting && call.meeting.type
      if (type === 'video') {
        if (call.camOn && call.camTrack) return call.camTrack
        return call.playing ? call.fileVideoTrack : null
      }
      if (type === 'screen') {
        if (call.sharing) return call.screenTrack || (call.playing ? call.fileVideoTrack : null)
        return null
      }
      return null
    }

    function audioOut (): MediaStreamTrack | null {
      if (call.playing && call.fileAudioTrack) return call.fileAudioTrack
      return call.micOn ? call.micTrack : null
    }

    function syncSenders (): void {
      var audio = audioOut()
      var video = videoOut()
      call.pcs.forEach(function (meta: any) {
        meta.audioSender.replaceTrack(audio).catch(function () {})
        meta.videoSender.replaceTrack(video).catch(function () {})
      })
      render()
      attachStreams()
    }

    function toggleMic (): void {
      if (!call.micTrack) {
        acquireMic().then(function () {
          if (call.micTrack) syncSenders()
          else permissionHelp('mic')
        })
        return
      }
      call.micOn = !call.micOn
      syncSenders()
    }

    function toggleCamera (): void {
      if (call.camOn) {
        stopTrack('camTrack')
        call.camOn = false
        syncSenders()
        return
      }
      void requestCamera()
    }

    function requestCamera (): Promise<void> {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        toast(t('meeting.mediaUnsupported'), 'error')
        return Promise.resolve()
      }
      const constraints = { video: { width: 640, height: 360, frameRate: 24 }, audio: false }
      return navigator.mediaDevices.getUserMedia(constraints).then(function (stream) {
        stopTrack('camTrack')
        call.camTrack = stream.getVideoTracks()[0] || null
        call.camOn = Boolean(call.camTrack)
        syncSenders()
      }).catch(function (error) {
        var name = error && error.name
        if (name === 'NotAllowedError' || name === 'SecurityError') permissionHelp('camera')
        else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') toast(t('meeting.noCamera'), 'error')
        else toast(errorText(error), 'error')
      })
    }

    /** 权限被拒的恢复指引：告诉用户在哪里改，并允许原地重试。 */
    function permissionHelp (kind: 'mic' | 'camera'): void {
      showModal(kind === 'mic' ? t('meeting.micBlockedTitle') : t('meeting.camBlockedTitle'), h('div', null,
        h('p', null, kind === 'mic' ? t('meeting.micBlockedBody') : t('meeting.camBlockedBody')),
        h('ul', null,
          h('li', null, t('meeting.permStep1')),
          h('li', null, t('meeting.permStep2')),
          h('li', null, t('meeting.permStep3')))), [
        {
          label: t('meeting.retry'),
          kind: 'primary',
          onClick: function (close: () => void) {
            close()
            if (kind === 'mic') {
              acquireMic().then(function () {
                if (call.micTrack) syncSenders()
                else permissionHelp('mic')
              })
            } else {
              void requestCamera()
            }
          },
        },
        { label: t('common.cancel') },
      ])
    }

    function toggleShare (): void {
      if (call.sharing) {
        if (call.shareViaFile) stopFile()
        guestPost('share', { token: call.token, on: false }).catch(function () {})
        stopTrack('screenTrack')
        call.sharing = false
        syncSenders()
        return
      }
      if (call.playing) stopFile()
      guestPost('share', { token: call.token, on: true }).then(function () {
        if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia) throw new Error(t('meeting.mediaUnsupported'))
        return navigator.mediaDevices.getDisplayMedia({ video: { width: 1280, height: 720 }, audio: false })
      }).then(function (stream: any) {
        call.screenTrack = stream.getVideoTracks()[0] || null
        call.sharing = Boolean(call.screenTrack)
        if (call.screenTrack) {
          call.screenTrack.onended = function () {
            call.sharing = false
            stopTrack('screenTrack')
            guestPost('share', { token: call.token, on: false }).catch(function () {})
            syncSenders()
          }
        }
        syncSenders()
      }).catch(function (error) {
        if (error && error.code === 'meeting.share-busy') toast(t('meeting.shareBusy'), 'error')
        else toast(errorText(error), 'error')
      })
    }

    function playFile (event: any): void {
      var file = event.target && event.target.files && event.target.files[0]
      if (event.target) event.target.value = ''
      if (!file) return
      stopFile()
      var type = call.meeting && call.meeting.type
      if (type === 'screen') {
        // 投屏类型的视频画面要走共享位，先向主持人占位。
        if (call.sharing) { startPlayback(file); return }
        guestPost('share', { token: call.token, on: true }).then(function () {
          call.sharing = true
          call.shareViaFile = true
          startPlayback(file)
        }).catch(function (error) {
          if (error && error.code === 'meeting.share-busy') toast(t('meeting.shareBusy'), 'error')
          else toast(errorText(error), 'error')
        })
        return
      }
      startPlayback(file)
    }

    function startPlayback (file: File): void {
      var element = document.createElement('video')
      if (!(element as any).captureStream && !(element as any).mozCaptureStream) {
        toast(t('meeting.captureUnsupported'), 'error')
        return
      }
      element.src = URL.createObjectURL(file)
      element.loop = false
      element.volume = 0
      element.style.display = 'none'
      document.body.appendChild(element)
      element.onended = function () {
        stopFile()
        syncSenders()
      }
      void element.play().then(function () {
        var stream: any = (element as any).captureStream
          ? (element as any).captureStream()
          : (element as any).mozCaptureStream ? (element as any).mozCaptureStream() : null
        if (!stream) throw new Error(t('meeting.captureUnsupported'))
        call.fileEl = element
        call.fileName = file.name
        call.fileVideoTrack = stream.getVideoTracks()[0] || null
        call.fileAudioTrack = stream.getAudioTracks()[0] || null
        if (!call.fileVideoTrack && !call.fileAudioTrack) throw new Error(t('meeting.captureUnsupported'))
        call.playing = true
        syncSenders()
      }).catch(function (error) {
        var name = error && error.name
        if (name === 'NotAllowedError') {
          // 自动播放被拦：需要一次真实点击再播放。
          showModal(t('meeting.playFile'), h('p', null, t('meeting.playBlocked')), [
            { label: t('meeting.playFile'), kind: 'primary', onClick: function (close: () => void) { close(); startPlayback(file) } },
            { label: t('common.cancel'), onClick: function (close: () => void) { close(); stopFile() } },
          ])
          return
        }
        toast(errorText(error), 'error')
        stopFile()
        syncSenders()
      })
    }

    function stopFile (): void {
      call.playing = false
      call.fileName = ''
      if (call.fileEl) {
        try { call.fileEl.pause() } catch (error) { void error }
        if (call.fileEl.src) URL.revokeObjectURL(call.fileEl.src)
        call.fileEl.remove()
        call.fileEl = null
      }
      call.fileVideoTrack = null
      call.fileAudioTrack = null
      if (call.shareViaFile) {
        call.shareViaFile = false
        call.sharing = false
        if (call.active) guestPost('share', { token: call.token, on: false }).catch(function () {})
      }
    }

    /* ------------------------------------------------ 会议室视图 */

    function attachStreams (): void {
      Array.prototype.forEach.call(document.querySelectorAll('[data-meeting-video]'), function (video: any) {
        var peerId = video.getAttribute('data-meeting-video')
        var stream = peerId === 'self' ? selfPreviewStream() : call.streams.get(peerId)
        if (stream && video.srcObject !== stream) {
          video.srcObject = stream
          var played = video.play()
          if (played && played.catch) {
            played.catch(function () {
              if (!call.needTap) { call.needTap = true; render() }
            })
          }
        }
      })
    }

    function resumeAudio (): void {
      call.needTap = false
      Array.prototype.forEach.call(document.querySelectorAll('[data-meeting-video]'), function (video: any) {
        var played = video.play()
        if (played && played.catch) played.catch(function () {})
      })
      render()
    }

    function selfPreviewStream (): MediaStream | null {
      if (!call.preview) call.preview = new MediaStream()
      var video = videoOut()
      var current = call.preview.getVideoTracks()[0] || null
      if (video) {
        if (current !== video) {
          if (current) call.preview.removeTrack(current)
          call.preview.addTrack(video)
        }
      } else if (current) {
        call.preview.removeTrack(current)
      }
      return call.preview.getVideoTracks().length ? call.preview : null
    }

    function remoteHasVideo (peerId: string): boolean {
      var stream = call.streams.get(peerId)
      return Boolean(stream && stream.getVideoTracks().length)
    }

    function tile (peerId: string, name: string, self: boolean, sharing: boolean, hasVideo: boolean, mirror: boolean) {
      var media = hasVideo
        ? h('video', { autoplay: '', playsinline: '', class: mirror ? 'mirror' : '', 'data-meeting-video': peerId })
        : h('div', { class: 'meeting-avatar', 'aria-hidden': 'true' }, (name || '?').slice(0, 1))
      return h('div', { class: 'meeting-tile' + (sharing ? ' sharing' : '') },
        media,
        h('div', { class: 'meeting-tile-name' }, name + (self ? ' · ' + t('meeting.me') : '') + (sharing ? ' · ' + t('meeting.sharing') : '')))
    }

    /** 通话时长 mm:ss；未入会时显示「连接中」。 */
    function elapsedLabel (): string {
      if (call.phase !== 'connected' || !call.startedAt) return t('meeting.connecting')
      var total = Math.max(0, Math.floor((Date.now() - call.startedAt) / 1000))
      var minutes = Math.floor(total / 60)
      var seconds = total % 60
      return (minutes < 10 ? '0' : '') + minutes + ':' + (seconds < 10 ? '0' : '') + seconds
    }

    /* ------------------------------------------------ AI 会议助手 */

    /** 本机录音（参会者各自的麦克风与扬声器混音在浏览器端难以统一采集，这里录自己的声音）。 */
    function toggleRecording (): void {
      if (call.recording) { stopRecording(); return }
      var MediaRecorderCtor = (window as any).MediaRecorder
      if (!MediaRecorderCtor || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        call.assistantError = t('meeting.assistantUnsupported')
        render()
        return
      }
      navigator.mediaDevices.getUserMedia({ audio: true, video: false }).then(function (stream: MediaStream) {
        call.recordChunks = []
        var recorder = new MediaRecorderCtor(stream)
        recorder.ondataavailable = function (event: any) {
          if (event.data && event.data.size > 0) call.recordChunks.push(event.data)
        }
        recorder.onstop = function () {
          stream.getTracks().forEach(function (track: MediaStreamTrack) { try { track.stop() } catch (error) { void error } })
          call.recording = false
          call.recorder = null
          transcribeRecording()
        }
        recorder.start()
        call.recorder = recorder
        call.recording = true
        call.assistantError = ''
        render()
      }).catch(function () {
        call.assistantError = t('meeting.micDenied')
        render()
      })
    }

    function stopRecording (): void {
      if (call.recorder && call.recorder.state !== 'inactive') call.recorder.stop()
    }

    /** 录音转写：复用宿主接口能力插件的语音识别（/audio/transcriptions），不另建通道。 */
    function transcribeRecording (): void {
      var blob = new Blob(call.recordChunks, { type: (call.recordChunks[0] && call.recordChunks[0].type) || 'audio/webm' })
      call.recordChunks = []
      if (!blob.size) { call.assistantError = t('meeting.recordEmpty'); render(); return }
      call.assistantBusy = 'transcribe'
      call.assistantError = ''
      render()
      var reader = new FileReader()
      reader.onload = function () {
        var dataUrl = String(reader.result || '')
        var audio = dataUrl.slice(dataUrl.indexOf(',') + 1)
        kit.api('media/transcribe', { audio: audio, filename: 'meeting-recording.webm' }).then(function (result: any) {
          call.assistantBusy = ''
          var text = result && typeof result.text === 'string' ? result.text : ''
          if (!text) { call.assistantError = t('meeting.transcribeEmpty'); render(); return }
          // 多次录音累积成一份转写，便于整场会议生成纪要。
          call.transcript = (call.transcript ? call.transcript + '\n\n' : '') + text
          render()
        }).catch(function (error) {
          call.assistantBusy = ''
          call.assistantError = errorText(error)
          render()
        })
      }
      reader.onerror = function () {
        call.assistantBusy = ''
        call.assistantError = t('meeting.recordEmpty')
        render()
      }
      reader.readAsDataURL(blob)
    }

    function readAssistant (response: any): Promise<any> {
      var type = response.headers && response.headers.get ? response.headers.get('content-type') || '' : ''
      return (type.indexOf('json') >= 0 ? response.json() : response.text().then(function (text: string) { return { text: text } }))
        .catch(function () { return null })
        .then(function (data: any) {
          if (!response.ok) {
            var error: any = new Error((data && (data.error || data.error_message)) || ('HTTP ' + response.status))
            error.code = data && data.code
            error.status = response.status
            throw error
          }
          return data
        })
    }

    function loadMinutes (): void {
      kit.apiGet('minutes').then(function (list: any) {
        call.minutesList = list || []
        render()
      }).catch(function (error) { call.assistantError = errorText(error); render() })
    }

    function generateMinutes (): void {
      if (!call.transcript.trim()) { call.assistantError = t('meeting.transcriptRequired'); render(); return }
      call.assistantBusy = 'minutes'
      call.assistantError = ''
      render()
      kit.api('minutes/generate', {
        transcript: call.transcript,
        title: call.meeting ? call.meeting.title : '',
        type: call.meeting ? call.meeting.type : '',
        meetingId: call.meeting ? call.meeting.id : '',
      }).then(function (minutes: any) {
        call.assistantBusy = ''
        call.minutes = minutes
        loadMinutes()
        render()
      }).catch(function (error) {
        call.assistantBusy = ''
        call.assistantError = errorText(error)
        render()
      })
    }

    /** Word 导出：POST 取回字节，再用浏览器下载保存为 .docx（与 kit.api 同源）。 */
    function exportMinutes (id: string): void {
      fetch('/api/intelligent-work/minutes/export', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: id }),
      }).then(function (response: any) {
        if (!response.ok) return readAssistant(response).then(function () { return null })
        var match = (response.headers.get('content-disposition') || '').match(/filename\*=UTF-8''([^;]+)/i)
        var filename = match ? decodeURIComponent(match[1]) : '会议纪要.docx'
        return response.blob().then(function (blob: Blob) {
          var url = URL.createObjectURL(blob)
          var link = document.createElement('a')
          link.href = url
          link.download = filename
          document.body.appendChild(link)
          link.click()
          link.remove()
          window.setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
          toast(t('meeting.exported'), 'ok')
        })
      }).catch(function (error) { toast(errorText(error), 'error') })
    }

    function openMinutes (id: string): void {
      kit.apiGet('minutes/get', { id: id }).then(function (minutes: any) {
        call.minutes = minutes
        render()
      }).catch(function (error) { call.assistantError = errorText(error); render() })
    }

    function removeMinutes (id: string): void {
      kit.api('minutes/remove', { id: id }).then(function () {
        if (call.minutes && call.minutes.id === id) call.minutes = null
        loadMinutes()
      }).catch(function (error) { call.assistantError = errorText(error); render() })
    }

    function assistantSection () {
      var busy = call.assistantBusy
      return h('div', { class: 'panel meeting-assistant' },
        h('h4', null, t('meeting.assistantTitle')),
        h('p', { class: 'muted' }, t('meeting.assistantHint')),
        h('div', { class: 'actions' },
          h('button', { class: 'btn' + (call.recording ? ' danger' : ''), disabled: busy !== '', onclick: safe(toggleRecording) },
            call.recording ? t('meeting.stopRecord') : t('meeting.startRecord')),
          h('button', { class: 'btn primary', disabled: busy !== '' || !call.transcript.trim(), onclick: safe(generateMinutes) },
            busy === 'minutes' ? t('meeting.generating') : t('meeting.generateMinutes')),
          h('button', { class: 'btn', disabled: busy !== '', onclick: safe(loadMinutes) }, t('meeting.minutesList'))),
        busy === 'transcribe' ? h('p', { class: 'muted' }, t('meeting.transcribing')) : null,
        call.assistantError ? h('div', { class: 'notice error' }, call.assistantError) : null,
        h('label', { class: 'field' }, h('span', null, t('meeting.transcriptLabel')),
          h('textarea', {
            rows: 4,
            value: call.transcript,
            placeholder: t('meeting.transcriptPlaceholder'),
            oninput: function (event: any) { call.transcript = event.target.value },
          })),
        call.minutes
          ? h('div', { class: 'meeting-minutes' },
            h('h5', null, call.minutes.title),
            h('pre', { class: 'meeting-minutes-body' }, call.minutes.markdown),
            h('div', { class: 'actions' },
              h('button', { class: 'btn primary', onclick: function () { exportMinutes(call.minutes.id) } }, t('meeting.exportWord')),
              h('button', { class: 'btn small', onclick: function () { removeMinutes(call.minutes.id) } }, t('meeting.removeMinutes'))))
          : null,
        call.minutesList.length
          ? h('div', { class: 'meeting-minutes-list' }, call.minutesList.map(function (item: any) {
            return h('div', { class: 'meeting-member' },
              h('span', null, item.title),
              h('code', { class: 'muted' }, String(item.createdAt).slice(-8)),
              h('button', { class: 'btn small', onclick: function () { openMinutes(item.id) } }, t('meeting.open')),
              h('button', { class: 'btn small', onclick: function () { exportMinutes(item.id) } }, t('meeting.exportWord')))
          }))
          : null)
    }

    function roomView () {
      var type = call.meeting && call.meeting.type
      var others = call.participants.filter(function (participant: any) { return participant.peerId !== call.self.peerId })
      var sharerName = ''
      call.participants.forEach(function (participant: any) {
        if (participant.peerId === call.sharer) sharerName = participant.name
      })
      var selfEntry = {
        peerId: 'self',
        name: call.self.name,
        self: true,
        sharing: type === 'screen' && call.sharing,
        hasVideo: Boolean(videoOut()),
        mirror: type === 'video' && call.camOn,
      }
      var entries = [selfEntry].concat(others.map(function (participant: any) {
        return {
          peerId: participant.peerId,
          name: participant.name,
          self: false,
          sharing: call.sharer === participant.peerId,
          hasVideo: remoteHasVideo(participant.peerId),
          mirror: false,
        }
      }))
      // 投屏画面占满整行，排在最前面。
      entries.sort(function (a: any, b: any) { return (b.sharing ? 1 : 0) - (a.sharing ? 1 : 0) })
      var micLabel = call.micTrack && call.micOn ? t('meeting.micOn') : t('meeting.micOff')
      return h('div', { class: 'page' },
        h('section', { class: 'hero meeting-room-hero' },
          h('h2', null, call.meeting ? call.meeting.title : t('meeting.title')),
          h('div', { class: 'meta' },
            h('span', { class: 'pill' }, typeLabel(type)),
            h('span', { class: 'pill', 'data-meeting-elapsed': '1' }, elapsedLabel()),
            h('span', { class: 'pill' }, t('meeting.people', { count: call.participants.length }) + '/' + (call.meeting ? call.meeting.capacity : '')),
            call.listenOnly && call.micReady ? h('span', { class: 'pill' }, t('meeting.listenOnly')) : null,
            sharerName ? h('span', { class: 'pill' }, t('meeting.sharingBy', { name: sharerName })) : null,
            call.playing && call.fileName ? h('span', { class: 'pill' }, t('meeting.playingFile', { name: call.fileName })) : null)),
        call.status ? h('div', { class: 'notice' }, call.status) : null,
        call.needTap
          ? h('div', { class: 'notice warn' }, h('span', null, t('meeting.tapToPlay') + ' '),
            h('button', { class: 'btn small', onclick: resumeAudio }, t('meeting.enableSound')))
          : null,
        h('div', { class: 'meeting-grid' }, entries.map(function (entry: any) {
          return tile(entry.peerId, entry.name, entry.self, entry.sharing, entry.hasVideo, entry.mirror)
        })),
        call.isOwner && call.participants.length <= 1
          ? h('p', { class: 'muted' }, t('meeting.waiting'))
          : null,
        h('div', { class: 'meeting-controls' },
          h('button', { class: 'btn' + (call.micTrack && call.micOn ? ' primary' : ''), onclick: safe(toggleMic) }, micLabel),
          type === 'video' ? h('button', { class: 'btn' + (call.camOn ? ' primary' : ''), onclick: safe(toggleCamera) }, call.camOn ? t('meeting.camOn') : t('meeting.camOff')) : null,
          type === 'screen' ? h('button', { class: 'btn' + (call.sharing ? ' primary' : ''), onclick: safe(toggleShare) }, call.sharing ? t('meeting.stopShare') : t('meeting.share')) : null,
          call.playing
            ? h('button', { class: 'btn', onclick: safe(function () { stopFile(); syncSenders() }) }, t('meeting.stopFile'))
            : null,
          // 原生 label 触发的文件选择最稳：不依赖对隐藏 input 的编程点击。
          call.playing
            ? null
            : h('label', { class: 'btn' },
              h('input', { id: 'meeting-file', type: 'file', style: 'display:none', onchange: safe(playFile) }),
              t('meeting.playFile')),
          call.isOwner ? h('button', { class: 'btn', onclick: safe(inviteInRoom) }, t('meeting.invite')) : null,
          h('button', { class: 'btn danger', onclick: safe(function () { stopCall(null) }) }, t('meeting.leave')),
          call.isOwner ? h('button', { class: 'btn danger', onclick: safe(endMeeting) }, t('meeting.end')) : null),
        assistantSection(),
        h('h4', null, t('meeting.membersTitle')),
        h('div', { class: 'meeting-members' }, call.participants.map(function (participant: any) {
          var isSharer = call.sharer === participant.peerId
          return h('div', { class: 'meeting-member' },
            h('span', null, participant.name + (participant.peerId === call.self.peerId ? ' · ' + t('meeting.me') : '')),
            isSharer ? h('span', { class: 'pill' }, t('meeting.sharing')) : null,
            h('code', { class: 'muted' }, participant.peerId.slice(0, 10)),
            call.isOwner && participant.peerId !== call.self.peerId
              ? h('button', { class: 'btn small', onclick: function () { kick(participant.peerId) } }, t('meeting.kick'))
              : null)
        })))
    }

    /**
     * 只刷新通话时长标签，不重绘整页：全量 render 会重建 video 元素、打断正在播放的音视频。
     */
    function refreshElapsed (): void {
      if (!call.active || call.phase !== 'connected') return
      Array.prototype.forEach.call(document.querySelectorAll('[data-meeting-elapsed]'), function (node: any) {
        node.textContent = elapsedLabel()
      })
    }

    function attachAfterRender (): void {
      window.setTimeout(attachStreams, 0)
    }

    /* ------------------------------------------------ 入会动作 */

    function enterRoom (): void {
      if (!M.state || !M.state.meeting) return
      M.busy = true
      render()
      kit.api('meeting/join-self', { name: M.guest.name }).then(function (result) {
        M.busy = false
        // 主持人自己用当前面板来源访问本机服务，避免 baseUrl 是绑定地址而非可达地址。
        startCall(result, window.location.origin, true, M.guest.name)
      }).catch(function (error) {
        M.busy = false
        M.error = errorText(error)
        render()
      })
    }

    function joinAsGuest (): void {
      var host = cleanHost(M.guest.host)
      var meetingId = String(M.guest.meetingId || '').trim()
      var code = normalizeCode(M.guest.code)
      if (host && !/^https?:\/\//.test(host)) { M.error = t('meeting.hostInvalid'); render(); return }
      if (!meetingId || !code) { M.error = t('meeting.codeRequired'); render(); return }
      M.busy = true
      M.error = ''
      var nonce = randomNonce()
      // 未填地址时先向 P2P 网络解析主持人地址：只凭会议号 + 邀请码即可入会。
      var resolveHost = host
        ? Promise.resolve(host)
        : kit.api('meeting/resolve', { meetingId: meetingId, code: code }).then(function (address: any) {
          return cleanHost(address && address.endpoint)
        })
      resolveHost.then(function (resolved: string) {
        if (!/^https?:\/\//.test(resolved)) throw new Error(t('meeting.hostInvalid'))
        host = resolved
        return kit.api('meeting/sign', { meetingId: meetingId, code: code, nonce: nonce })
      }).then(function (signed: any) {
        return fetch(host + GUEST_PATH + '/join', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            meetingId: meetingId,
            code: code,
            peerId: signed.peerId,
            publicKey: signed.publicKey,
            nonce: nonce,
            signature: signed.signature,
            name: M.guest.name,
          }),
        }).then(readGuest)
      }).then(function (result: any) {
        M.busy = false
        store('awbotdsh.meeting.host', host)
        M.guest.host = host
        startCall(result, host, false, M.guest.name)
      }).catch(function (error) {
        M.busy = false
        M.error = friendlyError(error)
        render()
      })
    }

    function go (page: string): void {
      if (page === 'home') {
        M.page = 'home'
        M.error = ''
        render()
        loadState()
      }
    }

    function page () {
      if (M.page === 'room' && call.active) {
        // 时长标签每秒就地刷新；不触发整页重绘，避免打断音视频。
        if (call.elapsedTimer) window.clearInterval(call.elapsedTimer)
        call.elapsedTimer = window.setInterval(refreshElapsed, 1000)
        attachAfterRender()
        return roomView()
      }
      if (call.elapsedTimer) { window.clearInterval(call.elapsedTimer); call.elapsedTimer = null }
      return home()
    }

    function back (): boolean {
      if (M.page === 'room' && call.active) {
        stopCall(null)
        return true
      }
      return false
    }

    var exportApi = { go: go, page: page, back: back, home: home }
    return exportApi
  }

  ;(window as any).AwbotdshInsightMeetingViews = { install: install }
})()
