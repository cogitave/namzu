import { createContext, useContext } from 'react'
import type { CommandShortcuts } from '../shared/commands.js'

export const CommandShortcutsContext = createContext<CommandShortcuts | undefined>(undefined)
export const useCommandShortcuts = () => useContext(CommandShortcutsContext)
