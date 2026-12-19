import { readFileSync } from 'node:fs'
// Le composant est découpé en fichiers voisins : la source lue les réunit.
import { lireSourceDuChatView } from './ChatView.source-complete'
import { describe, expect, it } from 'vitest'

const source = lireSourceDuChatView()
const send =
  source.match(
    /async function send\(text\?: string(?:,[^)]*)?\): Promise<void> \{[\s\S]*?\n {2}\}/
  )?.[0] ?? ''
// La ligne de message a été EXTRAITE dans son propre module (découpe de ChatView.tsx). L'invariant
// vérifié ici — mémoïsation data-only — n'a pas changé, seul son fichier a changé.
const rowSource = readFileSync(new URL('./ChatMessageRow.tsx', import.meta.url), 'utf8')

describe('ChatView composer resilience', () => {
  it('acquires a synchronous send lock before the first bootstrap await', () => {
    expect(send).toContain('sendLocksRef.current.add(sendLockKey)')
    expect(send.indexOf('sendLocksRef.current.add(sendLockKey)')).toBeLessThan(
      send.indexOf('await refreshRuntimeIdentity()')
    )
  })

  it('rend le texte, les pièces et la cause si la préparation échoue avant la transmission', () => {
    expect(send).toMatch(
      /let etat[^=]*= 'preparation'[\s\S]*?try \{[\s\S]*?await refreshRuntimeIdentity\(\)/
    )
    const preparation = send.match(
      /catch \(error\) \{\s*if \(etat === 'preparation'\) \{([\s\S]*?)\} else if \(etat === 'transmis'/
    )?.[1]
    expect(preparation).toMatch(
      /if \(tentative\) \{\s*etapes\.rendreCouncil\([\s\S]*?saisie,\s*brouillon,\s*membres,[\s\S]*?motif: texteFil\('envoi.impossible'/
    )
    expect(preparation).toContain(
      'else etapes.rendreLaDemande(ctx, envoi, { value, precedents, convId }, error)'
    )
    const remise = source.match(/export function rendreLaDemande\([\s\S]*?\n\}/)?.[0]
    expect(remise).toMatch(/setDraftInput\(\s*sendDraftKey,/)
    expect(remise).toMatch(/setDraftAttachments\(\s*sendDraftKey,/)
    expect(remise).toMatch(/setDraftError\(\s*sendDraftKey,/)
  })

  it('rend un conseil non enregistré avant tout traitement des échecs de tour', () => {
    expect(send).toMatch(
      /if \(tentative && res\.councilNonEnregistre\) \{\s*etat = 'non-enregistre'\s*etapes\.rendreCouncil\(ctx, convId, previousMessagesForTarget, [\s\S]*?\)\s*return\s*\}/
    )
    expect(send.indexOf('etapes.rendreCouncil(')).toBeLessThan(
      send.indexOf('etapes.recevoirLeRefus(')
    )
    const remise = source.match(/export function rendreCouncil\([\s\S]*?\n\}/)?.[0]
    expect(remise).toContain('ctx.publierFil(id, fil)')
    expect(remise).toContain('ctx.conserverConseil({ fil: id, saisie, turnId, membres, motif })')
    expect(remise).toContain('ctx.setDraftInput(id, saisie, { refus: { turnId, membres, motif } })')
  })

  it('ne traite la panne et ne clôt le tour que si la demande reste transmise', () => {
    expect(send).toMatch(
      /await window\.api\.conversationsCreate\([\s\S]*?if \(!conseil\) etat = 'transmis'[\s\S]*?etapes\.chargeDuTour\([\s\S]*?if \(conseil\) etat = 'transmis'\s*const tour = window\.api\.pilotChat\(charge, convId\)[\s\S]*?pilotChatActive\(fil, sauvegarde\.turnId\)[\s\S]*?const res = await tour\s*if \(tentative && res\.councilNonEnregistre\)/
    )
    expect(send).toMatch(
      /if \(etat === 'transmis' && convId\)\s+etapes\.noterLaPanne\(ctx, convId, error, sauvegarde\?\.turnId\)/
    )
    expect(send).toMatch(
      /finally \{[\s\S]*?if \(etat === 'transmis'\)\s*reprise = await etapes\.cloreLeTour\(/
    )
  })

  it('stores composers per conversation and binds async attachments to their origin', () => {
    expect(source).toContain("const NEW_DRAFT_KEY = '__new__'")
    expect(source).toContain('composerDraftsRef')
    expect(source).toContain('switchComposerDraft(c.id)')
    expect(source).toContain('switchComposerDraft(NEW_DRAFT_KEY)')
    // L'origine reste CAPTUREE avant tout await. Depuis la mosaique, elle peut etre une fenetre
    // NON active (parametre cible) : l'invariant vise le brouillon d'origine, pas le composer courant.
    expect(source).toContain('const originDraftKey = cible ?? composerDraftKeyRef.current')
    expect(source).toContain('setDraftAttachments(originDraftKey')
  })

  it('memoizes stable message rows for long histories', () => {
    // La ligne reste mémorisée SOUS sa barrière d'erreur : `ChatMessageRow` l'enveloppe.
    expect(rowSource).toContain('const LigneDuFil = memo(')
    expect(rowSource).toContain('prev.message === next.message')
    expect(source).toContain('<ChatMessageRow')
    expect(source).toContain('messageKey(')
  })
})
