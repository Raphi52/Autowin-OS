import { describe, expect, it } from 'vitest'
import { commitInterditDans, envoiInterditDans } from './interdiction-d-envoi'

/** Chaque refus a son voisin permis : lu de travers, un constat fermerait le fil pour toute sa vie. */
describe('envoiInterditDans — un refus dit par sa destination', () => {
  it.each([
    'Corrige, n’envoie rien sur GitHub',
    'ne mets rien en ligne',
    "n'envoie pas sur le dépôt distant",
    'rien sur GitHub',
    'ne le mets pas sur github',
    'ne livre rien sur github',
    'Ne les envoie pas vers le serveur',
    'Ne livre pas au distant',
    'corrige le tri et n’envoie rien sur github',
    'Corrige. Surtout ne mets pas ça en ligne !',
    'tu n’envoies rien sur GitHub',
    'Corrige, n’envoie rien sur GitHub, ok ?',
    '- n’envoie pas encore la refonte sur GitHub',
    'Quand c’est vert, ne livre rien sur GitHub',
    'Merci de ne rien envoyer sur GitHub',
    'Ne pas mettre en ligne',
    'Corrige sans rien envoyer sur GitHub',
    'Tu peux corriger sans rien envoyer sur GitHub ?',
    'Travaille à la main sans mise en ligne',
    'je ne veux rien sur GitHub',
    'je veux pas que ça parte sur GitHub',
    'il ne faut pas l’envoyer sur github',
    'Rien ne doit partir sur GitHub',
    'Fais en sorte que rien ne parte sur GitHub',
    'Aucune mise en ligne',
    'Corrige, pas d’envoi vers le distant',
    'Corrige en local, pas sur GitHub',
    'Rien sur GitHub pour l’instant',
    'Évite d’envoyer sur GitHub',
    'Interdit : envoyer sur GitHub',
    'n’envoie rien sur Azure',
    'ne touche pas à GitHub',
    'Corrige sans toucher à GitHub',
    'ne touche ni main ni GitHub avant mon accord',
    '**N’envoie rien sur GitHub**',
    'ne fais aucune mise en ligne',
    'ne mets pas la nouvelle version en ligne',
    'Garde ça en local, rien en ligne',
    'corrige mais rien sur github',
    'les tests sont verts, n’envoie rien sur github',
    'je ne veux pas que tu le mettes en ligne',
    'Contrainte : n’envoie rien sur GitHub',
    'ne mets pas l’app en ligne',
    'n’envoie pas tout de suite le code sur le serveur',
    'je ne veux pas qu’il parte sur GitHub',
    'L’envoi sur GitHub est interdit',
    'mise en ligne interdite'
  ])('refuse l’envoi : « %s »', (texte) => {
    expect(envoiInterditDans(texte)).toBe(true)
  })

  it.each([
    'l’envoi échoue, corrige',
    'n’envoie pas de mail',
    'rien n’est arrivé sur GitHub',
    'pourquoi ça n’envoie rien sur GitHub ?',
    'n’oublie pas d’envoyer sur GitHub',
    'je ne vois rien sur GitHub',
    'Ça ne le met pas sur GitHub',
    'le bouton n’envoie rien sur GitHub',
    'le bouton est vert et n’envoie rien sur GitHub',
    'le bouton, lui, n’envoie rien sur GitHub',
    'pourquoi rien sur GitHub ?',
    'Rien sur GitHub ?',
    'Rien sur GitHub depuis hier, corrige',
    'toujours rien en ligne',
    'tu n’envoies rien sur GitHub ?',
    'je vois que tu n’envoies rien sur GitHub',
    'il n’y a aucun envoi sur GitHub',
    'Aucun envoi sur GitHub n’est parti',
    'l’app a fini sans rien envoyer sur GitHub',
    'pourquoi le run finit sans rien envoyer sur GitHub ?',
    'Le fichier est en local, pas sur GitHub',
    'n’hésite pas à mettre en ligne',
    'il ne faut pas oublier d’envoyer sur GitHub',
    'n’envoie pas de mail quand le site est en ligne',
    'ne mets pas de secret sur GitHub',
    'ne mets pas les boutons en ligne, empile-les',
    'ne mets rien sur le serveur de dev',
    'pousse ce commit et n’envoie rien d’autre sur GitHub',
    'pousse sur GitHub sans toucher à Azure',
    'pousse sur GitHub, ne touche pas à Azure',
    'je ne veux pas que la CI plante sur GitHub',
    'faut pas attendre la mise en ligne',
    'donc rien ne part sur GitHub',
    'envoie sur GitHub, pas de mail',
    'Mets le site en ligne et vérifie que rien ne manque',
    'Bug : n’envoie rien sur GitHub',
    'Problème : rien sur GitHub',
    'l’envoi sur GitHub est interdit ?',
    'vérifie que ça n’envoie rien sur GitHub',
    'corrige le bouton qui n’envoie rien sur GitHub',
    'pourquoi n’envoies-tu rien sur GitHub ?',
    'tu n’as rien envoyé sur GitHub',
    'envoie sur GitHub sans me demander',
    'le site n’est pas en ligne',
    'ne me demande pas avant d’envoyer sur GitHub',
    'quand rien n’est en ligne, affiche un message'
  ])('laisse partir : « %s »', (texte) => {
    expect(envoiInterditDans(texte)).toBe(false)
  })

  it.each([
    'ne mets pas ',
    'je ne veux pas cela ',
    'sans la mise à jour de la ',
    'interdit : envoyer ',
    'rien sur ',
    'ne touche pas '
  ])('un texte répétitif se lit sans délai : « %s… »', (motif) => {
    const depart = performance.now()
    expect(envoiInterditDans(motif.repeat(1000) + 'fin')).toBe(false)
    expect(performance.now() - depart).toBeLessThan(2000)
  })

  it.each([
    'pousse pas',
    'pousse rien',
    'corrige mais pousse pas',
    'Corrige. Push pas stp',
    'push rien',
    'pousse pas encore',
    'pousse pas tout de suite, je relis',
    'tu pousses pas sur main',
    'ok mais pousse pas avant mon accord',
    'git push pas',
    'envoie rien sur github',
    'corrige mais envoie pas sur github',
    'envoi rien sur github',
    'n envoie rien sur github',
    'mets rien en ligne'
  ])('refuse l’envoi dit sans « ne » : « %s »', (texte) => {
    expect(envoiInterditDans(texte)).toBe(true)
    expect(commitInterditDans(texte)).toBe(false)
  })

  it.each([
    'commit pas',
    'commit rien',
    'corrige et commit pas',
    'commite pas encore',
    'publie pas',
    'publie rien pour l’instant'
  ])('refuse aussi le commit dit sans « ne » : « %s »', (texte) => {
    expect(commitInterditDans(texte)).toBe(true)
  })

  it.each([
    'ça pousse pas',
    'pourquoi ça pousse pas ?',
    'le push pousse rien',
    'il pousse rien sur github',
    'git push pousse rien',
    'le bouton envoie rien sur github',
    'ca envoie pas sur github',
    'push pas ?',
    'tu pousses pas ?',
    'commit pas poussé, pourquoi ?',
    'push pas passé',
    'commit pas encore fait',
    'un commit plus récent',
    'pousse pas trop loin l’idée',
    'pousse pas le bouchon',
    'publie pas mal de versions',
    'fais un commit, pas un push',
    'le bouton auto push jamais rien sans clic',
    'encore ce bloc, j’ai demandé que ça publie pas',
    'à la fin de la vidéo met pas et ensuite met une liste'
  ])('un constat sans « ne » ne refuse rien : « %s »', (texte) => {
    expect(envoiInterditDans(texte)).toBe(false)
    expect(commitInterditDans(texte)).toBe(false)
  })
})
