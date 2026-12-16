/**
 * LES ADAPTATEURS DES SERVICES DE MODÈLES SERVIS SANS CLI. Les services se déclarent dans
 * `catalogue-services-http.ts`, des données seules ; ici, chacun reçoit son moteur
 * `OpenAICompatAdapter` (openai-compat.ts).
 */
import { SERVICES_HTTP } from './catalogue-services-http'
import { OpenAICompatAdapter } from './openai-compat'

export {
  modelesServicesHttp,
  serviceHttpActif,
  SERVICES_HTTP,
  type ServiceHttp,
  type ServiceHttpId
} from './catalogue-services-http'

/** Un adaptateur par service : tous sont enregistrés, un service sans clé refuse à l'appel. */
export function adaptateursServicesHttp(): OpenAICompatAdapter[] {
  return SERVICES_HTTP.map(
    (s) =>
      new OpenAICompatAdapter({
        id: s.id,
        baseUrl: s.baseUrl,
        apiKeyEnv: s.apiKeyEnv,
        defaultModel: s.modeles[0]
      })
  )
}
