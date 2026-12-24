/** Channel names only. The sandboxed preload imports this without pulling in the validators. */
export const INVOKE_CHANNELS = [
  'app:info',
  'app:open-external',
  'app:set-title-bar',
  'settings:get',
  'settings:update',
  'key:status',
  'key:set',
  'key:clear',
  'models:list',
  'projects:list',
  'projects:pick',
  'projects:open',
  'projects:remove',
  'files:list',
  'files:read',
  'chats:list',
  'chats:create',
  'chats:get',
  'chats:update',
  'chats:delete',
  'agent:send',
  'agent:continue',
  'agent:stop',
  'agent:approve',
  'agent:state',
  'changes:list',
  'changes:accept',
  'changes:reject',
  'terminal:create',
  'terminal:write',
  'terminal:resize',
  'terminal:kill',
  'processes:list',
  'processes:output',
  'processes:stop',
  'mcp:list',
  'mcp:save',
  'mcp:remove',
  'mcp:set-enabled',
  'mcp:reconnect',
  'mcp:test'
] as const
export type InvokeChannel = (typeof INVOKE_CHANNELS)[number]

export const EVENT_CHANNELS = [
  'agent:event',
  'terminal:event',
  'processes:event',
  'mcp:changed',
  'files:changed'
] as const
export type EventChannel = (typeof EVENT_CHANNELS)[number]
