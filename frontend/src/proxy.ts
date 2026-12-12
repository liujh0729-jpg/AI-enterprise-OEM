import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

// 这个前端没有 Server Actions（server-reference-manifest 为空）。带
// Next-Action 的请求只会来自扫描器或旧部署留下的页面，Next 会为每个请求
// 打一条 "Failed to find Server Action" 错误。格式不对的 action id 直接
// 拒绝，合法 id 仍交给 Next，以便以后真要用 action 时不受影响。
const ACTION_ID = /^[0-9a-f]{32,64}$/i;

export function proxy(request: NextRequest) {
  const action = request.headers.get("next-action");
  if (action !== null && !ACTION_ID.test(action)) {
    return new NextResponse(null, { status: 400 });
  }
  return NextResponse.next();
}

export const config = {
  matcher: "/:path*",
};
