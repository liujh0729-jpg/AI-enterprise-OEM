"use client";

import { useEffect, useState } from "react";
import type { PlatformCapabilities } from "@enterprise/contracts";
import { pointsAccessApi } from "@/api/points-access";

let cached: PlatformCapabilities | null = null;
let inflight: Promise<PlatformCapabilities | null> | null = null;

function loadCapabilities() {
  if (!inflight) {
    inflight = pointsAccessApi
      .capabilities()
      .then((value) => {
        if (!value) return null;
        cached = value;
        return value;
      })
      .finally(() => {
        inflight = null;
      });
  }
  return inflight;
}

/** 全站统一能力状态：AIPDD 总开关、绑定状态、模型与余额可见性。 */
export function useCapabilities() {
  const [value, setValue] = useState<PlatformCapabilities | null>(cached);
  useEffect(() => {
    let alive = true;
    const refresh = () => {
      void loadCapabilities()
        .then((next) => {
          if (alive && next) setValue(next);
        })
        .catch(() => undefined);
    };
    refresh();
    window.addEventListener("access-setup:changed", refresh);
    return () => {
      alive = false;
      window.removeEventListener("access-setup:changed", refresh);
    };
  }, []);
  return value;
}

/** AIPDD 总开关明确关闭；加载中或读取失败时保持原界面，避免误伤本地能力。 */
export function aipddDisabled(
  capabilities: PlatformCapabilities | null,
): boolean {
  return capabilities?.aipdd.enabled === false;
}

/** 平台管理员是否关闭了「用户自行配置模型」：加载中或读取失败时保持允许，避免误隐藏。 */
export function modelConfigDisabled(
  capabilities: PlatformCapabilities | null,
): boolean {
  return capabilities?.allowUserModelConfig === false;
}

export function aipddFeatureEnabled(
  capabilities: PlatformCapabilities | null,
  feature?:
    | "social"
    | "business"
    | "marketplace"
    | "matching"
    | "computeVisible"
    | "awcoinVisible",
): boolean {
  if (capabilities?.aipdd.enabled === false) return false;
  if (!feature) return true;
  return capabilities?.aipdd[feature] === true;
}