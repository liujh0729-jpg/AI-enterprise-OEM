/**
 * 云端多维表格：平台「多维表格」的薄客户端（/api/backend/enterprise/data-tables/*）。
 * 增删改查全部转发平台接口，不缓存、不写平台状态以外的副本。
 */
import { platformCall } from './platform-account.ts'

const PREFIX = '/api/backend/enterprise/data-tables'

function jsonBody(body: unknown): RequestInit {
  return { method: 'POST', body: JSON.stringify(body ?? {}) }
}

export class CloudTables {
  list(): Promise<unknown> {
    return platformCall(PREFIX)
  }

  get(id: number): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}`)
  }

  create(body: Record<string, unknown>): Promise<unknown> {
    return platformCall(PREFIX, jsonBody(body))
  }

  update(id: number, body: Record<string, unknown>): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}`, { method: 'PATCH', body: JSON.stringify(body) })
  }

  remove(id: number): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}`, { method: 'DELETE' })
  }

  rows(id: number, page = 1, pageSize = 50): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/rows?page=${page}&pageSize=${pageSize}`)
  }

  addRow(id: number, data: Record<string, unknown>): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/rows`, jsonBody(data))
  }

  updateRow(id: number, rowId: number, data: Record<string, unknown>): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/rows/${rowId}`, { method: 'PATCH', body: JSON.stringify(data) })
  }

  removeRow(id: number, rowId: number): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/rows/${rowId}`, { method: 'DELETE' })
  }

  addField(id: number, body: Record<string, unknown>): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/fields`, jsonBody(body))
  }

  addFields(id: number, fields: Array<Record<string, unknown>>): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/fields/batch`, jsonBody({ fields }))
  }

  updateField(id: number, fieldId: number, body: Record<string, unknown>): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/fields/${fieldId}`, { method: 'PATCH', body: JSON.stringify(body) })
  }

  removeField(id: number, fieldId: number): Promise<unknown> {
    return platformCall(`${PREFIX}/${id}/fields/${fieldId}`, { method: 'DELETE' })
  }

  /** 采集落表：与本地 landRows 同一入参口径。 */
  landRows(body: Record<string, unknown>): Promise<unknown> {
    return platformCall(`${PREFIX}/land-rows`, jsonBody(body))
  }
}
