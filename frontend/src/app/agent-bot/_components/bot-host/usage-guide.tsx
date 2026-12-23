"use client";

import { Button, Modal, Typography } from "antd";
import { useState } from "react";

const { Text, Title } = Typography;

/** 三方＝三个主体：A 平台账号、B 主机电脑、C 手机。三条关系各自独立存储、独立删除。 */
const RELATIONS = [
  {
    title: "设备绑定（电脑 ⇄ 平台账号）",
    content:
      "先点本页右上角「下载 AWBotDSH」安装客户端；再点「生成设备绑定码」，把它和平台地址填进 AWBotDSH 的「设置 → 账号与余额 → 设备绑定」，这台电脑就登录到当前平台账号，成为本账号名下一台在线设备。一码一设备，10 分钟内有效；换机器或失效后点「重置绑定」重新出码。",
  },
  {
    title: "手机登录平台（手机 ⇄ 平台账号）",
    content:
      "在「AWBot 手机」页签点「生成手机登录码」，手机 AWBot 扫一次（或手输站点地址与 8 位码）就用当前平台账号登录，不必在手机上输密码。这一步与电脑无关，不需要先绑电脑。",
  },
  {
    title: "手机与电脑配对（手机 ⇄ 电脑）",
    content:
      "在电脑客户端「手机与主机」面板里生成一份配对码：二维码里同时带着直连链路和中继配对文案，手机扫一次即可；直连能通就走直连，通不了自动走中继。手机实在扫不了码时，在电脑「远程」设置里手输这 8 位码。消息、任务与远程会话共用这一份配对，没有「远程配对」「消息配对」之分。",
  },
];

/**
 * Bot 设备使用说明：点页头标题右侧的「使用说明」按钮弹出。
 * 只讲「A 平台账号 / B 主机 / C 手机」三条关系怎么连、怎么删、走哪条通道，只读内容，不做任何数据操作。
 */
export function BotHostGuideButton() {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)}>使用说明</Button>
      <Modal
        open={open}
        title="平台账号 · 主机电脑 · 手机：三方怎么连"
        onCancel={() => setOpen(false)}
        footer={<Button onClick={() => setOpen(false)}>知道了</Button>}
        width={760}
        destroyOnHidden
      >
        <Text type="secondary">
          三个主体：A = 你的平台账号，B = 跑 AWBotDSH 的电脑，C = 装着 AWBot 的手机。
          一个账号下可以有多台电脑和多台手机，每台各出一份码、各自启停与删除，台账按设备 ID 逐条管理；
          一台电脑能连多台手机，一台手机也能连多台电脑，不受另一台的存在影响。
          下面三条关系两两独立：每条各自建立、各自解除，谁也并不是谁的前提。
        </Text>

        {RELATIONS.map((item) => (
          <div key={item.title}>
            <Title level={5} style={{ marginTop: 16, marginBottom: 4 }}>
              {item.title}
            </Title>
            <Text>{item.content}</Text>
          </div>
        ))}

        <Title level={5} style={{ marginTop: 20 }}>
          任意两条成立，第三条自动补上
        </Title>
        <Text style={{ whiteSpace: "pre-wrap" }}>
{`• 电脑已登录平台 + 手机来配对这台电脑：手机会按提示一并登录平台，平台设备页随即出现它（挂在电脑同账号下）。
• 手机已登录平台 + 电脑来配对：电脑上会弹确认「用它完成设备绑定」，同意后这台电脑就挂到该账号下，不用再找绑定码。
• 电脑与手机都已登录同一账号：两者经平台天然可达，不必再单独配对。
推导都是在对方端上点确认才算数，介质一方不能单方面把对方挂上账号。`}
        </Text>

        <Title level={5} style={{ marginTop: 20 }}>
          删除不级联
        </Title>
        <Text style={{ whiteSpace: "pre-wrap" }}>
{`解除任意一条，另外两条照常可用：电脑退出登录（删 A⇄B）后，手机的平台登录与手机⇄电脑直连都保留，手机照样收平台任务、照样和电脑发消息；手机登出平台只停掉平台任务与模型同步；解除某台手机的配对只断这一台。
「重置绑定 / 重置登录」只作废本条关系的码与令牌，删除设备只清掉该设备自己的对话、指令与定时任务。`}
        </Text>

        <Title level={5} style={{ marginTop: 20 }}>
          通道自动计算
        </Title>
        <Text style={{ whiteSpace: "pre-wrap" }}>
{`配对只生成一份码，通道不归用户选：先试局域网直达与 P2P 打洞，通了就走直连（端到端加密，不经平台转发）；不通时自动依次退到 TURN 与中继，消息、任务与远程会话共用同一条通道。
通道只是投递方式，不影响三条关系本身——直连断开不等于解绑，中继可用也不新增绑定。`}
        </Text>

        <Title level={5} style={{ marginTop: 20 }}>
          本页页签的分工
        </Title>
        <Text style={{ whiteSpace: "pre-wrap" }}>
{`• 主机/设备：设备台账（设备绑定、手机登录平台、重置与删除），以及这台主机当前跟随的账号模型渠道与模型（账号在「模型设置 → 文本」里配置，心跳下发真实密钥）。
• 主机对话：一台设备一个对话框，气泡只显「说了什么 / 回了什么」，指令状态与取消在下方「指令队列」清单里。
• 定时任务：把每轮要做的事写成一句自包含的指令，按排期到点自动下发，附运行记录。
• Agent 绑定账号：把加密保存的第三方口令 / API Key / Cookie 按设备授权，一台设备只取到被绑定的那几份。
指令入库排队（每台设备待执行上限 50 条），设备在线与否只影响什么时候领到，不影响会不会丢。`}
        </Text>
      </Modal>
    </>
  );
}
