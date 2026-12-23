import { describe, expect, it } from "vitest";
import { enterpriseRoute, navigationFor, type EnterpriseRoute } from "./routes";
import type { EnterpriseMe } from "../lib/session";
import { stub } from "../test/doubles";

const me = stub<EnterpriseMe>({
  userId: 1,
  currentIdentity: "ENTERPRISE_USER",
  identities: ["ENTERPRISE_USER"],
  enterprise: { subjectType: "COMPANY" },
});

const leaves = (menu: EnterpriseRoute, groupName: string): string[] =>
  (menu.routes ?? [])
    .find((route) => route.name === groupName)
    ?.routes?.map((child) => child.path ?? "") ?? [];

const topPaths = (menu: EnterpriseRoute): string[] =>
  (menu.routes ?? []).map((route) => route.path ?? route.name ?? "");

describe("navigationFor 站点级菜单显隐", () => {
  it("默认不隐藏任何菜单：驾驶舱入口与各分组菜单项都在", () => {
    const menu = navigationFor(me, []);
    expect(topPaths(menu)).toContain("/dashboard");
    expect(leaves(menu, "工作台")).toEqual(
      expect.arrayContaining([
        "/tasks",
        "/agent-bot",
        "/kb",
      ]),
    );
    // 原「Agent」与「Agent-Bot」已融合为「Agent-Bot」，不再保留独立 /agent 菜单
    expect(leaves(menu, "工作台")).not.toContain("/agent");
    // 「工作流」已收进 Agent-Bot 的「工作流」页签，不再是工作台独立菜单项
    expect(leaves(menu, "工作台")).not.toContain("/workflow");
    // 建站工具只在 /site-builder 卡片页出现，不平铺回工作台菜单
    expect(leaves(menu, "工作台")).not.toEqual(
      expect.arrayContaining([
        "/rental",
        "/park",
        "/quiz",
        "/site-builder/mini-dev-guide",
      ]),
    );
    expect(leaves(menu, "业务服务")).toHaveLength(13);
    // 「企业经营工具」收进工作台：8 个经营工具成为工作台下的子分组
    const workbench = (menu.routes ?? []).find((route) => route.name === "工作台");
    const ops = (workbench?.routes ?? []).find((route) => route.name === "企业经营工具");
    expect(ops?.routes?.map((child) => child.path)).toEqual([
      "/crm",
      "/bi",
      "/oa",
      "/okr",
      "/service-desk",
      "/hrm",
      "/project",
      "/erp",
    ]);
    // 「商业圈」含专题大厅与商业社交
    expect(leaves(menu, "商业圈")).toEqual(["/question-hall", "/ai-social"]);
    expect(leaves(menu, "管理设置")).toContain("/points");
    expect(leaves(menu, "管理设置")).toContain("/developer/mechanisms");
    expect(leaves(menu, "模型服务")).toContain("/developer/api-mcp-skill");
    // 「AIPDD算力平台」「A2A供需平台」外链已删除，模型服务只剩站内入口
    expect(leaves(menu, "模型服务")).not.toContain("https://app.aipdd.work");
    expect(leaves(menu, "模型服务")).not.toContain("https://www.aiworkin.com");
    // 「智能硬件」收进工作台：一个菜单，页内四个页签（广场 / 添加硬件 / MCP / API）
    expect(leaves(menu, "工作台")).toContain("/hardware");
    expect(topPaths(menu)).not.toContain("智能硬件");
    expect(topPaths(menu)).not.toContain("AI增值服务");
  });

  it("按路径隐藏：工作台与模型服务的菜单项可逐项隐藏，同组其它项保留", () => {
    const menu = navigationFor(me, ["/crm", "/developer/api-mcp-skill", "/model-plaza"]);
    const workbench = (menu.routes ?? []).find((route) => route.name === "工作台");
    const ops = (workbench?.routes ?? []).find((route) => route.name === "企业经营工具");
    expect(ops?.routes?.map((child) => child.path)).not.toContain("/crm");
    expect(ops?.routes?.map((child) => child.path)).toContain("/erp");
    expect(leaves(menu, "模型服务")).not.toContain("/developer/api-mcp-skill");
    expect(leaves(menu, "模型服务")).not.toContain("/model-plaza");
    expect(leaves(menu, "模型服务")).toContain("/model-settings");
    expect(leaves(menu, "管理设置")).toContain("/developer/mechanisms");
  });

  it("嵌套分组（工作台 → 内容创作）里的菜单项同样可隐藏", () => {
    const menu = navigationFor(me, ["/community"]);
    const workbench = (menu.routes ?? []).find((route) => route.name === "工作台");
    const content = (workbench?.routes ?? []).find((route) => route.name === "内容创作");
    expect(content?.routes?.map((child) => child.path)).toEqual([
      "/content",
      "/content/canvas",
      "/content/video-templates",
    ]);
  });

  it("驾驶舱入口可隐藏（兼容历史 / 配置），分组内全部隐藏后该分组整体消失", () => {
    const businessPaths = (enterpriseRoute.routes ?? [])
      .find((route) => route.name === "业务服务")!
      .routes!.map((child) => child.path!);
    const menu = navigationFor(me, ["/", ...businessPaths, "/ai-social", "/question-hall"]);
    expect(topPaths(menu)).not.toContain("/dashboard");
    expect((menu.routes ?? []).some((route) => route.name === "业务服务")).toBe(false);
    expect((menu.routes ?? []).some((route) => route.name === "商业圈")).toBe(false);
  });
});
