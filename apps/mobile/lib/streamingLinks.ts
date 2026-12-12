import { Linking } from "react-native";
import type { WatchProvider } from "@seenlist/types";

/**
 * "ONDE ASSISTIR" ABRE O APP DO SERVIÇO (2026-12-11, a pedido — "quero apenas
 * que abra os apps certos, nem precisa ser exatamente no título").
 *
 * CAUSA do 1º teste (busca em `https://`): no iOS um link `https://` só abre o
 * app se o PRÓPRIO app declarar aquele caminho como link universal; os
 * caminhos de busca não eram declarados e o link caía no Safari. Agora o toque
 * abre o APP (não uma página): tenta, em ordem, os endereços do app e, por
 * último, a página inicial do serviço.
 *
 * Como funciona: `Linking.openURL` com um esquema próprio do app (ex.:
 * `nflx://`) abre o app se estiver instalado e REJEITA se não estiver (não
 * precisa de `LSApplicationQueriesSchemes`, que só vale pra `canOpenURL`); aí
 * segue pro próximo endereço da lista, e o último (`https`) cai no navegador
 * se o app não existir. Não há registro público dos esquemas dos apps: os
 * endereços abaixo vêm de guias públicos (Netflix `nflx://`, Prime Video
 * `app.primevideo.com`, HBO Max `hbomax://`, Crunchyroll `crunchyroll://`,
 * Apple TV `videos://`, YouTube `youtube://`) e os demais são tentativas
 * seguras (se o esquema não existir, o iOS só recusa e o código segue).
 * Provedor fora da tabela NÃO é tocável (sem endereço certo, melhor não
 * prometer abrir nada). Só um teste no aparelho confirma qual abre o app.
 *
 * Chaves = `provider_id` do TMDB (região BR).
 */
const APP_LINKS: Record<number, string[]> = {
  8: ["nflx://", "https://www.netflix.com"], // Netflix
  1796: ["nflx://", "https://www.netflix.com"], // Netflix (com anúncios)
  119: ["primevideo://", "aiv://", "https://app.primevideo.com"], // Amazon Prime Video
  9: ["primevideo://", "aiv://", "https://app.primevideo.com"], // Amazon Video
  337: ["disneyplus://", "https://www.disneyplus.com"], // Disney+
  1899: ["hbomax://", "max://", "https://play.max.com"], // Max
  384: ["hbomax://", "max://", "https://play.max.com"], // HBO Max
  350: ["videos://", "https://tv.apple.com"], // Apple TV+
  2: ["videos://", "https://tv.apple.com"], // Apple TV
  531: ["paramountplus://", "https://www.paramountplus.com"], // Paramount+
  283: ["crunchyroll://", "https://www.crunchyroll.com"], // Crunchyroll
  307: ["globoplay://", "https://globoplay.globo.com"], // Globoplay
  192: ["youtube://", "https://www.youtube.com"], // YouTube
};

/** O provedor tem endereço de app conhecido (senão o logo fica sem toque). */
export function hasStreamingAppLink(providerId: number): boolean {
  return providerId in APP_LINKS;
}

/** Abre o app do serviço; tenta cada endereço em ordem até um abrir. */
export async function openStreamingApp(provider: WatchProvider): Promise<void> {
  const urls = APP_LINKS[provider.id];
  if (!urls) return;
  for (const url of urls) {
    try {
      await Linking.openURL(url);
      return;
    } catch {
      // esse endereço não abriu (app não instalado / esquema desconhecido): segue pro próximo
    }
  }
  console.warn(`[streamingLinks] Nenhum endereço abriu para ${provider.name} (${provider.id})`);
}
