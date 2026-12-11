import type { Plugin } from 'vite'

export const NOM_PAGE_SCENE_3D: 'scene-3d.html'
export const NOM_PAGE_INTERACTIVE: 'page-interactive.html'
export const NOM_PAGE_REACT: 'page-react.html'
export const NOM_PAGE_REACT_3D: 'page-react-3d.html'
export const ID_MOTEUR_3D: 'autowin-moteur-3d'
export const ID_REACT: 'autowin-react'
export function empreinteScript(texte: string): string
export function politiqueScene3d(empreintes: string[]): string
export function construirePageScene3d(options?: {
  dossier?: string
  avecMoteur?: boolean
  avecReact?: boolean
}): Promise<string>
export function pluginScene3d(options?: { dossier?: string }): Plugin
