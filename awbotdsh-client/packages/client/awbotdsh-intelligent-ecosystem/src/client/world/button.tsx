import { createElement as h, type ComponentProps } from 'react'
import { Button as PrimitiveButton } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './button.module.css'

type Props = ComponentProps<typeof PrimitiveButton>

/**
 * 小世界统一按钮：除主按钮外都给一层可见底色，避免「新建私聊」「取消」
 * 这类默认透明按钮在深色工作区里看不出来；同时保留原有尺寸与语义。
 */
export function Button({ variant, className, ...rest }: Props) {
  const mapped = variant === undefined || variant === 'ghost' ? 'outline' : variant
  const solid = mapped !== 'primary'
  return h(PrimitiveButton, {
    variant: mapped,
    ...(solid ? { className: `${css.solid} ${className ?? ''}` } : className ? { className } : {}),
    ...rest,
  })
}
