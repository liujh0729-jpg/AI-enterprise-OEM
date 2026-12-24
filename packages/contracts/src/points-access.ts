import { z } from "zod";
import { pageQuerySchema, pageSchema } from "./pagination";

const envelope = <T extends z.ZodType>(data: T) =>
  z.object({ code: z.number(), message: z.string(), data: data.nullable() });
const emptyQuery = z.object({});
const idParam = z.object({ id: z.string().regex(/^\d+$/) });

export const accessSurfaceSchema = z.enum(["USER", "ADMIN"]);
export type AccessSurface = z.infer<typeof accessSurfaceSchema>;
export const accessSetupStatusSchema = z.object({
  surface: accessSurfaceSchema,
  requiredMode: z.enum(["RECHARGE_OR_MODEL", "MODEL_ONLY"]),
  rechargeCompleted: z.boolean(),
  modelConfigured: z.boolean(),
  completed: z.boolean(),
});

export const aipddCapabilitySchema = z.object({
  enabled: z.boolean(),
  platformReady: z.boolean(),
  userKeyBound: z.boolean(),
  social: z.boolean(),
  business: z.boolean(),
  marketplace: z.boolean(),
  matching: z.boolean(),
  computeVisible: z.boolean(),
  awcoinVisible: z.boolean(),
});

export const platformCapabilitiesSchema = z.object({
  aipdd: aipddCapabilitySchema,
  storage: z.object({ configured: z.boolean() }),
  /** 平台管理员是否允许用户自行在「模型设置」里配置模型（关＝统一使用平台默认模型）。 */
  allowUserModelConfig: z.boolean(),
});

export const pointDelegationSchema = z.object({
  id: z.number().int(),
  grantorUserId: z.string(),
  granteeUserId: z.string(),
  grantorUsername: z.string(),
  granteeUsername: z.string(),
  limitAmount: z.number(),
  usedAmount: z.number(),
  remainingAmount: z.number(),
  status: z.enum(["ACTIVE", "REVOKED", "EXPIRED", "EXHAUSTED"]),
  expiresAt: z.string().nullable(),
  note: z.string(),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const createPointDelegationSchema = z.object({
  identifier: z.string().trim().min(1).max(64),
  amount: z.number().positive().max(999_999_999_999),
  expiresAt: z.string().datetime().nullable().optional(),
  note: z.string().trim().max(200).optional(),
});

export type AccessSetupStatus = z.infer<typeof accessSetupStatusSchema>;
export type AipddCapability = z.infer<typeof aipddCapabilitySchema>;
export type PlatformCapabilities = z.infer<typeof platformCapabilitiesSchema>;
export type PointDelegation = z.infer<typeof pointDelegationSchema>;
export type CreatePointDelegationInput = z.infer<
  typeof createPointDelegationSchema
>;

export const accessSetupEndpoints = {
  AccessSetup_status: {
    method: "get" as const,
    path: "/enterprise/access/setup",
    params: z.object({}),
    query: z.object({
      surface: accessSurfaceSchema.optional(),
    }),
    body: z.undefined(),
    response: envelope(accessSetupStatusSchema),
  },
  AccessSetup_capabilities: {
    method: "get" as const,
    path: "/enterprise/access/capabilities",
    params: z.object({}),
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(platformCapabilitiesSchema),
  },
};

export const pointDelegationEndpoints = {
  PointDelegation_list: {
    method: "get" as const,
    path: "/enterprise/points/delegations",
    params: z.object({}),
    query: pageQuerySchema.extend({
      direction: z.enum(["OUTGOING", "INCOMING", "ALL"]).default("OUTGOING"),
    }),
    body: z.undefined(),
    response: envelope(pageSchema(pointDelegationSchema)),
  },
  PointDelegation_create: {
    method: "post" as const,
    path: "/enterprise/points/delegations",
    params: z.object({}),
    query: emptyQuery,
    body: createPointDelegationSchema,
    response: envelope(pointDelegationSchema),
  },
  PointDelegation_revoke: {
    method: "post" as const,
    path: "/enterprise/points/delegations/:id/revoke",
    params: idParam,
    query: emptyQuery,
    body: z.undefined(),
    response: envelope(pointDelegationSchema),
  },
};
