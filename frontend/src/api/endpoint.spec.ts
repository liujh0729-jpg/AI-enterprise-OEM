import { z } from "@enterprise/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { endpoint, endpointOr } from "./endpoint";

/** 最小契约端点：GET /probe，响应信封的 data 是可选字符串。 */
const definition = {
  method: "get",
  path: "/probe",
  params: z.object({}),
  query: z.object({}),
  body: z.undefined(),
  response: z.object({
    code: z.number(),
    message: z.string(),
    data: z.string().nullable(),
  }),
};

function respond(data: string | null) {
  const fetchMock = vi.fn(async () =>
    new Response(JSON.stringify({ code: 0, message: "ok", data }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("endpoint", () => {
  it("信封 data 为 null 时原样透传 null，不自行兜底", async () => {
    respond(null);
    await expect(endpoint(definition)()).resolves.toBeNull();
  });

  it("有数据时返回 data", async () => {
    respond("value");
    await expect(endpoint(definition)()).resolves.toBe("value");
  });
});

describe("endpointOr", () => {
  it("data 为 null 时返回 fallback", async () => {
    respond(null);
    await expect(endpointOr(definition, "默认值")()).resolves.toBe("默认值");
  });

  it("有数据时保留数据，不覆盖成 fallback", async () => {
    respond("value");
    await expect(endpointOr(definition, "默认值")()).resolves.toBe("value");
  });

  it("空字符串是有效数据，不当成缺失", async () => {
    respond("");
    await expect(endpointOr(definition, "默认值")()).resolves.toBe("");
  });
});
