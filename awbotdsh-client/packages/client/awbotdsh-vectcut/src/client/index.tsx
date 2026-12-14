/**
 * VectCut 客户端半边：「目录设置」里的一行。
 *
 * VectCut 的存储根是本插件 Config 的 `root`（volatile），这一行通过共享的
 * 配置表单服务读写同一字段，不另存值；目录选择走工作区的系统选择器。
 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { DirectoryRow, type DirectoryRowLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { en, NS, zh } from './locales.js'

export const inject = ['slots', 'locale', 'configForms', 'uiWorkspace']

const SLOT_ID = 'awbotdsh-vectcut'

interface DirectoryInjected {
  labels: DirectoryRowLabels
  read: () => Promise<string>
  write: (path: string) => Promise<void>
  pick: () => Promise<string | null>
}

type DirectoryProps = PropsLocale<typeof NS> & DirectoryInjected

function DirectoryView({ labels, read, write, pick }: DirectoryProps) {
  return <DirectoryRow labels={labels} read={read} write={write} pick={pick} />
}

export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'awbotdsh-vectcut: dictionaries')
  const t = ctx.locale.bind(NS)
  const form = ctx.configForms.get<{ root?: string }>('awbotdsh-vectcut')
  ctx.slots.inject('settings.app.directories', () => ctx.slots.register({
    name: 'settings.app.directories',
    id: SLOT_ID,
    order: 2,
    locale: NS,
    inject: (): DirectoryInjected => ({
      labels: {
        label: t('directoryRow.label'),
        placeholder: t('directoryRow.default'),
        save: t('directoryRow.save'),
        reset: t('directoryRow.reset'),
        saved: t('directoryRow.saved'),
        failed: t('directoryRow.failed'),
        browse: t('directoryRow.browse'),
      },
      read: () => Promise.resolve(form.getSnapshot().value?.root ?? ''),
      write: async (path: string) => { if (!await form.set('root', path)) throw new Error(t('directoryRow.failed')) },
      pick: () => ctx.uiWorkspace.pickDirectory(),
    }),
  }, DirectoryView))
}
