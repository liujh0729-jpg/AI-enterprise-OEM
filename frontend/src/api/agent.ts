import { endpoints, type EndpointResponse } from "@enterprise/contracts";
import { endpoint } from "./endpoint";

/**
 * 平台代理商接口的薄包装：与契约 `Agent_*` 一一对应，视图类型从响应派生。
 */

export type AgentProfile = NonNullable<EndpointResponse<"Agent_myProfile">["data"]>;
export type AgentEnterpriseLink =
  NonNullable<EndpointResponse<"Agent_myEnterprises">["data"]>[number];
export type AgentSwitchResult = NonNullable<EndpointResponse<"Agent_switch">["data"]>;

export const agentApi = {
  directory: endpoint(endpoints.Agent_directory),
  myProfile: endpoint(endpoints.Agent_myProfile),
  myEnterprises: endpoint(endpoints.Agent_myEnterprises),
  linksForMe: endpoint(endpoints.Agent_linksForMe),
  provision: endpoint(endpoints.Agent_provision),
  switchTo: endpoint(endpoints.Agent_switch),
  leave: endpoint(endpoints.Agent_leave),
  setSwitch: endpoint(endpoints.Agent_setSwitch),
  adminList: endpoint(endpoints.Agent_adminList),
  adminSave: endpoint(endpoints.Agent_adminSave),
};
