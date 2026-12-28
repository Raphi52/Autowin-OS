import { afterAll, test } from 'vitest'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createSign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { CONSIGNE, creerDemandes, texteALire } from './demandes.mjs'
import { comprendre, repondre } from './dialogue.mjs'
import { creerServeur } from './relais.mjs'
import { urlDeCertificatValide, verifierRequete } from './signature.mjs'

const dossier = mkdtempSync(join(tmpdir(), 'alexa-'))
afterAll(() => rmSync(dossier, { recursive: true, force: true }))
/** Windows n'a pas openssl ; Git l'apporte, là où il est installé (pour tout le poste ou pour un seul compte). */
const OPENSSL =
  process.platform === 'win32'
    ? resolve(
        execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim(),
        '../../../usr/bin/openssl.exe'
      )
    : 'openssl'
const openssl = (args) =>
  execFileSync(OPENSSL, args.split(' '), {
    cwd: dossier,
    stdio: 'pipe'
  })
const lire = (f) => readFileSync(join(dossier, f), 'utf8')
writeFileSync(join(dossier, 'san'), 'subjectAltName=DNS:echo-api.amazon.com')
writeFileSync(
  join(dossier, 'c.cnf'),
  '[req]\ndistinguished_name=d\nx509_extensions=v\n[d]\n[v]\nbasicConstraints=CA:TRUE\n'
)
openssl(
  'req -config c.cnf -x509 -newkey rsa:2048 -nodes -keyout ca.key -out ca.pem -subj /CN=Racine -days 9'
)
openssl('req -config c.cnf -newkey rsa:2048 -nodes -keyout f.key -out f.csr -subj /CN=Feuille')
openssl(
  'x509 -req -in f.csr -CA ca.pem -CAkey ca.key -CAcreateserial -out f.pem -days 9 -extfile san'
)

const requete = (o = {}) => ({
  context: { System: { application: { applicationId: o.id ?? 'skill-1' } } },
  request: { type: 'LaunchRequest', timestamp: o.date ?? new Date().toISOString() }
})
let nb = 0
const verifier = (corps, { ajout = '', racines = [lire('ca.pem')] } = {}) => {
  const texte = JSON.stringify(corps)
  return verifierRequete(
    {
      signaturecertchainurl: `https://s3.amazonaws.com/echo.api/t${nb++}.pem`,
      'signature-256': createSign('RSA-SHA256').update(texte).sign(lire('f.key'), 'base64')
    },
    Buffer.from(texte + ajout),
    'skill-1',
    { racines, fetch: async () => ({ ok: true, text: async () => lire('f.pem') }) }
  )
}

test('seule une requête signée, récente et de notre skill passe', async () => {
  assert.equal((await verifier(requete())).request.type, 'LaunchRequest')
  await assert.rejects(verifier(requete(), { ajout: ' ' }), /signature fausse/)
  await assert.rejects(verifier(requete({ id: 'autre' })), /autre skill/)
  await assert.rejects(verifier(requete({ date: '2020-01-01T00:00:00Z' })), /trop ancienne/)
  await assert.rejects(verifier(requete(), { racines: [] }), /autorité connue/)
})

test('adresse du certificat', () => {
  assert.ok(urlDeCertificatValide('https://s3.amazonaws.com:443/echo.api/../echo.api/a.pem'))
  for (const u of [
    'http://s3.amazonaws.com/echo.api/a',
    'https://exemple.com/echo.api/a',
    'https://s3.amazonaws.com/EcHo.aPi/a',
    'https://s3.amazonaws.com:563/echo.api/a',
    undefined
  ])
    assert.equal(urlDeCertificatValide(u), false)
})

test('le serveur refuse une requête non signée', async () => {
  const s = creerServeur({ skillId: () => 'skill-1', demandes: {}, journal: () => undefined })
  await new Promise((r) => s.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${s.address().port}`
  const r = await fetch(url, { method: 'POST', body: JSON.stringify(requete()) })
  assert.equal(r.status, 400)
  s.closeAllConnections()
  s.close()
})

test('phrases comprises', () => {
  const envoi = (texte) => ({ type: 'envoi', texte })
  assert.deepEqual(comprendre('liste les réponses'), { type: 'liste' })
  assert.deepEqual(comprendre('lis la réponse deux'), { type: 'lire', n: 2 })
  assert.deepEqual(comprendre('lis la 3'), { type: 'lire', n: 3 })
  assert.deepEqual(comprendre('lis la documentation'), envoi('lis la documentation'))
  assert.deepEqual(comprendre('continue avec la suite'), { ...envoi('avec la suite'), suite: true })
  assert.deepEqual(comprendre('sur mon écran ouvre youtube'), envoi('sur mon écran ouvre youtube'))
})

test('rouvrir la skill déjà ouverte n’envoie rien', () =>
  assert.deepEqual(comprendre('ouvre mon pilote'), { type: 'accueil' }))

test('le nom de la skill redit pendant qu’elle est ouverte n’entre pas dans la demande', () => {
  const envoi = (texte) => ({ type: 'envoi', texte })
  assert.deepEqual(comprendre('alexa demande à mon pilote lis la réponse un'), {
    type: 'lire',
    n: 1
  })
  assert.deepEqual(comprendre('dis à mon pilote de lancer les tests'), envoi('lancer les tests'))
  assert.deepEqual(
    comprendre('demande à mon pilote prompt range le bureau'),
    envoi('range le bureau')
  )
  assert.deepEqual(comprendre('demande à mon pilote'), { type: 'aide' })
  assert.deepEqual(
    comprendre('demande à mon frère de venir'),
    envoi('demande à mon frère de venir')
  )
})

test('la consigne ne dit pas « écran » à la place de l’utilisateur', () =>
  assert.doesNotMatch(CONSIGNE, /[ée]cran/i))

test('texte lu à voix haute', () => {
  const fin = 'AUTOWIN_BESOIN_V1: aucun'
  assert.equal(texteALire(`# Bilan\n**À voix haute :** Tout est vert.\n${fin}`), 'Tout est vert.')
  assert.equal(
    texteALire(`Voici **le** \`résultat\`\n\`\`\`js\nx\n\`\`\`\n${fin}`),
    'Voici le résultat'
  )
})

test('envoyer, lister, lire, continuer', async () => {
  const fils = {}
  const envois = []
  const appeler = async (nom, a) => {
    if (nom === 'create_conversation') {
      const id = `conv-${Object.keys(fils).length + 1}`
      fils[id] = []
      return { id }
    }
    if (nom === 'conversation_read')
      return { messageCount: fils[a.id].length, messages: fils[a.id].slice(-1) }
    envois.push(a)
    const text = 'À voix haute : Il fait beau.'
    fils[a.conversationId].push({ role: 'user' }, { role: 'assistant', statut: 'completed', text })
    return {}
  }
  const fichier = join(dossier, 'demandes.json')
  const demandes = creerDemandes({ fichier, connecter: () => appeler })
  const parle = async (name, slots, d = demandes) => {
    const request = { type: 'IntentRequest', intent: { name, slots } }
    const { response } = await repondre({ request }, d)
    await new Promise((r) => setTimeout(r, 30))
    return response
  }
  const texte = (value) => ({ texte: { value } })

  const r = await parle('DemandeIntent', texte('donne la météo'))
  assert.equal(envois[0].parUnePersonne, true)
  assert.match(r.outputSpeech.text, /C’est envoyé/)
  assert.equal(r.directives[0].slotToElicit, 'texte')
  assert.match(
    (await parle('ListeIntent')).outputSpeech.text,
    /1\. donne la météo\. Réponse : Il fait beau\. Autre/
  )
  await parle('SuiteIntent', texte('et demain'))
  assert.equal(envois[1].conversationId, 'conv-1')
  await parle('EcranIntent', texte('ouvre youtube'))
  assert.equal(envois[2].conversationId, 'conv-2')
  assert.match(envois[2].message, /^Sur mon écran : ouvre youtube/)
  const lue = await parle('LireIntent', { numero: { value: '3' } })
  assert.match(lue.outputSpeech.text, /donne la météo\. Il fait beau/)
  assert.equal((await creerDemandes({ fichier, connecter: () => appeler }).dernieres()).length, 3)

  const absent = () => {
    throw new Error('absent')
  }
  const ferme = creerDemandes({ fichier: join(dossier, 'vide.json'), connecter: absent })
  assert.match(
    (await parle('DemandeIntent', texte('x'), ferme)).outputSpeech.text,
    /Autowin ne répond pas/
  )
})
