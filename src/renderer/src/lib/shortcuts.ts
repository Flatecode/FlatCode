import { MOD } from './format'

export const SHORTCUTS: [string, string][] = [
  [`${MOD}+K`, 'Command palette'],
  [`${MOD}+N`, 'New chat'],
  [`${MOD}+O`, 'Open folder'],
  [`${MOD}+,`, 'Settings'],
  [`${MOD}+B`, 'Show or hide the sidebar'],
  [`${MOD}+J`, 'Show or hide the side panel'],
  [`${MOD}+\``, 'Terminal'],
  [`${MOD}+L`, 'Go to the message box'],
  ['Shift+Tab', 'Change permission mode, from the message box'],
  [`${MOD}+Enter`, 'Accept the waiting edit or command'],
  [`${MOD}+Backspace`, 'Reject the waiting edit or command'],
  ['Esc', 'Stop the agent, from the message box']
]
