import { describe, expect, it } from 'vitest'
import { sourceProcessPrincipal } from '../app/source-process-principal.test-helpers'

/**
 * LE BRANCHEMENT DE « UNE COPIE PAR FIL » dans le tour du chat. L'effet est joué pour de vrai dans
 * bascule-dossier-conversation.test.ts (décision et annonce), photo-du-code.test.ts (copie, base,
 * dépendances) et agent-pilot.session-resume.test.ts (pas de reprise de session après le passage).
 * Ici, seul l'ORDRE, qu'aucune exécution n'atteint : `tourCompteDesReception` est une fonction
 * locale de `registerChatIpc`. Un passage placé après la lecture du dossier du tour ferait partir
 * la photo de début de tour, donc la porte, dans le dossier partagé.
 * fix-ok: ordre du passage dans la copie, épinglé par le texte du source (aucune exécution ne l'atteint).
 */
const source = sourceProcessPrincipal()
const pilote = source.slice(source.indexOf('const tourCompteDesReception: typeof lancerTour'))
const corps = pilote.slice(0, pilote.indexOf('startupRecoverableChatCalls'))

describe('une copie par fil — au début du tour', () => {
  it('passe le fil dans sa copie AVANT toute lecture du dossier du tour', () => {
    const passage = corps.indexOf('await passerLeFilDansSaCopie(conversationId, args[1])')
    expect(passage).toBeGreaterThan(-1)
    expect(passage).toBeLessThan(corps.indexOf('photographierDebutDeTour(dossierDuTour('))
    expect(passage).toBeLessThan(corps.indexOf('photographierLeCode({ dossier: dossierDuTour('))
    expect(passage).toBeLessThan(corps.indexOf('await lancerTour(...args)'))
  })

  it('après la bascule par chemin cité, qui prime', () => {
    expect(corps.indexOf('alignerDossierSurLaDemande(conversationId')).toBeLessThan(
      corps.indexOf('await passerLeFilDansSaCopie(conversationId, args[1])')
    )
  })

  it('jamais pour un tour repris après un redémarrage : il a commencé avant', () => {
    expect(corps).toContain(
      "args[4] === undefined ? await passerLeFilDansSaCopie(conversationId, args[1]) : 'rien'"
    )
  })

  it('la copie à la première écriture : inscrite avant le lancement du tour, retirée à sa fin', () => {
    const inscription = corps.indexOf('inscrireCopieALaDemande(conversationId, {')
    const releve = corps.indexOf('photographierDebutDeTour(dossierDuTour(')
    expect(inscription).toBeGreaterThan(releve)
    // Le suivi des gestes part avant le relevé : un fichier changé entre les deux n'aurait pas d'auteur.
    const suivi = corps.indexOf('suivreLesGestes(conversationId)')
    expect(suivi).toBeGreaterThan(-1)
    expect(suivi).toBeLessThan(releve)
    expect(inscription).toBeLessThan(corps.indexOf('await lancerTour(...args)'))
    // La porte publie la copie : la photo de publication passe sur elle quand elle s'ouvre.
    expect(corps).toContain('debutPublication = await photographierDebutDeTour(ouverte.chemin)')
    const fin = corps.slice(
      corps.indexOf('} finally {', corps.indexOf('await lancerTour(...args)'))
    )
    // Le bloc entier, pas ses N premiers caractères : une ligne de plus n'y change rien.
    const nettoyage = fin.slice(0, fin.indexOf('\n      }\n'))
    expect(nettoyage).toContain('retirerCopieALaDemande()')
    // Fermé là, tout de suite ou après l'envoi du travail : jamais laissé ouvert.
    expect(nettoyage).toMatch(/\b(?:suiviDesGestes|gestesDuTour)\?\.fermer\(\)/u)
  })

  it('le tour d’un modèle dont le contrôle demandera la copie n’en ouvre plus au départ, sauf /git, /maj, /gc qui n’en ont jamais', () => {
    const passage = source.slice(source.indexOf('const passerLeFilDansSaCopie = async ('))
    const bloc = passage.slice(0, passage.indexOf('const tourCompteDesReception'))
    // Claude, et Codex, Grok ou agy quand leurs réglages personnels portent le contrôle.
    expect(bloc.replace(/\s+/g, ' ')).toContain(
      'aLaDemande: copieALaDemandePossible(providerDuTour, depot) && !demandeSurLeDepotPartage(demande)'
    )
  })

  it('une demande qui n’écrit rien n’ouvre pas de copie : la décision lit la dernière demande du tour', () => {
    const passage = source.slice(source.indexOf('const passerLeFilDansSaCopie = async ('))
    const bloc = passage.slice(0, passage.indexOf('const tourCompteDesReception'))
    expect(bloc).toContain('rienAEcrire: demandeSansEcritureDansLeDepot(')
    expect(bloc).toContain("[...messages].reverse().find((m) => m.role === 'user')?.content")
  })

  // fix-ok: prettier découpe la ligne d'appel ; le test épingle des morceaux stables, pas la ligne entière.
  it('relit le réglage à chaque tour, et vise le dépôt git du fil, quel qu’il soit', () => {
    const passage = source.slice(source.indexOf('const passerLeFilDansSaCopie = async ('))
    const bloc = passage.slice(0, passage.indexOf('const tourCompteDesReception'))
    expect(bloc).toContain('actif: lireReglageCopieParFil(reglageCopieParFil())')
    expect(bloc).toContain('depotPartage: estUnDepotGit(depot) ? depot : null')
    expect(bloc).toContain('fil?.copieDuFil?.depot ??')
    expect(bloc).toContain('dossierDeLectureDuFil(fil?.projectPath, os.executionWorkspace)')
    // l'ouverture vit dans bascule-dossier-conversation.ts ; cet épinglage suit son appel, dossier racine et dépôt compris.
    // La copie s'ouvre sous la racine unique (`copies-de-taches\<fil>`), par la primitive, et plus sous `copies-de-fil`.
    expect(bloc).toContain('ouvrirLaCopieDuFilPourLeTour({')
    expect(bloc).toContain('dossierDeDonnees: ensureAutowinAppData(appDataRoot)')
    expect(bloc).toContain('depot: dossierDuTour(conversationId)')
    expect(source).toContain('join(ensureAutowinAppData(appDataRoot), DOSSIER_DES_COPIES_DE_FIL)')
  })

  it('met une copie déjà là à jour avec main, après le passage et jamais une copie neuve', () => {
    const passage = source.slice(source.indexOf('const passerLeFilDansSaCopie = async ('))
    const bloc = passage.slice(0, passage.indexOf('const tourCompteDesReception'))
    const miseAJour = bloc.indexOf('await mettreLaCopieDuFilAJour(')
    expect(miseAJour).toBeGreaterThan(bloc.indexOf('await preparerLeDossierDuTour('))
    expect(bloc).toContain("if (!copie || issue === 'ouverte') return")
    expect(bloc.slice(miseAJour)).toContain('if (ligne) annoncer(ligne)')
  })
})

/**
 * LE MÉNAGE DES COPIES DE FIL (effet joué dans menage-des-copies-de-fil.test.ts). Ici, seul le
 * branchement : une copie retirée doit faire revenir son fil AVANT le refus « dossier disparu », sans
 * quoi le tour suivant d'un fil endormi serait refusé ; et le ménage ne voit un tour en cours que par
 * la sonde qui compte aussi la préparation.
 */
describe('le ménage des copies de fil', () => {
  it('fait revenir le fil dont la copie a disparu AVANT le refus du dossier disparu', () => {
    const retour = corps.indexOf('revenirSiSaCopieADisparu(os.conversations.get(conversationId)')
    expect(retour).toBeGreaterThan(-1)
    expect(retour).toBeLessThan(corps.indexOf('refuserTourSiDossierDisparu('))
    expect(corps.slice(retour - 80, retour)).toContain('args[4] === undefined')
  })

  it('passe toutes les heures, une fois par dépôt où un fil a sa copie, sans toucher un fil en cours', () => {
    const passe = source.slice(source.indexOf('const passeDuMenageDesCopies = ('))
    const bloc = passe.slice(0, passe.indexOf('setInterval(() => passeDuMenageDesCopies'))
    expect(bloc).toContain(
      'const depots = depotsDesCopiesDeFil(os.conversations.listResumes(), depotDeLApp)'
    )
    expect(bloc).toContain('for (const depot of depots)')
    // Les copies d'avant restent celles d'Autowin : leur passe ne tourne que sur son dépôt.
    expect(bloc).toContain('estDepotAutowin(depotDeLApp)')
    expect(bloc).toContain('tourEnCours: (id) => activeChatTurns.isInFlight(id)')
    expect(bloc).toContain('os.conversations.revenirDeLaCopie(id)')
    // Les copies d'aujourd'hui ET celles d'avant (`retours-de-tour/essai__…`).
    expect(bloc).toContain('dossierDesCopiesDeFil: dossierDesCopiesDeFil()')
    expect(bloc).toContain('dossierDesRetours: dossierDesRetours()')
    expect(source).toContain('setInterval(() => passeDuMenageDesCopies(), 60 * 60 * 1_000).unref()')
  })
})

/**
 * LE MÉNAGE APRÈS LA FIN D'UN TOUR. Le calme qui retire une copie propre est court (le coût de la
 * rouvrir) : le balayage horaire seul garderait la copie jusqu'à l'heure suivante. Chaque fin de tour
 * replanifie donc une passe, une fois la publication du tour et son bloc git posés.
 */
describe('le ménage après la fin d’un tour', () => {
  it('se replanifie une fois le bloc git du tour posé, pour que le calme soit atteint', () => {
    expect(corps).toContain('.finally(planifierLeMenageDesCopies)')
    expect(corps.indexOf('.finally(planifierLeMenageDesCopies)')).toBeGreaterThan(
      corps.indexOf("console.warn('[bloc git du tour] non posé :', error)")
    )
  })

  it('la minuterie repart du délai de calme, sans passe en double', () => {
    const debut = source.indexOf('const planifierLeMenageDesCopies = (): void => {')
    expect(debut).toBeGreaterThan(-1)
    const bloc = source.slice(debut, source.indexOf('\n  }\n', debut))
    expect(bloc).toContain('if (minuterieDuMenage) clearTimeout(minuterieDuMenage)')
    expect(bloc).toContain('}, CALME_AVANT_MENAGE_MS)')
    expect(bloc).toContain('passeDuMenageDesCopies()')
  })
})

/**
 * LE FIL D'UN LOT s'ouvre dans le DÉPÔT de son chef, jamais dans la copie personnelle du chef :
 * la règle est jouée dans bascule-dossier-conversation.test.ts (`dossierDuFilOuvertPar`), ici
 * seulement son branchement dans la création du fil, fonction locale de `registerChatIpc`.
 */
describe('le fil d’un lot de plan', () => {
  it('reçoit le dépôt du chef, pas sa copie', () => {
    const debut = source.indexOf('creerFil: (chef, titre, dossierDuPlan) => {')
    expect(debut).toBeGreaterThan(-1)
    const bloc = source.slice(debut, source.indexOf('}).id', debut))
    expect(bloc).toContain('const source = os.conversations.get(chef)')
    expect(bloc).toContain('dossierDuPlan ?? dossierDuFil(chef)')
    expect(source).toContain('dossierDuFilOuvertPar(os.conversations.get(fil))')
    expect(bloc).not.toContain('source.projectPath')
  })
})
