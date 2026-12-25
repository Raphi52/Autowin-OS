import type { Plugin } from 'vite'

export const MODE_COMPILE: string
export function estUneSource(chemin: string, exterieurs?: readonly string[]): boolean
export function empreinteDesSources(racine: string, exterieurs?: readonly string[]): Promise<string>
export function pluginInterfaceCompilee(options: {
  racine: string
  identite: { nombre: string; sha: string }
  active?: boolean
  construireVersion?: (racine: string) => Promise<string | undefined>
  calmeMs?: number
}): Plugin
