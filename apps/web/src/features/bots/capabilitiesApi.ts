import type {
  BotCapabilitiesDto,
  BotMemoriesDto,
  BotMemoryDetailDto,
  BotMemoryVersionDto,
  CreateBotMemoryReq,
  InstallableDto,
  InstallDto,
  McpServer,
  McpServerDto,
  UpdateBotMemoryReq,
} from '@gonggong/protocol'
import { api } from '../../lib/api'

export interface SaveBotMcpBody {
  enabled: boolean
  config: McpServer
  forceNewSession?: boolean
}

/** Bot-level built-in capability APIs (memories, MCP tools, installs, assembled capabilities). */
export const botCapabilitiesApi = {
  // ── Memories ──────────────────────────────────────────────────────────────
  listMemories: (botId: string, q?: string) =>
    api.get<BotMemoriesDto>(
      `/bots/${botId}/memories${q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : ''}`,
    ),
  getMemory: (botId: string, memoryId: string) =>
    api.get<BotMemoryDetailDto>(`/bots/${botId}/memories/${memoryId}`),
  createMemory: (botId: string, body: CreateBotMemoryReq) =>
    api.post<BotMemoryDetailDto>(`/bots/${botId}/memories`, body),
  updateMemory: (botId: string, memoryId: string, body: UpdateBotMemoryReq) =>
    api.patch<BotMemoryDetailDto>(`/bots/${botId}/memories/${memoryId}`, body),
  deleteMemory: (botId: string, memoryId: string) => api.del(`/bots/${botId}/memories/${memoryId}`),
  listMemoryVersions: (botId: string, memoryId: string) =>
    api.get<BotMemoryVersionDto[]>(`/bots/${botId}/memories/${memoryId}/versions`),
  rollbackMemory: (botId: string, memoryId: string, version: number) =>
    api.post<BotMemoryDetailDto>(`/bots/${botId}/memories/${memoryId}/rollback`, { version }),

  // ── Bot MCP / Tools ───────────────────────────────────────────────────────
  listMcp: (botId: string) => api.get<McpServerDto[]>(`/bots/${botId}/mcp`),
  createMcp: (botId: string, body: SaveBotMcpBody) => api.post<McpServerDto>(`/bots/${botId}/mcp`, body),
  updateMcp: (botId: string, mcpId: string, body: SaveBotMcpBody) =>
    api.put<McpServerDto>(`/bots/${botId}/mcp/${mcpId}`, body),
  deleteMcp: (botId: string, mcpId: string, forceNewSession = false) =>
    api.del(`/bots/${botId}/mcp/${mcpId}${forceNewSession ? '?forceNewSession=true' : ''}`),

  // ── Bot Installs (Skills & Connectors) ────────────────────────────────────
  listInstalls: (botId: string) => api.get<InstallDto[]>(`/bots/${botId}/installs`),
  listInstallable: (botId: string) => api.get<InstallableDto[]>(`/bots/${botId}/installable`),
  putInstall: (botId: string, listingId: string, body: { enabled: boolean; pinVersionId?: string | null }) =>
    api.put<InstallDto>(`/bots/${botId}/installs/${listingId}`, {
      enabled: body.enabled,
      pinVersionId: body.pinVersionId ?? null,
    }),
  deleteInstall: (botId: string, listingId: string) => api.del(`/bots/${botId}/installs/${listingId}`),

  // ── Assembled Capabilities (own + inherited) ──────────────────────────────
  getCapabilities: (botId: string, groupId?: string) =>
    api.get<BotCapabilitiesDto>(
      `/bots/${botId}/capabilities${groupId ? `?groupId=${encodeURIComponent(groupId)}` : ''}`,
    ),
}
