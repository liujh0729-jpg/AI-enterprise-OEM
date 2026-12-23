"use client";

import { useEffect, useState } from "react";

/** 系统深色偏好媒体查询；CSS 与 ConfigProvider 共用同一口径。 */
export const DARK_MODE_MEDIA_QUERY = "(prefers-color-scheme: dark)";

/**
 * 跟随系统深色模式：首帧固定返回 false（与服务端 SSR 输出一致，避免水合不一致），
 * 挂载后再读取 matchMedia 并监听系统外观切换；不支持 matchMedia 的环境保持浅色。
 */
export function usePrefersDark(): boolean {
  const [dark, setDark] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const query = window.matchMedia(DARK_MODE_MEDIA_QUERY);
    const sync = () => setDark(query.matches);
    sync();
    query.addEventListener("change", sync);
    return () => query.removeEventListener("change", sync);
  }, []);

  return dark;
}