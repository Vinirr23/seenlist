import { Linking } from "react-native";
import type { WatchProvider } from "@seenlist/types";

/**
 * "ONDE ASSISTIR" TOCÁVEL (2026-12-11, opção 2 — "abre o app do serviço já
 * pesquisando o título").
 *
 * O TMDB NÃO devolve link direto pro título em cada serviço (a própria
 * documentação diz que não retorna deep links; links exatos só existem em
 * serviços pagos como Watchmode/JustWatch parceiro). Então o toque abre a BUSCA
 * do serviço com o nome do título: um toque a mais pro usuário, mas funciona
 * pra qualquer título sem custo.
 *
 * Só entram aqui endereços de busca que conheço com segurança; os demais
 * provedores caem na busca do JustWatch (a própria fonte do dado do TMDB), que
 * lista onde o título está. Se um serviço novo for prioridade, basta
 * acrescentar o `provider_id` do TMDB em `SEARCH_URLS`. Não testado em
 * aparelho: se o app do serviço abre direto ou cai no navegador depende do
 * serviço (links universais).
 */
const SEARCH_URLS: Record<number, (query: string) => string> = {
  8: (q) => `https://www.netflix.com/search?q=${q}`, // Netflix
  119: (q) => `https://www.primevideo.com/search?phrase=${q}`, // Amazon Prime Video
  9: (q) => `https://www.primevideo.com/search?phrase=${q}`, // Amazon Video
  350: (q) => `https://tv.apple.com/br/search?term=${q}`, // Apple TV+
  2: (q) => `https://tv.apple.com/br/search?term=${q}`, // Apple TV
  283: (q) => `https://www.crunchyroll.com/pt-br/search?q=${q}`, // Crunchyroll
};

const JUSTWATCH_SEARCH = (q: string) => `https://www.justwatch.com/br/busca?q=${q}`;

export function streamingSearchUrl(providerId: number, title: string): string {
  const query = encodeURIComponent(title.trim());
  return (SEARCH_URLS[providerId] ?? JUSTWATCH_SEARCH)(query);
}

/** Abre a busca do serviço pro título; se o aparelho recusar o link, tenta o JustWatch. */
export async function openStreamingSearch(provider: WatchProvider, title: string): Promise<void> {
  const query = encodeURIComponent(title.trim());
  try {
    await Linking.openURL(streamingSearchUrl(provider.id, title));
  } catch {
    try {
      await Linking.openURL(JUSTWATCH_SEARCH(query));
    } catch (error) {
      console.warn("[streamingLinks] Não foi possível abrir a busca do serviço", error);
    }
  }
}
