import type { Plugin } from 'vite'

export const MANIFESTE_MOTEUR: string
export const FORMAT_MANIFESTE: number
export function pluginManifesteMoteur(options: { racine: string; depuisMs?: number }): Plugin
