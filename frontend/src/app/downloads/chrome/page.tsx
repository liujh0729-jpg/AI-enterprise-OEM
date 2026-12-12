import { DownloadPage } from "@/components/download-page";

/** Chrome 插件下载页：下载地址由平台管理员在「站点设置」维护。 */
export default function ChromeDownloadPage() {
  return <DownloadPage kind="chrome" />;
}
