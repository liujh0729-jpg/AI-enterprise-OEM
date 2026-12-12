import { App } from "antd";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MailAccountsTab } from "./accounts-tab";

vi.mock("@/api/mail", () => ({ mailApi: {} }));

function renderTab() {
  return render(
    <App>
      <MailAccountsTab
        accounts={[]}
        loading={false}
        error=""
        reload={async () => {}}
      />
    </App>,
  );
}

/** 服务商下拉是弹窗里唯一的可搜索 Select（带 aria-haspopup=listbox）。 */
function providerSelect() {
  const combos = screen
    .getAllByRole("combobox")
    .filter((node) => node.closest(".ant-select") !== null);
  if (!combos.length) throw new Error("找不到服务商下拉");
  return combos[0];
}

/** 下拉是虚拟滚动，jsdom 里不能保证选项渲染出来；用可搜索 Select 的输入+回车选择。 */
async function chooseOption(text: string) {
  const input = providerSelect() as HTMLInputElement;
  fireEvent.change(input, { target: { value: text } });
  await new Promise((resolve) => setTimeout(resolve, 50));
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13 });
  await new Promise((resolve) => setTimeout(resolve, 50));
}

/** 选中服务商预设后，收/发信主机、端口、加密与文件夹应一次带出。 */
describe("MailAccountsTab 服务商预设", () => {
  it("选阿里云企业邮后带出收发信参数", async () => {
    renderTab();
    fireEvent.click(screen.getByText("添加邮箱"));
    fireEvent.mouseDown(providerSelect());
    await chooseOption("阿里云企业邮箱");

    expect(
      screen.getByDisplayValue("imap.qiye.aliyun.com"),
    ).not.toBeNull();
    expect(
      screen.getByDisplayValue("smtp.qiye.aliyun.com"),
    ).not.toBeNull();
    expect(screen.getByDisplayValue("993")).not.toBeNull();
    expect(screen.getByDisplayValue("465")).not.toBeNull();
    expect(
      screen.getByText(/管理员需开启三方客户端/),
    ).not.toBeNull();
  });

  it("选「以上都不是」不改动已填的自定义参数", async () => {
    renderTab();
    fireEvent.click(screen.getByText("添加邮箱"));
    fireEvent.mouseDown(providerSelect());
    await chooseOption("QQ 邮箱");
    expect(screen.getByDisplayValue("imap.qq.com")).not.toBeNull();

    fireEvent.mouseDown(providerSelect());
    await chooseOption("以上都不是，自定义");
    // 切到自定义只清掉预设标记，已带出的服务器参数保留给用户继续改
    expect(screen.getByDisplayValue("imap.qq.com")).not.toBeNull();
  });
});
