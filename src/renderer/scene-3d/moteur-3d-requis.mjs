/*
 * LE CODE D'UNE PAGE DYNAMIQUE VEUT-IL LE MOTEUR 3D ? (2026-12-03 : « le mode dynamique
 * fait aussi du three.js si besoin »). Une seule regle, lue par le cadre du fil (`pageReactPour`,
 * page-interactive.ts) et par l'apercu (`scripts/scene-3d-apercu.mjs --react`) : le code nomme
 * `THREE`, `OrbitControls` ou le composant tout fait `autowin.Scene3D` (composants-page.mjs).
 *
 * Fichier .mjs, et non TypeScript : le script d'apercu est charge par Node, sans compilation.
 */
const MOTIF = /\b(?:THREE|OrbitControls|Scene3D)\b/u

export function codeReactVeutLeMoteur3d(code) {
  return MOTIF.test(code)
}
