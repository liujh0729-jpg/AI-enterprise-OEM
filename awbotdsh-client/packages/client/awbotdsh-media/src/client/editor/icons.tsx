import type { ReactNode } from 'react'
import type { ToolId } from './types.js'

function Svg({ children, size = 18 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  )
}

export function ToolIcon({ tool }: { tool: ToolId }) {
  switch (tool) {
    case 'move':
      return <Svg><path d="M12 3v18M3 12h18" /><path d="m9 6 3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3" /></Svg>
    case 'marquee':
      return <Svg><rect x="4" y="5" width="16" height="14" rx="1" strokeDasharray="3 3" /></Svg>
    case 'lasso':
      return <Svg><path d="M5 15c-1.4-1-2-2.4-2-4 0-4 4-7 9-7s9 3 9 7-3 6-7 6c-3 0-5-1-6-2" /><path d="M8 16c1 2 1 4-1 5" /></Svg>
    case 'wand':
      return <Svg><path d="m4 20 10-10" /><path d="M15 4v3M19 8h-3M17 3l1.5 1.5M18.5 11.5 20 13M10 3v2M11 4H9" /></Svg>
    case 'crop':
      return <Svg><path d="M7 3v14h14" /><path d="M3 7h14v14" /></Svg>
    case 'brush':
      return <Svg><path d="m14 4 6 6-8 8H6v-6z" /><path d="m13 5 6 6" /><path d="M6 18c0 2-1 3-3 3 2-1 2-2 3-3z" /></Svg>
    case 'eraser':
      return <Svg><path d="m4 15 7-7 6 6-5 5H6z" /><path d="m10 9 5-5 6 6-5 5" /></Svg>
    case 'clone':
      return <Svg><path d="M9 4h6v4H9z" /><path d="M7 8h10v10H7z" /><path d="M10 12h4M10 15h4" /></Svg>
    case 'blur':
      return <Svg><circle cx="12" cy="12" r="9" opacity=".25" /><circle cx="12" cy="12" r="6" opacity=".5" /><circle cx="12" cy="12" r="3" opacity=".85" /></Svg>
    case 'heal':
      return <Svg><path d="m5 14 9-9 5 5-9 9H5z" /><path d="m9 10 5 5" /><path d="M12 5v3M10.5 6.5h3" /></Svg>
    case 'gradient':
      return <Svg><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 16 20 4" strokeOpacity=".55" /><path d="M4 20 20 8" strokeOpacity=".3" /></Svg>
    case 'shape':
      return <Svg><rect x="4" y="5" width="16" height="14" rx="2" /><path d="M8 15h8" /></Svg>
    case 'pen':
      return <Svg><path d="m5 19 3-8 8-8 5 5-8 8z" /><path d="m8 11 5 5" /><circle cx="12" cy="12" r="1" /><path d="M5 19h3" /></Svg>
    case 'text':
      return <Svg><path d="M5 6h14M12 6v13M9 19h6" /></Svg>
    case 'eyedropper':
      return <Svg><path d="m14 4 6 6-2 2-6-6z" /><path d="m12 6 6 6-7 7H5v-6z" /></Svg>
    case 'hand':
      return <Svg><path d="M7 12V6a1.5 1.5 0 0 1 3 0v5" /><path d="M10 11V5a1.5 1.5 0 0 1 3 0v6" /><path d="M13 11V7a1.5 1.5 0 0 1 3 0v6" /><path d="M16 11V9a1.5 1.5 0 0 1 3 0v6c0 4-2 6-6 6h-2c-2 0-3-1-4-3l-2-4a1.5 1.5 0 0 1 2.5-1.7L9 15" /></Svg>
    case 'zoom':
      return <Svg><circle cx="10.5" cy="10.5" r="6.5" /><path d="m15.5 15.5 4.5 4.5" /></Svg>
    default:
      return <Svg><circle cx="12" cy="12" r="8" /></Svg>
  }
}
