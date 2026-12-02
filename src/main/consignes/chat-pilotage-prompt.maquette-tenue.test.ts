import { describe, expect, it } from 'vitest'
import { REGLES_VISUELLES } from './chat-pilotage-prompt'

/**
 * DEFAUT VECU (2026-09-16) : le chat a propose trois maquettes d'un pas de frise dans un
 * bloc html-render, l'utilisateur a repondu « A » (saisie ts=1789565236876), et le tour
 * d'application (turnId 4b057aa5-ec6d-4e90-a68d-30bbb7b1f17d) a ecrit « en CSS seul (pas de
 * changement de balisage) ». La maquette choisie montrait une coche ; le balisage reel affiche le
 * MOT « OK », qu'aucune regle CSS ne peut remplacer. L'utilisateur a donc recu autre chose que ce
 * qu'il avait choisi, sans que l'ecart lui soit dit : « j'ai choisi un truc ou yavais une tick et
 * ca m'a mis un truc ou yavais ecrit ok ».
 */
describe('maquette montree = maquette tenue', () => {
  it('impose le contenu reel dans la maquette et l ecart dit a la livraison', () => {
    const prompt = REGLES_VISUELLES
    expect(prompt).toContain('MAQUETTE MONTRÉE = MAQUETTE TENUE')
    expect(prompt).toContain('libellés et glyphes EXACTS')
    expect(prompt).toContain('en CSS seul')
    expect(prompt).toContain('dis dans la MÊME phrase ce que la maquette choisie avait')
  })

  /**
   * DEFAUT VECU (conv-2257, SaisieAudienceWeb, 02/12/2026) : la maquette FOURNIE par le client a ete jugee bloc par
   * bloc (captures d'une alerte, d'une liste), jamais l'ecran entier a cote de l'image. « Tu peux faire la demo »,
   * puis « Encore different de la maquette, volontairement : … la page Preparation montre le compte rendu de l'import,
   * pas le tableau Excel dessine sur la maquette 5 ». L'utilisateur a du le voir lui-meme, deux fois, puis des listes
   * qui sortaient de leur carte : « c'est pas normal de faire du travail aussi bacle ».
   */
  it('fait d une maquette fournie le critere d acceptation, ecran entier cote a cote, sans ecart declare voulu', () => {
    const prompt = REGLES_VISUELLES
    expect(prompt).toContain('Une maquette FOURNIE')
    expect(prompt).toContain("capture l'écran ENTIER de l'appli dans le même état")
    expect(prompt).toContain('node scripts/maquette-cote-a-cote.mjs --paire <maquette> <capture>')
    expect(prompt).toContain('débordements compris')
    expect(prompt).toContain('ne la déclare jamais « voulue » ou « volontaire » toi-même')
    expect(prompt).toContain('un bloc capturé seul ne prouve pas l')
  })
})
