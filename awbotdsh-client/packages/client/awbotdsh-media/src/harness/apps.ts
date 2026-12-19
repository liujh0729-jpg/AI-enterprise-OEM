/**
 * 可被 Agent 操作的桌面软件清单：每个应用一行声明，供能力发现与适配器路由使用。
 *
 * 只收我们有真实操作路径的应用：有官方 CLI/HTTP 接口，或有稳定的项目文件格式。
 * 没有可靠接口的（纯 GUI、无脚本能力）不登记，避免承诺做不到的事。
 */
import type { AppDescriptor } from './discovery.js'

export const DESKTOP_APPS: readonly AppDescriptor[] = [
  {
    id: 'comfyui',
    title: 'ComfyUI',
    summary: '节点式图像/视频生成工作流：提交工作流、查询队列与历史、读取产物。',
    http: { origin: 'http://127.0.0.1:8188', path: '/system_stats' },
    installHint: '启动本机 ComfyUI（默认 http://127.0.0.1:8188）；未安装时到 comfy.org 下载。',
    group: 'creation',
  },
  {
    id: 'obs-studio',
    title: 'OBS Studio',
    summary: '场景集合（场景、来源、滤镜、转场）的读取与修改；不要求 OBS 运行。',
    // 场景集合是 %APPDATA%/obs-studio/basic/scenes/*.json 这样的纯 JSON 文件，
    // 由文件适配器操作；这里只声明它属于可发现的应用。
    installHint: '安装 OBS Studio（obsproject.com）；场景集合保存在用户配置目录。',
    group: 'creation',
  },
  {
    id: 'blender',
    title: 'Blender',
    summary: '后台模式生成与渲染 3D 场景（blender --background --python）。',
    executable: 'blender',
    installHint: '安装 Blender（blender.org），或到「应用设置 → 环境监测」配置路径。',
    group: 'creation',
  },
  {
    id: 'ffmpeg',
    title: 'FFmpeg',
    summary: '音视频转码、剪辑、抽帧与测量（多数媒体工具的后端）。',
    executable: 'ffmpeg',
    installHint: '到「应用设置 → 环境监测」一键安装 FFmpeg（含 ffprobe）。',
    group: 'editing',
  },
  {
    id: 'ffprobe',
    title: 'FFprobe',
    summary: '读取媒体时长、分辨率与编码信息；字幕对齐、裁剪与画质体检都依赖它。',
    executable: 'ffprobe',
    installHint: '随 FFmpeg 一起安装；缺它时到「应用设置 → 环境监测」修复 FFmpeg。',
    group: 'editing',
  },
  {
    id: 'libreoffice',
    title: 'LibreOffice',
    summary: '无界面文档转换与导出（--headless --convert-to）。',
    executable: 'libreoffice',
    installHint: '安装 LibreOffice（libreoffice.org）。',
    group: 'office',
  },
]
