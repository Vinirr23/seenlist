import { useCallback, useEffect, useMemo, useState, useRef, type ReactNode } from "react";
import { View, ScrollView, RefreshControl, StyleSheet, InteractionManager } from "react-native";
import { useRouter, useFocusEffect } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import type { LibraryItem } from "@seenlist/types";
import { useLibraryItems } from "@/lib/useLibraryItems";
import { useUpcomingEpisodes } from "@/lib/useUpcomingEpisodes";
import { useViewModePreference } from "@/lib/useViewModePreference";
import { useDiscoverList } from "@/lib/useDiscoverList";
import { recalculateUpToDateSeriesCategoriesThrottled, prefetchSeriesDetails } from "@/lib/seriesDetails";
import { fetchNextEpisodesToWatchDetailed, type NextEpisodeToWatch } from "@/lib/nextEpisodeToWatch";
import { readNextEpisodesCache, saveNextEpisodesResult } from "@/lib/nextEpisodesCache";
import { coversAllIds, pendingMapFromCache } from "@/lib/nextEpisodesCacheCore";
import { useAuth } from "@/lib/auth/AuthProvider";
import { useFirstRunTutorial } from "@/lib/firstRunTutorial";
import { useTabBarClearance } from "@/lib/useTabBarClearance";
import { useDockVisibility, useDockScrollToTop } from "@/lib/useDockVisibility";
import { Screen, Text, GlassTargetProvider, AmbientGlow } from "@/components/ui";
import { PosterGrid } from "@/components/media/PosterGrid";
import { SectionTitle } from "@/components/media/SectionTitle";
import { ViewAllButton } from "@/components/media/ViewAllButton";
import { ContinueWatchingListRow, ESPACO_ENTRE_CARDS } from "@/components/media/ContinueWatchingListRow";
import { ViewModeToggle } from "@/components/media/ViewModeToggle";
import { EmptyShelf } from "@/components/media/EmptyShelf";
import { EmptyLibraryHero } from "@/components/media/EmptyLibraryHero";
import { MemoryGameFab } from "@/components/games/MemoryGameFab";
import { DiscoverCarousel } from "@/components/explore/DiscoverCarousel";
import { PageError } from "@/components/media/PageError";
import { UpcomingEpisodeCard } from "@/components/media/UpcomingEpisodeCard";
import { UpcomingEpisodeCardSkeleton } from "@/components/media/UpcomingEpisodeCardSkeleton";
import { LibraryGridSkeleton } from "@/components/media/LibraryGridSkeleton";
import { LibraryListSkeleton } from "@/components/media/LibraryListSkeleton";
import { HomeTabs, type HomeTab } from "@/components/media/HomeTabs";
import { HOME_GLOW_BLOBS } from "@/lib/glowBlobs";
import { useTranslation } from "@/lib/i18n/LocaleProvider";
import { translateDayLabel } from "@/lib/i18n/dayLabels";
import { colors, spacing } from "@/lib/theme";

const CONTINUE_LIMIT = 8;

/** 2026-11-22 (opção A) — respiro entre "Home pronta" e o início do recálculo pesado de categorias. */
const RECALC_START_DELAY_MS = 1500;

/**
 * A PEDIDO (2026-09-30 — "quero que apareça por ordem de última
 * alteração e novo episódio lançado") — pega a data mais recente
 * entre `updatedAt` ("você mexeu na série": marcar episódio, mudar
 * status) e `lastNewEpisodeAt` ("saiu episódio novo": só carimbado
 * quando o recálculo automático detecta um aumento de verdade na
 * contagem de episódios — ver `lib/seriesDetails.ts` e a migration
 * `20260930000000_series_status_last_new_episode.sql`). O que for mais
 * recente, dos dois motivos, decide a posição dentro do mesmo grupo de
 * status.
 */
function mostRecentActivityAt(item: LibraryItem): string {
  const lastNewEpisodeAt = item.lastNewEpisodeAt;
  return lastNewEpisodeAt && lastNewEpisodeAt > item.updatedAt ? lastNewEpisodeAt : item.updatedAt;
}

/** A PEDIDO (2026-09-30, ver comentário completo em `lib/useLibraryItems.ts`) — mesmo atraso de retry, usado aqui pra `loadNextEpisodes`. */
const RETRY_DELAY_MS = 2500;

/**
 * A PEDIDO — seção "Faz um tempo que você não assiste". Série que
 * está em "Assistindo" mas sem NENHUM episódio marcado há 2 semanas
 * desce automaticamente de "Continue assistindo" pra essa seção
 * separada, mais abaixo.
 *
 * Usa `lastActivityAt` (não `updatedAt`): esse campo já reflete o
 * episódio mais recente REALMENTE assistido, não só a última vez que
 * o status mudou — é o que faz "faz um tempo que você não assiste"
 * significar o que promete. Sem botão nenhum e sem tela própria (a
 * pedido) — a seção só aparece quando tem algo nela, e some sozinha
 * quando a pessoa volta a assistir.
 */
const STALE_AFTER_DAYS = 14;

/**
 * TASK-091 — primeira tela de conteúdo real do app nativo (depois da
 * fundação). Porta o essencial de `SeriesHome.tsx` +
 * `MinhaListaSection.tsx` do web: sub-abas (agora via `HomeTabs`
 * compartilhado, TASK-092), "Continue assistindo" (status "watching",
 * os 8 mais recentes) com pôster/progresso de verdade vindos do
 * Supabase, e os 3 atalhos que no web abrem telas dedicadas (aqui,
 * telas empilhadas dentro da própria aba — ver `_layout.tsx`).
 *
 * Fora do escopo desta leva, de propósito, na época: a sub-aba "Em
 * breve" (TASK-119, já construída depois) e a tela de detalhes da
 * série (também já construída depois).
 */
export default function SeriesHomeScreen() {
  const router = useRouter();
  const tabBarClearance = useTabBarClearance();
  // NOVO (a pedido, 2026-10-16 — "em todas as telas adiciona a barra de
  // navegações o esconder ao rolar") — as duas `ScrollView` desta tela
  // ("Minha Lista"/"Em breve") ficam SEMPRE montadas (ver comentário de
  // `jaMontouMinhaLista`/`jaMontouEmBreve` — só trocam de `style.hidden`,
  // nunca desmontam), então cada uma já preserva sua própria posição de
  // rolagem ao trocar de aba — por isso NÃO zera a barra na troca de aba
  // aqui (diferente de `movies.tsx`, que desmonta/remonta a lista).
  const { reportDockScroll } = useDockVisibility();
  const [tab, setTab] = useState<HomeTab>("minha-lista");
  // NOVO (2026-12-01) — tocar em "Séries" no dock com a aba já ativa rola a sub-aba VISÍVEL pro topo (as duas ScrollViews ficam montadas, a inativa em `display: none`).
  const minhaListaScrollRef = useRef<ScrollView>(null);
  const emBreveScrollRef = useRef<ScrollView>(null);
  useDockScrollToTop("series", () => {
    (tab === "minha-lista" ? minhaListaScrollRef : emBreveScrollRef).current?.scrollTo({ y: 0, animated: true });
  });
  /**
   * CORREÇÃO DE RAIZ (2026-09-17, reportado — "mudar de tabs ainda
   * trava", igual ao mesmo bug já corrigido em `series/[id].tsx`
   * nesta mesma sessão) — o `tab === "minha-lista" ? (<ScrollView>) :
   * (<ScrollView>)` mais abaixo DESMONTAVA a árvore inteira da aba que
   * saía de vista e MONTAVA do zero a que entrava, a cada troca —
   * caro pra "Minha Lista" (grade/lista de séries, cards com pôster) e
   * pra "Em breve" (trilha + cards de episódio). Mesmo padrão da
   * correção irmã: cada aba monta UMA vez (na primeira vez que é
   * aberta) e depois só alterna visibilidade via `display: none`
   * (`styles.hidden`) — nunca mais desmonta content já carregado.
   * "Minha Lista" já nasce montada (é a aba inicial); "Em breve" só
   * monta quando o usuário abre ela pela primeira vez.
   */
  const [jaMontouMinhaLista, setJaMontouMinhaLista] = useState(true);
  const [jaMontouEmBreve, setJaMontouEmBreve] = useState(false);
  useEffect(() => {
    if (tab === "minha-lista") setJaMontouMinhaLista(true);
    else setJaMontouEmBreve(true);
  }, [tab]);
  /**
   * ACHADO DE PERFORMANCE (a pedido — "Séries busca a biblioteca 2x
   * toda abertura", confirmado com `adb logcat` em aparelho real) —
   * `skipInitialLoad`/`skipFocusRefetch` desligam a busca automática
   * própria do hook: o `useFocusEffect` logo abaixo (que já existia,
   * pra recalcular categorias ANTES de rebuscar) passa a ser o ÚNICO
   * disparador de busca desta tela, em vez de competir com uma
   * segunda busca automática do hook rodando por baixo. Ver comentário
   * completo em `lib/useLibraryItems.ts`.
   */
  const { items, isLoading, isError, refreshing, refetch, refetchSilently } = useLibraryItems({
    skipInitialLoad: true,
    skipFocusRefetch: true,
  });

  /**
   * 2026-11-22 (opção A) — a busca de rede de "Em breve" deixou de disparar
   * junto com a abertura do app. Ela começa (a) quando a aba "Em breve" é
   * aberta — aí na faixa "interactive", é o que a pessoa está olhando — ou
   * (b) como pré-busca de fundo (faixa "bulk") quando a lista principal da
   * Home já está pronta (ver o efeito de foco abaixo). O cache local de "Em
   * breve" continua sendo desenhado na hora, sem rede.
   */
  const [upcomingPrefetchReady, setUpcomingPrefetchReady] = useState(false);
  const upcoming = useUpcomingEpisodes({
    enabled: upcomingPrefetchReady || tab !== "minha-lista",
    background: tab === "minha-lista",
  });
  const { viewMode, setViewMode, isReady: viewModeReady } = useViewModePreference("series-library");
  const { t, locale } = useTranslation();
  const { session } = useAuth();
  const userId = session?.user?.id;
  /**
   * TUTORIAL DE PRIMEIRO ACESSO (2026-12-08, mockup A + C aprovado) — a aba Séries é a primeira
   * tela depois do login, então é aqui que se decide, UMA vez por usuário, se a conta é elegível
   * (regra atual: qualquer conta, a cada login) e se abre o carrossel (`/tutorial`).
   * Ver `lib/firstRunTutorial.ts`.
   */
  const tutorial = useFirstRunTutorial();
  const tutorialPushedRef = useRef(false);
  const { ready: tutorialReady, decided: tutorialDecided, eligible: tutorialEligible, decideEligibility } = tutorial;
  const carouselSeen = tutorial.seen.carousel;
  useEffect(() => {
    if (!tutorialReady) {
      // Sessão encerrada (marcas apagadas): libera para abrir o carrossel no próximo login.
      tutorialPushedRef.current = false;
      return;
    }
    if (isLoading || !items) return;
    if (!tutorialDecided) {
      // Regra do usuário: qualquer conta, a cada login (não só biblioteca vazia).
      decideEligibility(true);
      return;
    }
    if (tutorialEligible && !carouselSeen && !tutorialPushedRef.current) {
      tutorialPushedRef.current = true;
      router.push("/tutorial");
    }
  }, [tutorialReady, tutorialDecided, tutorialEligible, carouselSeen, decideEligibility, isLoading, items, router]);
  /**
   * PORTE DO WEB (2026-09-03, auditoria "implementar tudo que não
   * envolve redesign" — item "empty state") — `MinhaListaSection.tsx`
   * do web mostra a fileira "Populares no SeenList" (`PopularMediaRow`,
   * `trending_series`) embaixo do card vazio quando "Continue
   * assistindo" está zerado. Aqui reaproveita 100% do que já existe
   * (mesmo `DiscoverCarousel`/`useDiscoverList` do Explorar — nenhum
   * componente novo), só sem a ilustração/`EmptyLibraryHero` (isso é
   * visual/redesign, fora do escopo desta leva).
   */
  const trendingSeries = useDiscoverList("trending_series");

  /**
   * ESTABILIZADO (2026-09-17, réplica do fix do Perfil — "pode
   * replicar nas outras abas") — este título é passado como `title`
   * (um elemento JSX) pro `DiscoverCarousel`, agora memoizado
   * (`memo()`, ver `DiscoverCarousel.tsx`) — sem fixar a identidade
   * dele aqui com `useMemo`, um elemento NOVO seria criado a cada
   * render desta tela (o JSX inline sempre é um objeto novo), e o
   * `memo()` do carrossel nunca teria props "iguais" pra comparar.
   * Os dois lugares que usam essa fileira (biblioteca vazia / tudo em
   * dia) compartilham o mesmo título — um `useMemo` só, reaproveitado.
   */
  const popularSeriesTitle = useMemo<ReactNode>(
    () => (
      <View style={styles.flameTitleRow}>
        <Ionicons name="flame" size={16} color={colors.primary} />
        <Text variant="subtitle" style={{ color: colors.primary }}>
          {t("seriesHome.popularSeries")}
        </Text>
      </View>
    ),
    [t]
  );

  /**
   * CORREÇÃO (2026-10-01, evitar erro de "usado antes de declarado") —
   * `loadNextEpisodes` só é definido mais abaixo (depende de
   * `listNeedingEpisodes`, calculado depois de `items` chegar), mas
   * precisa ser chamado por ESTE `useFocusEffect`, que vem antes no
   * arquivo. Referenciar `loadNextEpisodes` direto aqui (antes de ele
   * existir) quebraria em tempo de execução (erro de JavaScript
   * "Cannot access before initialization"). Um ref resolve: ele É
   * declarado aqui (sem problema, é só um objeto mutável vazio no
   * começo) e só GANHA o valor de verdade depois, no efeito logo após
   * a definição de `loadNextEpisodes` — sem precisar mover nenhum bloco
   * de lugar no arquivo.
   */
  const loadNextEpisodesRef = useRef<() => Promise<void>>(() => Promise.resolve());

  /**
   * TASK-143/151 — toda vez que a aba Séries ganha foco, recalcula
   * sozinho se alguma série "Em dia" ganhou episódio novo desde a
   * última vez (sem precisar marcar nada manualmente) — depois busca
   * a biblioteca de novo, EM SILÊNCIO (`refetchSilently`, não
   * `refetch`) — usar `refetch` aqui ativava sem querer o spinner de
   * "puxar pra atualizar", mesmo sem ninguém ter puxado nada.
   *
   * PERFORMANCE (achado real, mesmo do web — "Home lenta") — usa a
   * versão com limite de 1x/dia (`...Throttled`, ver
   * `lib/seriesDetails.ts`) em vez da função crua: sem isso, essa
   * checagem pesada rodava do zero a CADA foco da aba, não só ao
   * montar.
   */
  useFocusEffect(
    useCallback(() => {
      /**
       * CORREÇÃO DE CAUSA RAIZ (2026-09-30 — bug real reportado: "2
       * séries chegaram notificação de episódio novo, apareceram em
       * 'Ver tudo' mas não em Home/Séries") — antes, esta busca só
       * rodava DEPOIS de `recalculateUpToDateSeriesCategoriesThrottled()`
       * terminar (`.then(() => refetchSilently())`). Só que quem
       * detecta episódio novo e grava o status certo no banco é o job
       * do SERVIDOR (`supabase/functions/daily-status-recalc` +
       * `check-new-releases`) — na hora que a notificação chega, o
       * banco já está correto. O recálculo daqui é client-side e
       * redundante nesse caso (só existe pra pegar o que o servidor
       * ainda não cobriu), mas faz várias chamadas à API do TMDB em
       * lotes (`recalculateUpToDateSeriesCategories`, ver
       * `lib/seriesDetails.ts`) — bem mais lento que a busca pura da
       * biblioteca. Encadeado do jeito antigo, a Home ficava mostrando
       * o cache antigo até esse recálculo pesado terminar, enquanto
       * qualquer outra tela que busca a biblioteca "pura" (ex.: "Ver
       * tudo", `continue-assistindo.tsx`) já mostrava certo na hora —
       * exatamente o sintoma reportado.
       *
       * Corrigido buscando a biblioteca IMEDIATAMENTE (já reflete
       * qualquer atualização feita pelo servidor, sem esperar nada) e
       * rodando o recálculo em paralelo, por trás — ele busca de novo
       * ao terminar só pra pegar o caso raro em que ELE (e não o
       * servidor) foi quem promoveu alguma série, sem bloquear a
       * exibição inicial.
       */
      const libraryFetch = refetchSilently();
      /**
       * CORREÇÃO DE CAUSA RAIZ (2026-10-01, bug real reportado — "marco
       * ou desmarco episódio na tela de detalhes da série, não muda na
       * Home/Séries") — faltava aqui. Este foco já rebuscava a
       * BIBLIOTECA (`refetchSilently`, acima — status/categoria de cada
       * série), mas nunca o "próximo episódio pra assistir" de cada
       * card (`loadNextEpisodes`, que alimenta `nextEpisodes` — número/
       * nome do episódio mostrado no `ContinueWatchingListRow`). Essa
       * busca só rodava sozinha quando o CONJUNTO de séries precisando
       * de episódio mudava de identidade (efeito logo abaixo, preso a
       * `listNeedingEpisodes` via `loadNextEpisodes`) — marcar/desmarcar
       * um episódio na tela de detalhes troca QUAL episódio está
       * pendente, mas a série continua precisando de um (mesmo
       * conjunto, mesma identidade), então aquele efeito nunca disparava
       * de novo sozinho ao voltar pra Home. Agora o foco força a busca
       * também, igual já fazia com a biblioteca.
       */
      const nextEpisodesFetch = loadNextEpisodesRef.current();
      /**
       * 2026-11-22 (opção A — "Home utilizável antes do recálculo") — o
       * recálculo de categorias (pesado: dezenas de chamadas de catálogo)
       * não dispara mais junto com a abertura. Só começa DEPOIS que (1) a
       * biblioteca desta abertura (e a busca de próximos episódios que o
       * foco dispara) terminou de carregar, (2) as animações/interações em andamento acabaram
       * (`InteractionManager`) e (3) passou um respiro curto
       * (`RECALC_START_DELAY_MS`) — a Home já está desenhada e responsiva.
       *
       * Sair da tela antes disso cancela o início (a próxima volta agenda de
       * novo). Voltar à tela, trocar de aba ou reabrir o app NÃO dispara
       * recálculo repetido: o `...Throttled` só deixa passar 1 execução por
       * vez e 1 a cada 2 h por usuário (ver `lib/recalcRunner.ts`). A
       * biblioteca só é rebuscada se o recálculo de fato regravou algo
       * (`"wrote"`) — antes rebuscava SEMPRE, até quando o recálculo era
       * pulado pelo intervalo mínimo.
       */
      let cancelled = false;
      let startTimer: ReturnType<typeof setTimeout> | null = null;
      let interaction: { cancel: () => void } | null = null;
      Promise.all([libraryFetch.catch(() => undefined), nextEpisodesFetch.catch(() => undefined)]).then(() => {
        if (cancelled) return;
        interaction = InteractionManager.runAfterInteractions(() => {
          if (cancelled) return;
          setUpcomingPrefetchReady(true);
          startTimer = setTimeout(() => {
            if (cancelled) return;
            recalculateUpToDateSeriesCategoriesThrottled()
              .then((outcome) => {
                if (outcome === "wrote") refetchSilently();
              })
              .catch((error) => {
                console.error("[SeriesHomeScreen] Falha ao recalcular categorias em foco", error);
              });
          }, RECALC_START_DELAY_MS);
        });
      });
      return () => {
        cancelled = true;
        if (startTimer) clearTimeout(startTimer);
        interaction?.cancel();
      };
    }, [refetchSilently])
  );

  /**
   * CORREÇÃO (bug real, reportado — "Tanya the Evil assistindo, mas
   * não aparece na Home") — "Em dia" (`up_to_date`) é um status
   * PRÓPRIO, separado de "watching". Filtrando só "watching" aqui,
   * uma série que passou a "Em dia" (episódios em dia com o que já
   * saiu) sumia de "Continue assistindo" até `recalculateUpToDate-
   * SeriesCategories` (chamado ao focar a aba) promovê-la de volta
   * pra "watching" quando saísse episódio novo — nesse meio tempo,
   * se a série tivesse QUALQUER pendência real (ex.: episódio
   * lançado mas ainda não processado pelo recálculo), ela ficava
   * invisível na Home mesmo aparecendo em "Assistindo" no Perfil
   * (que lista por status puro, sem essa lacuna). Mesma correção já
   * aplicada no web (`MinhaListaSection.tsx`).
   *
   * CORREÇÃO #2 (2026-09-03 — auditoria "implementar tudo que não
   * envolve redesign", achado real: o modo GRADE nunca recebeu esta
   * mesma correção) — até aqui, só o modo LISTA incluía "Em dia" com
   * pendência real; o modo GRADE continuava filtrando só "watching",
   * excluindo TODA série "Em dia" de propósito (mesmo bug que o web
   * já teve e corrigiu — "Bleach aparece na lista e não na grade",
   * ver `ContinueWatchingPosterGrid.tsx`/`UpToDateGate` no web). Como
   * o mobile já busca o "próximo episódio pendente" de cada série
   * pra montar o card completo da lista (`fetchNextEpisodesToWatch`,
   * abaixo), a correção mais simples e sem duplicar a regra é usar
   * ESSE MESMO resultado como o "portão": os dois modos agora
   * compartilham a mesma seleção (`continueWatching`, uma lista só,
   * nunca mais duas calculadas em separado) e a grade só exibe uma
   * série "Em dia" quando ela também aparece no mapa de próximos
   * episódios pendentes — exatamente a mesma checagem que o card da
   * lista já fazia pra decidir se mostra ou não.
   */
  /**
   * A PEDIDO — "Faz um tempo que você não assiste": corte por
   * `lastActivityAt` (episódio realmente assistido), 14 dias. Feito
   * ANTES das listas de "Continue assistindo" porque as duas
   * precisam desse mesmo corte pra não mostrar a mesma série nas
   * duas seções.
   */
  const { recentSeries, staleSeries } = useMemo(() => {
    const cutoff = Date.now() - STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
    const allSeries = (items ?? []).filter((item) => item.mediaType === "series");
    const recent: LibraryItem[] = [];
    const stale: LibraryItem[] = [];

    for (const item of allSeries) {
      // Só "watching" pode ficar parada — "Em dia" não tem nada
      // pendente pra assistir, então não faz sentido cobrar.
      const isStale = item.status === "watching" && new Date(item.lastActivityAt).getTime() < cutoff;
      (isStale ? stale : recent).push(item);
    }

    stale.sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
    return { recentSeries: recent, staleSeries: stale };
  }, [items]);

  /**
   * CORREÇÃO DE DESEMPENHO (2026-09-27, auditoria de performance —
   * item 5 da Etapa 1B: "Home Séries — staleSeries sem limite") —
   * `staleSeries` (seção "Continue de onde parou", logo abaixo) nunca
   * teve limite nenhum aqui: toda série "Assistindo" parada há 14+
   * dias entra, sem corte — diferente de `continueWatching` (que já
   * tinha `CONTINUE_LIMIT`, ver acima) e é desenhada dentro de um
   * `ScrollView` comum (`PosterGrid` no modo grade é só uma `View` com
   * TODOS os itens montados, sem nenhuma virtualização própria; no
   * modo lista, `.map()` monta um `ContinueWatchingListRow` por item,
   * também todos de uma vez) — com biblioteca grande, dezenas de
   * cards montados de uma vez só pra abrir a Home.
   *
   * Confirmado com o usuário (pergunta direta, já que não existia
   * nenhuma rota "Ver tudo" pra esta seção e esconder conteúdo sem
   * forma de acessá-lo depois é proibido): a decisão foi replicar o
   * MESMO padrão já usado em "Continue assistindo" — limite na Home
   * (`CONTINUE_LIMIT`, mesmo valor) + nova rota
   * `/series/continue-de-onde-parou` (`ContinueWhereYouLeftOffAllScreen`)
   * com a lista completa, virtualizada (`FlatList`, mesmo padrão de
   * `continue-assistindo.tsx`). Nenhum item fica inacessível — só sai
   * do corte fixo da Home.
   */
  const visibleStaleSeries = useMemo(() => staleSeries.slice(0, CONTINUE_LIMIT), [staleSeries]);

  /**
   * CORREÇÃO (bug real, reportado com print — Tomb Raider King,
   * "De Caipira a Mestre Espadachim" etc. aparecendo na grade mas
   * sumindo no modo lista) — mesmo bug já corrigido no web antes
   * (comentário lá cita os mesmos exemplos: "Tanya the Evil, Daemons
   * do Reino das Sombras e Rick and Morty"), nunca portado pra essa
   * segunda parte da correção no mobile. O filtro já incluía "Em
   * dia" aqui, mas a ORDENAÇÃO continuava numa camada só (só por
   * `updatedAt`) — uma série "Em dia" mexida recentemente (sem
   * episódio pendente pra assistir agora) competia pelas mesmas 8
   * vagas com uma série "Assistindo" de verdade (que TEM episódio
   * pendente), podendo empurrar essa pra fora do corte. Ordenação em
   * duas camadas, igual ao web: primeiro por status (watching
   * sempre antes de up_to_date), dentro de cada grupo por
   * `updatedAt` — uma série com episódio pendente de verdade nunca
   * mais perde vaga pra uma que talvez nem tenha nada pra mostrar.
   */
  /**
   * A PEDIDO (2026-09-29, "o botão 'ver tudo' sempre aparece, quero que
   * só apareça quando a lista tiver mais do que o limite que existe")
   * — a lista ordenada e filtrada, SEM o corte de `CONTINUE_LIMIT`
   * ainda: precisa dela pra saber se sobrou algo além do que a Home já
   * mostra (só o `.length` importa pro botão "Ver tudo" abaixo —
   * `continueWatchingAll` nunca é usada pra desenhar nada na tela).
   */
  const continueWatchingAll = useMemo(() => {
    return recentSeries
      .filter((item) => item.status === "watching" || item.status === "up_to_date")
      .sort((a, b) => {
        if (a.status !== b.status) return a.status === "watching" ? -1 : 1;
        return mostRecentActivityAt(b).localeCompare(mostRecentActivityAt(a));
      });
  }, [recentSeries]);
  const continueWatching = useMemo(() => continueWatchingAll.slice(0, CONTINUE_LIMIT), [continueWatchingAll]);

  /**
   * TASK-145 — busca o "próximo episódio pendente" de cada série de
   * "Continue assistindo"/"Faz um tempo que você não assiste". Usado
   * pelo modo LISTA pra montar o card completo, e (2026-09-03) também
   * pelo modo GRADE, como "portão" pra decidir se uma série "Em dia"
   * tem pendência real — ver comentário grande acima de
   * `continueWatching`.
   */
  const [nextEpisodes, setNextEpisodes] = useState<Map<number, NextEpisodeToWatch>>(new Map());
  /**
   * TASK-176 (achado real, a pedido — "mostra o cartão antigo por
   * uns segundos, depois troca pro novo") — sem isso, não dava pra
   * distinguir "ainda buscando o próximo episódio" de "buscou e essa
   * série genuinamente não tem nenhum pendente" — os dois casos
   * pareciam a mesma coisa (`nextEpisodes.get(item.id)` undefined),
   * então a lista caía no cartão simples (`MediaListRow`) por engano
   * enquanto os dados certos ainda estavam a caminho, e só trocava
   * pro cartão completo (`ContinueWatchingListRow`) quando a busca
   * terminava — visível como uma "atualização" incômoda.
   */
  const [nextEpisodesLoaded, setNextEpisodesLoaded] = useState(false);

  /**
   * CORREÇÃO (2026-09-04, reportado — "marcou, fez a animação de
   * assistido, mas não fez a animação deslizando sutil pra cima") —
   * espelha `layoutActive`/`onTransitionActiveChange` de
   * `MinhaListaSection.tsx` (web): o `layout` do Reanimated (ver
   * `ContinueWatchingListRow.tsx`) precisa ficar ligado nas linhas
   * IRMÃS enquanto QUALQUER uma delas está de fato animando (confirmando
   * ou saindo), pra elas reposicionarem suavemente quando uma sai da
   * lista — e desligado no resto do tempo (mesmo raciocínio do web:
   * deixar ligado sempre, parado, seria trabalho à toa nas duas listas
   * inteiras só "de prontidão"). Contador, não booleano simples — mais
   * de uma linha pode estar animando ao mesmo tempo (nada impede tocar
   * em duas séries diferentes em sequência rápida).
   */
  const [activeTransitionCount, setActiveTransitionCount] = useState(0);
  const handleTransitionActiveChange = useCallback((active: boolean) => {
    setActiveTransitionCount((count) => Math.max(0, count + (active ? 1 : -1)));
  }, []);
  const layoutActive = activeTransitionCount > 0;

  /**
   * A PEDIDO — a seção "Faz um tempo que você não assiste" usa o
   * MESMO card completo do "Continue assistindo"
   * (`ContinueWatchingListRow`: código do episódio, selo NOVO/MAIS
   * RECENTE, botão de check rápido) — antes usava um card simples
   * só com progresso, visualmente inconsistente com o resto da tela.
   * Por isso a busca de "próximo episódio pendente" precisa cobrir
   * as duas listas, não só a de cima.
   *
   * CORREÇÃO (2026-09-03, ver comentário grande acima de
   * `continueWatching`) — antes só buscava no modo LISTA
   * (`viewMode === "list" ? ... : []`); agora busca SEMPRE, porque o
   * modo GRADE também depende deste mesmo resultado pra decidir se
   * uma série "Em dia" tem pendência real (o "portão").
   */
  /*
   * CORREÇÃO DE DESEMPENHO (2026-09-27, Etapa 1B, item 5) — busca o
   * "próximo episódio pendente" só das séries de fato exibidas na
   * Home (`visibleStaleSeries`, com o corte novo), não da lista
   * `staleSeries` inteira — mesmo princípio já aplicado a
   * `continueWatching` (que também já entra aqui só com o corte de
   * `CONTINUE_LIMIT`, nunca a lista completa).
   */
  const listNeedingEpisodes = useMemo(
    () => [...continueWatching, ...visibleStaleSeries],
    [continueWatching, visibleStaleSeries]
  );

  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-09-04 — "tudo em dia mostra espaço em
   * branco", auditoria web-vs-mobile) — mesmo raciocínio de
   * `visibleContinueWatching` do web (`MinhaListaSection.tsx`): a
   * checagem `continueWatching.length === 0` logo abaixo só olha o
   * STATUS bruto ("watching"/"up_to_date"), não se existe pendência de
   * verdade. Sem este cálculo centralizado, cada série "Em dia" sem
   * episódio pendente real (`nextEpisodes` não tem entrada pra ela)
   * passava pelo primeiro filtro (achava que tinha conteúdo) e só
   * desaparecia DEPOIS, dentro do modo grade (`PosterGrid`, filtro
   * inline) ou dentro de cada `ContinueWatchingListRow` (que retorna
   * `null` sozinho) — se TODAS as séries caíssem nesse caso ao mesmo
   * tempo, a seção inteira ficava sem nenhum card E sem nenhuma
   * mensagem, só espaço em branco. Calculado uma vez só, reaproveitado
   * pela checagem de vazio de verdade e pelo modo grade.
   *
   * CORREÇÃO DE CAUSA RAIZ (2026-09-30, bug real reportado com print —
   * Outlander saiu do modo LISTA mas continuou aparecendo no modo
   * GRADE) — tinha `item.status === "watching" || nextEpisodes.has(item.id)`:
   * uma série "watching" sempre passava por aqui, tivesse pendência
   * real ou não. No modo lista isso não dava pra notar porque o
   * próprio `ContinueWatchingListRow` se autoesconde quando
   * `nextEpisode` é nulo — mas o modo grade (`PosterGrid`/
   * `PosterGridItem`) não tem NENHUMA trava desse tipo, então a série
   * continuava sendo desenhada ali mesmo sem episódio pendente de
   * verdade. Raiz: o "OR" tornava a checagem de pendência opcional
   * pra série "watching". Removido — agora as duas listas usam
   * exatamente o mesmo critério (`nextEpisodes.has`), sem bypass.
   */
  const visibleContinueWatching = useMemo(
    () => continueWatching.filter((item) => nextEpisodes.has(item.id)),
    [continueWatching, nextEpisodes]
  );

  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-09-30, mesmo fix acima) — a seção
   * "Faz um tempo que você não assiste" tinha o mesmo buraco: o modo
   * GRADE (`<PosterGrid items={visibleStaleSeries}>`) desenhava
   * `visibleStaleSeries` cru, sem nenhum filtro de pendência real —
   * só o modo LISTA ficava protegido (mesmo autoesconde do
   * `ContinueWatchingListRow`). Usado SÓ pelo modo grade desta seção;
   * o modo lista continua usando `visibleStaleSeries` sem filtro
   * (o autoesconde do card já resolve lá).
   */
  const visiblePendingStaleSeries = useMemo(
    () => visibleStaleSeries.filter((item) => nextEpisodes.has(item.id)),
    [visibleStaleSeries, nextEpisodes]
  );

  /**
   * CAUSA RAIZ do "a tela atualiza em vez da animação" (2026-09-09,
   * achada nos 28 quadros do vídeo: entre marcar e a lista voltar,
   * TODOS os cards viram caixas vazias por ~1 segundo).
   *
   * Não era a animação — era o esqueleto. Marcar um episódio chama
   * `loadNextEpisodes()`, que zerava `nextEpisodesLoaded`; e a tela
   * troca a lista INTEIRA por `<LibraryListSkeleton />` enquanto ele
   * for falso. Ou seja: toda remarcação recarregava a tela na cara do
   * usuário, e qualquer animação de layout ficava invisível debaixo
   * disso.
   *
   * O web não tem isso porque lá o refetch mantém os dados anteriores
   * na tela enquanto busca (React Query) — o esqueleto só aparece
   * quando não há NADA pra mostrar.
   *
   * Mesma regra aqui: o esqueleto é só da PRIMEIRA carga. Depois dela,
   * as buscas seguintes acontecem em silêncio, com a lista atual no
   * lugar — que é o que deixa o colapso do card e o deslize dos de
   * baixo aparecerem.
   */
  const jaCarregouEpisodiosRef = useRef(false);
  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-09-30, mesmo achado de
   * `lib/useLibraryItems.ts` — ver comentário completo lá) — essa
   * busca também engolia qualquer falha de rede em silêncio, sem
   * tentar de novo. Como o modo GRADE depende inteiramente deste
   * resultado pra decidir se uma série tem pendência real (desde a
   * correção do bug do Outlander, 2026-09-30), uma falha passageira
   * aqui podia fazer a série sumir da grade inteira até o próximo
   * foco/puxar — mesmo sintoma "aparece/some" relatado. Uma única
   * tentativa automática, mesmo atraso do `useLibraryItems`.
   */
  const nextEpisodesRetryTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  useEffect(() => {
    return () => {
      unmountedRef.current = true;
      if (nextEpisodesRetryTimeoutRef.current) clearTimeout(nextEpisodesRetryTimeoutRef.current);
    };
  }, []);

  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-10-01, bug real reportado — "card
   * demora a sumir, lista pula pra cima sem suavidade" ao marcar
   * episódio) — antes devolvia `void`: `ContinueWatchingListRow` não
   * tinha como saber QUANDO esta busca terminava de verdade, então
   * apostava num tempo fixo pra desligar a animação de "linhas de
   * baixo deslizam suavemente" — numa rede mais lenta (ou com mais
   * buscas concorrentes ao mesmo tempo, caso real desde o fix de
   * "Home não espera mais o recálculo", que já dispara uma busca ao
   * focar), o tempo fixo vencia antes da busca de verdade, e a lista
   * dava um salto seco. Agora devolve a Promise de verdade (nos 3
   * casos: sem nada pra buscar, sucesso, e depois do retry) — ver uso
   * em `handleMarkedWatched`, abaixo, e o comentário completo em
   * `ContinueWatchingListRow.tsx`.
   */
  const loadNextEpisodes = useCallback(
    (isRetryAttempt = false): Promise<void> => {
      if (listNeedingEpisodes.length === 0) return Promise.resolve();
      if (!jaCarregouEpisodiosRef.current) setNextEpisodesLoaded(false);
      const requestedIds = listNeedingEpisodes.map((item) => item.id);
      /*
       * CACHE LOCAL (2026-11-20, a pedido — "informações quase instantâneas") —
       * só na PRIMEIRA carga: se o cache local já cobre TODAS as séries desta lista
       * (inclusive as que não têm pendência), desenha na hora com ele. A busca real
       * abaixo roda sempre e substitui tudo; o cache nunca decide nada sozinho.
       */
      // Fallback de série que FALHOU só na primeira carga da tela: depois de uma marcação do usuário o registro antigo pode estar desatualizado (mostraria de volta um episódio recém-assistido).
      const isFirstLoad = !jaCarregouEpisodiosRef.current;
      let fetchDone = false;
      if (!isRetryAttempt && !jaCarregouEpisodiosRef.current) {
        readNextEpisodesCache(userId, locale).then((cache) => {
          if (fetchDone || unmountedRef.current || jaCarregouEpisodiosRef.current) return;
          if (!coversAllIds(cache, requestedIds)) return;
          setNextEpisodes(pendingMapFromCache(cache, requestedIds));
          jaCarregouEpisodiosRef.current = true;
          setNextEpisodesLoaded(true);
        });
      }
      return fetchNextEpisodesToWatchDetailed(requestedIds, locale)
        .then(async ({ result, failedIds, ok }) => {
          fetchDone = true;
          // Grava o resultado real no cache. Série que FALHOU mantém o último registro conhecido (não some da tela por falha de rede).
          const merged = ok ? await saveNextEpisodesResult(userId, locale, requestedIds, result, failedIds) : null;
          const map = merged && isFirstLoad ? pendingMapFromCache(merged, requestedIds) : result;
          if (unmountedRef.current) return;
          setNextEpisodes(map);
          jaCarregouEpisodiosRef.current = true;
          setNextEpisodesLoaded(true);
        })
        .catch((error) => {
          console.error("[SeriesHomeScreen] Falha ao buscar próximos episódios", error);
          if (!isRetryAttempt) {
            return new Promise<void>((resolve) => {
              nextEpisodesRetryTimeoutRef.current = setTimeout(() => {
                if (!unmountedRef.current) loadNextEpisodes(true).then(resolve, resolve);
                else resolve();
              }, RETRY_DELAY_MS);
            });
          }
          jaCarregouEpisodiosRef.current = true;
          setNextEpisodesLoaded(true); // não trava no esqueleto pra sempre se der erro de novo — cai pro cartão simples
        });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [listNeedingEpisodes.map((i) => i.id).join(","), locale, userId]
  );

  useEffect(() => {
    loadNextEpisodes();
  }, [loadNextEpisodes]);

  // Mantém `loadNextEpisodesRef` (declarado lá em cima, antes do `useFocusEffect`) sempre apontando pra versão mais recente — ver comentário grande nele.
  useEffect(() => {
    loadNextEpisodesRef.current = loadNextEpisodes;
  }, [loadNextEpisodes]);

  /**
   * ESTABILIZADO (2026-09-17, réplica do fix do Perfil — "pode
   * replicar nas outras abas") — antes, cada `ContinueWatchingListRow`
   * (agora `memo()`, ver o componente) recebia uma função-seta NOVA
   * pra `onMarkedWatched` a cada render desta tela (`() => {
   * refetchSilently(); loadNextEpisodes(); }`, recriada dentro do
   * `.map()`) — isso sozinho já quebraria o `memo()` de todo card,
   * sempre. Como nenhum card precisa da sua PRÓPRIA identidade aqui
   * (é sempre a mesma ação: rebuscar biblioteca + próximos episódios),
   * um `useCallback` só, reaproveitado por todos, resolve — estável de
   * verdade agora que `refetchSilently` também é (correção de causa
   * raiz em `lib/useLibraryItems.ts`, mesma sessão).
   */
  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-10-01, ver comentário grande em
   * `loadNextEpisodes`, acima) — antes disparava as duas buscas sem
   * esperar nenhuma (`void`), então `ContinueWatchingListRow` não tinha
   * como saber quando eram concluídas de verdade. Agora devolve a
   * Promise das duas (`refetchSilently` já devolvia; `loadNextEpisodes`
   * passou a devolver também) — o card espera essa Promise antes de
   * desligar a animação de "linhas de baixo deslizam", eliminando o
   * salto seco quando a rede demora mais que o normal.
   */
  /**
   * CORREÇÃO DE DESEMPENHO (2026-10-01, a pedido — "pelo menos uns 3
   * segundos até carregar os dados" no slide do card) — as duas
   * buscas rodavam uma DEPOIS da outra (`await`/`await`), mas são
   * independentes: `refetchSilently` busca a BIBLIOTECA inteira
   * (`fetchLibraryItems`, em `useLibraryItems.ts`); `loadNextEpisodes`
   * busca o "próximo episódio" de cada série (`fetchNextEpisodesToWatch`,
   * TMDB + tabela `watched_episodes`) — nenhuma lê o resultado da
   * outra. `loadNextEpisodes` já usa a lista de séries (`listNeedingEpisodes`)
   * capturada no fechamento desta função no momento do toque, não o
   * que `refetchSilently` acabou de buscar — ou seja, rodar em
   * paralelo não muda ESSE comportamento (já era assim mesmo em
   * sequência: o React só troca a referência da função depois de
   * re-renderizar, não no meio do `await`). Com `Promise.all`, o
   * tempo total passa a ser o da busca mais lenta das duas, não a
   * SOMA das duas.
   */
  const handleMarkedWatched = useCallback(async () => {
    await Promise.all([refetchSilently(), loadNextEpisodes()]);
  }, [refetchSilently, loadNextEpisodes]);

  /**
   * A PEDIDO (auditoria — velocidade percebida) — pré-carrega, em
   * silêncio, o detalhe das 2 primeiras séries de "Continue
   * assistindo": são de longe as mais prováveis de serem tocadas, e
   * assim a tela abre sem espera nenhuma. Não é trabalho extra de
   * verdade — é a MESMA busca que aconteceria ao tocar, só
   * antecipada; se falhar, a tela busca normalmente depois.
   */
  useEffect(() => {
    for (const item of continueWatching.slice(0, 2)) {
      prefetchSeriesDetails(String(item.id), locale);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [continueWatching.map((i) => i.id).join(",")]);

  /*
   * CORREÇÃO (2026-09-10, reportado — "continue assistindo/switch de
   * grid e lista estão aparecendo na emptystate") — no web
   * (`MinhaListaSection.tsx`), o cabeçalho (título "Continue
   * assistindo" + alternância grade/lista) fica dentro de `{!isEmptyState
   * && (...)}` — ou seja, SOME nos dois estados vazios (nunca
   * adicionou nada, ou tudo em dia), porque o `EmptyLibraryHero` já
   * tem seu próprio título grande. Aqui o cabeçalho sempre renderizava,
   * incondicional, então aparecia flutuando sozinho em cima da
   * ilustração. `isEmptyState` cobre os DOIS branches vazios daqui
   * (`continueWatching.length === 0` e, depois de confirmado via
   * `nextEpisodesLoaded`, `visibleContinueWatching.length === 0`) —
   * web não precisa dessa separação em dois porque não tem o mesmo
   * `nextEpisodesLoaded` (o filtro de "tem pendência real" já vem
   * pronto de outra fonte lá).
   */
  /*
   * CORREÇÃO DE CAUSA RAIZ (2026-09-22, reportado com prints — "tudo em
   * dia" aparecia mesmo tendo séries reais em "Faz um tempo que você
   * não assiste"/"Continue de onde parou") — `isEmptyState` (acima)
   * nunca olhava `staleSeries`: ela só avalia a pool "recente"
   * (`continueWatching`/`visibleContinueWatching`), e `staleSeries` é
   * estruturalmente EXCLUÍDA dessa pool por definição (é o corte de 14
   * dias que a separa dela, ver `STALE_AFTER_DAYS` acima) — ou seja,
   * "não tem nada recente" sempre foi tratado como "não tem nada",
   * mesmo quando a seção de baixo tinha itens de verdade.
   *
   * `naoTemNadaRecente` é o `isEmptyState` de antes, sem mudança de
   * cálculo — só renomeado pra deixar claro que é sobre a pool
   * recente, não sobre a tela inteira. `isEmptyState` (o hero "Tudo em
   * dia"/"Biblioteca vazia" + fileira "Populares") só aparece quando
   * NÃO tem nada recente E também não tem nada em `staleSeries`.
   * `pularSecaoRecente` cobre o caso do meio: não tem nada recente,
   * mas tem stale — aí a seção "Continue assistindo" inteira (cabeçalho
   * + grade/lista + esqueleto) some, sem hero nenhum, e a tela vai
   * direto pra seção "Continue de onde parou" abaixo.
   */
  const naoTemNadaRecente =
    viewModeReady &&
    !isLoading &&
    (continueWatching.length === 0 || (nextEpisodesLoaded && visibleContinueWatching.length === 0));
  const temStale = staleSeries.length > 0;
  /**
   * CORREÇÃO DE CAUSA RAIZ (2026-12-10, a pedido — "mostra o título mesmo
   * quando nenhuma série dela tem episódio pendente") — `temStale` só olha o
   * STATUS ("Assistindo" parada há mais de 14 dias), não se existe episódio
   * pendente de verdade. Série "Assistindo" sem nada pra ver agora (esperando
   * episódio novo, ou status ainda não virou "Em dia") fazia: "Continue
   * assistindo" sumir (`pularSecaoRecente`), o hero "Tudo em dia" não
   * aparecer e sobrar só o título "Continue de onde parou" sem cards. Mesmo
   * critério já usado em "Continue assistindo" (`nextEpisodes.has`, via
   * `visiblePendingStaleSeries`). Enquanto a busca de pendências não termina,
   * assume que PODE ter (comportamento de antes) pra não piscar o hero.
   */
  const temStalePendente = temStale && (!nextEpisodesLoaded || visiblePendingStaleSeries.length > 0);
  const pularSecaoRecente = naoTemNadaRecente && temStalePendente;

  /**
   * ESTABILIZADO (2026-09-17, réplica do fix do Perfil — "pode
   * replicar nas outras abas") — era declarada como `function` normal
   * dentro do corpo do componente: identidade nova a cada render,
   * quebrando o `memo()` de `PosterGrid`/`PosterGridItem` (ver
   * `PosterGrid.tsx`) do mesmo jeito que as funções-seta inline
   * quebravam o de `ContinueWatchingListRow`.
   */
  const handlePressItem = useCallback(
    (item: LibraryItem) => {
      router.push(`/series/${item.id}`);
    },
    [router]
  );

  /**
   * NOVO (a pedido, 2026-12-10 — "gostei do botão flutuante", jogo da
   * memória) — o botão só aparece quando o hero "Tudo em dia!" está na
   * tela: a pessoa JÁ tem séries (`continueWatching.length > 0`), a busca
   * de pendências terminou (`nextEpisodesLoaded`) e não sobrou nenhuma
   * (`visibleContinueWatching.length === 0`) — exatamente o ramo que
   * renderiza `EmptyLibraryHero` com `seriesHome.emptyCaughtUpTitle`.
   * Nunca no vazio "nunca adicionou nada" e nunca com série pendente.
   */
  const mostraTudoEmDia =
    !pularSecaoRecente &&
    nextEpisodesLoaded &&
    ((continueWatching.length > 0 && visibleContinueWatching.length === 0) || (continueWatching.length === 0 && temStale));
  // CORREÇÃO (2026-12-10, teste offline — o jogo abria pelo botão da Home, carregava e fechava sozinho com a tela de erro): o botão tinha `!isError`;
  // offline a biblioteca mostra o cache, a busca de rede falha (2 tentativas) e `isError` vira true no meio da partida — o botão desmontava e levava o modal junto (o estado `open` mora no `MemoryGameFab`).
  const showMemoryGameFab = tab === "minha-lista" && viewModeReady && !isLoading && mostraTudoEmDia;

  /**
   * Hero "Tudo em dia!" + fileira "Populares" — usado nos DOIS casos em que a
   * pessoa tem séries mas nenhuma com episódio pendente: séries recentes sem
   * pendência, ou (2026-12-10) só séries paradas sem pendência.
   */
  const tudoEmDiaConteudo = (
    <>
      <EmptyLibraryHero
        title={t("seriesHome.emptyCaughtUpTitle")}
        subtitle={t("seriesHome.emptyCaughtUpSubtitle")}
        actionLabel={t("seriesHome.exploreSeries")}
        actionHref="/(tabs)/explore"
        dividerLabel={t("seriesHome.or")}
      />
      <View style={styles.popularSection}>
        <DiscoverCarousel
          title={popularSeriesTitle}
          items={trendingSeries.items}
          isLoading={trendingSeries.isLoading}
          viewAllHref="/explore/all/trending_series"
        />
      </View>
    </>
  );

  return (
    <Screen padded={false}>
      {/*
        PORTE DO WEB (2026-09-09) — esta tela não tinha campo de manchas
        nenhum, e o `SeriesHome.tsx`/`MoviesHome.tsx` do web tem (cinco
        manchas, ver `HOME_GLOW_BLOBS`). Mesmo padrão já usado em
        Explorar/Perfil: o `GlassTargetProvider` envolve a tela inteira
        e é também o alvo de desfoque de qualquer `Glass` que venha a
        existir aqui.
      */}
      {/*
        TESTE REVERTIDO (2026-09-16 — "vamos fazer um teste, substitui o
        fundo atual por essa imagem" / depois "testado, pode reverter").
        Trocou-se `background` por uma `<Image>` estática pré-renderizada
        (`ambient-test-glow.png`), tentando fugir do banding do fundo
        computado. Testado no aparelho e revertido — de volta ao
        `AmbientGlow`/`HOME_GLOW_BLOBS` original. O banding nas manchas
        azuis continua um problema EM ABERTO (ver opções já levantadas em
        `Glass.tsx`, perto de `DITHER_OPACITY`: baixar o brilho de volta
        pro patamar já resolvido, aceitar o banding como trade-off, ou
        regerar os PNGs de `GLOW_DISCS` com gradiente mais suave).
      */}
      <GlassTargetProvider style={styles.glassFill} background={<AmbientGlow blobs={HOME_GLOW_BLOBS} />}>
      <View style={styles.tabsRow}>
        <HomeTabs active={tab} onChange={setTab} />
      </View>

      {jaMontouMinhaLista && (
        <ScrollView
          ref={minhaListaScrollRef}
          style={tab === "minha-lista" ? undefined : styles.hidden}
          onScroll={reportDockScroll}
          scrollEventThrottle={16}
          contentContainerStyle={[styles.content, { paddingBottom: tabBarClearance }]}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refetch} tintColor={colors.primary} />}
        >
          {!isError && !naoTemNadaRecente && (
            <View style={styles.sectionHeader}>
              {/*
                * A PEDIDO (2026-10-01 — "deixa o 'assistir a seguir' de
                * séries e filmes sem ser pílula") — era `<SectionTitle>`
                * (a cápsula de vidro maiúscula portada do web em
                * 2026-09-09). Trocado por `Text variant="subtitle"`, o
                * mesmo título "comum" já usado nas telas-irmãs "Ver
                * tudo" (`continue-assistindo.tsx`/
                * `continue-de-onde-parou.tsx`) — só esta seção; "Continue
                * de onde parou" (logo abaixo) e as pílulas de dia de "Em
                * breve" continuam como estavam, sem pedido pra mudar.
                */}
              <Text variant="subtitle">{t("seriesHome.continueWatching")}</Text>
              <ViewModeToggle viewMode={viewMode} onChange={setViewMode} />
            </View>
          )}

          {isError ? (
            <PageError message={t("seriesHome.errorLoadLibrary")} onRetry={() => refetch()} />
          ) : !viewModeReady ? (
            // CORREÇÃO (2026-09-04, "esqueleto no formato errado por um
            // instante" — ver comentário de `useViewModePreference.ts`)
            // — enquanto o formato grade/lista de verdade ainda não foi
            // conferido no `AsyncStorage`, não desenha nenhum esqueleto
            // — evita mostrar "grade" (suposição) e trocar de formato
            // na frente da pessoa assim que o valor real (ex.: "lista")
            // chegar.
            null
          ) : isLoading ? (
            viewMode === "grid" ? (
              <LibraryGridSkeleton />
            ) : (
              <LibraryListSkeleton />
            )
          ) : pularSecaoRecente ? (
            /*
             * CORREÇÃO DE CAUSA RAIZ (2026-09-22, ver comentário grande
             * em `naoTemNadaRecente`/`pularSecaoRecente` acima) — não
             * tem nada "recente" pra mostrar, mas TEM série pendente em
             * `staleSeries` (seção "Continue de onde parou" logo
             * abaixo) — então a seção "Continue assistindo" inteira só
             * desaparece, sem hero de "tudo em dia" nenhum (isso seria
             * mentira: tem, sim, série pendente, só que na outra
             * seção).
             */
            null
          ) : continueWatching.length === 0 && temStale ? (
            /*
             * NOVO (2026-12-10) — não tem série recente e as paradas não têm
             * episódio pendente (`pularSecaoRecente` já teria sido verdadeiro
             * se tivessem): é "Tudo em dia", não "Biblioteca vazia".
             */
            tudoEmDiaConteudo
          ) : continueWatching.length === 0 ? (
            /*
              PORTE DO WEB (2026-09-10, auditoria — vazio "de verdade",
              nunca adicionou nada) — o web usa `EmptyLibraryHero`
              (ilustração + título + subtítulo + botão + divisor "OU"),
              solto direto em cima do fundo — não o `EmptyShelf` (card
              com borda tracejada). Ver `EmptyLibraryHero.tsx`.
            */
            <>
              <EmptyLibraryHero
                title={t("seriesHome.emptyLibraryTitle")}
                spotlight={{
                  active: tutorial.shouldSpotlight("series") && items?.length === 0,
                  onDone: () => tutorial.markSeen("series"),
                }}
                subtitle={t("seriesHome.emptyLibrarySubtitle")}
                actionLabel={t("seriesHome.exploreSeries")}
                actionHref="/(tabs)/explore"
                dividerLabel={t("seriesHome.or")}
              />
              {/*
                * `DiscoverCarousel` já tem seu próprio `paddingHorizontal:
                * spacing.md` interno (mesmo componente usado "cru", sem
                * container extra, no Explorar — ver `explore.tsx`,
                * `discoverContent` não tem padding horizontal nenhum,
                * de propósito). Esta tela, diferente do Explorar, já
                * envolve tudo num `ScrollView` com `styles.content`
                * (`paddingHorizontal: spacing.md`) — sem a margem
                * negativa abaixo, o carrossel ficaria com o dobro de
                * respiro nas bordas, desalinhado do card vazio acima.
                *
                * CORREÇÃO (2026-09-03, decisão do usuário: padronizar
                * borda de tela em 16px app-wide) — os três valores
                * citados acima eram `spacing.lg` (24); atualizados
                * juntos pra `spacing.md` (16), mantendo o alinhamento
                * entre eles.
                */}
              <View style={styles.popularSection}>
                <DiscoverCarousel
                  title={popularSeriesTitle}
                  items={trendingSeries.items}
                  isLoading={trendingSeries.isLoading}
                  viewAllHref="/explore/all/trending_series"
                />
              </View>
            </>
          ) : !nextEpisodesLoaded ? (
            viewMode === "grid" ? <LibraryGridSkeleton /> : <LibraryListSkeleton />
          ) : visibleContinueWatching.length === 0 ? (
            /*
             * CORREÇÃO DE CAUSA RAIZ (2026-09-04 — "tudo em dia mostra
             * espaço em branco", auditoria web-vs-mobile — ver
             * comentário grande em `visibleContinueWatching` acima e
             * "Estado vazio melhorado" em `MinhaListaSection.tsx` do
             * web) — chega até aqui só depois de confirmar (via
             * `nextEpisodesLoaded`) que NENHUMA série de
             * `continueWatching` tem pendência real agora — ou seja, a
             * pessoa JÁ tem séries na Biblioteca (passou pelo branco
             * acima), só que está tudo em dia neste momento. Antes,
             * sem este branch, a tela caía direto no modo grade/lista,
             * que filtravam/retornavam `null` sozinhos pra CADA item —
             * se todos caíssem nesse caso ao mesmo tempo, sobrava
             * espaço em branco sem nenhum aviso.
             */
            /*
              CORREÇÃO (2026-09-10, mesma auditoria do `EmptyLibraryHero`
              acima) — no web, "tudo em dia" É O MESMO branch de "nunca
              adicionou nada" (`visibleContinueWatching.length === 0`
              lá), só troca o texto — os dois casos SEMPRE mostram
              `EmptyLibraryHero` + a fileira "Populares" embaixo. Aqui
              os dois casos são branches separados (por causa do
              `nextEpisodesLoaded`, ver comentário acima), mas o
              resultado visual precisa ser o mesmo: faltava a fileira
              "Populares" inteira neste branch.
            */
            tudoEmDiaConteudo
          ) : viewMode === "grid" ? (
            <PosterGrid items={visibleContinueWatching} onPressItem={handlePressItem} />
          ) : (
            <View style={styles.listRows}>
              {continueWatching.map((item, indice) => {
                /**
                 * CORREÇÃO (bug real, reportado com print — "série já
                 * em dia ainda na Home", card com formato errado) —
                 * `nextEpisodes.get(item.id)` vem `undefined` tanto pra
                 * "ainda buscando" (tratado acima, via
                 * `nextEpisodesLoaded`) quanto pra "já buscou e essa
                 * série genuinamente não tem episódio pendente com
                 * data já passada" — ou seja, ela está em dia hoje, só
                 * o status no banco ainda não foi recalculado (o
                 * recálculo agora roda só 1x/dia).
                 *
                 * CORREÇÃO (2026-09-04, achado ao implementar a
                 * animação de "marcar assistido" — ver
                 * ContinueWatchingListRow.tsx) — antes, o `if
                 * (!nextEpisode) return null` ficava AQUI, no pai: assim
                 * que `loadNextEpisodes()` (disparado pelo próprio
                 * toque no ✓) trazia um mapa sem mais entrada pra esta
                 * série, o React desmontava o card NA HORA, cortando a
                 * animação de saída no meio (sem tempo de mostrar a
                 * confirmação nem o card encolhendo). Agora o pai
                 * SEMPRE renderiza `ContinueWatchingListRow` pra toda
                 * série de `continueWatching` (ela só sai desta lista
                 * quando o status muda de verdade, não por causa de um
                 * episódio específico) — é o PRÓPRIO card quem decide
                 * quando não tem mais nada pra mostrar, exatamente
                 * como o web (`ContinueWatchingCard.tsx`: `if
                 * (next.length === 0 && phase === "idle") return
                 * null`), congelando o último episódio mostrado
                 * enquanto a animação de confirmação/saída ainda está
                 * rolando.
                 */
                return (
                  <ContinueWatchingListRow
                    key={item.id}
                    item={item}
                    /* A posição decide a força do destaque âmbar na lateral — mesma curva do web, ver `OPACIDADE_DESTAQUE` no componente. */
                    priorityIndex={indice}
                    nextEpisode={nextEpisodes.get(item.id) ?? null}
                    layoutActive={layoutActive}
                    onTransitionActiveChange={handleTransitionActiveChange}
                    onMarkedWatched={handleMarkedWatched}
                  />
                );
              })}
            </View>
          )}

          {/*
            PORTE DO WEB (2026-09-09, a pedido) — o botão "Ver tudo",
            que o web tem e aqui não existia. Condição e posição são as
            de lá (`MinhaListaSection.tsx`): só aparece quando há o que
            listar, e vem DEPOIS dos cards, tanto no modo grade quanto
            no de lista — o `viewMode` não muda onde ele entra.
            *
            * CORREÇÃO (2026-09-29, a pedido — "sempre aparece o botão
            * 'ver tudo', quero que só apareça quando a lista tiver mais
            * do que o limite que existe") — antes a condição era
            * `visibleContinueWatching.length > 0` (aparecia sempre que
            * tinha qualquer coisa pra mostrar, mesmo com só 1 série,
            * sem mais nada além do que já estava na tela). Agora
            * compara com `continueWatchingAll` (a lista de verdade,
            * ANTES do corte de `CONTINUE_LIMIT`) — só aparece quando
            * existe mais série além das já exibidas na Home.
            *
            * CORREÇÃO DE CAUSA RAIZ (2026-12-10, reportado — "o botão 'ver
            * tudo' está aparecendo mesmo quando está tudo em dia") —
            * `continueWatchingAll` conta TODA série "Assistindo"/"Em dia",
            * tenha ou não episódio pendente, e o botão fica FORA do ramo
            * que escolhe o que mostrar: com mais de `CONTINUE_LIMIT` séries
            * assim, aparecia debaixo do hero "Tudo em dia" (e a tela de
            * destino, que só lista séries com pendência, vinha vazia).
            * Agora só aparece quando a busca de pendências terminou e a
            * seção tem série pendente de verdade na tela.
          */}
          {nextEpisodesLoaded && visibleContinueWatching.length > 0 && continueWatchingAll.length > CONTINUE_LIMIT && (
            <ViewAllButton
              label={t("seriesHome.viewAllContinueWatching")}
              onPress={() => router.push("/series/continue-assistindo")}
            />
          )}

          {/*
            * A PEDIDO — "Ver todas da lista Assistir depois" removido
            * daqui. A lista continua acessível normalmente (a rota
            * `/(tabs)/series/watchlist` não foi apagada), só não
            * ocupa mais espaço fixo no fim da Home.
            */}

          {temStalePendente && (
            <View style={styles.staleSection}>
              {/*
                Também é `SectionTitle` no web (`MinhaListaSection.tsx`,
                mesma pílula de "Continue assistindo").
                RENOMEADO (2026-09-22, a pedido — "Gostei da frase:
                Continue de onde parou.") — de "Faz um tempo que você
                não assiste" (texto literal, sem chave de tradução) pra
                `seriesHome.continueWhereYouLeftOff`, agora traduzido
                nos dois lados (ver `translations.ts`).
              */}
              <View style={styles.staleTitle}>
                <SectionTitle>{t("seriesHome.continueWhereYouLeftOff")}</SectionTitle>
              </View>
              {viewMode === "grid" ? (
                <PosterGrid items={visiblePendingStaleSeries} onPressItem={handlePressItem} />
              ) : !nextEpisodesLoaded ? (
                <LibraryListSkeleton />
              ) : (
                <View style={styles.listRows}>
                  {visibleStaleSeries.map((item) => {
                    // Mesma regra do "Continue assistindo" acima (ver
                    // comentário grande lá, 2026-09-04) — o próprio
                    // `ContinueWatchingListRow` decide quando não tem
                    // nada pra mostrar, pra não cortar a animação de
                    // saída no meio.
                    return (
                      <ContinueWatchingListRow
                        key={item.id}
                        item={item}
                        nextEpisode={nextEpisodes.get(item.id) ?? null}
                        layoutActive={layoutActive}
                        onTransitionActiveChange={handleTransitionActiveChange}
                        onMarkedWatched={handleMarkedWatched}
                        /*
                          A PEDIDO (2026-09-22, "Há quanto tempo é uma
                          ideia boa") — só passado aqui, na seção
                          "Continue de onde parou": o `ContinueWatchingListRow`
                          das séries "recentes" acima não recebe essa
                          prop (fica `undefined`, sem label nenhuma).
                        */
                        staleSince={item.lastActivityAt}
                      />
                    );
                  })}
                </View>
              )}

              {/*
                CORREÇÃO DE DESEMPENHO (2026-09-27, Etapa 1B, item 5) —
                mesmo botão/mesma posição do "Ver tudo" de "Continue
                assistindo" acima, agora que esta seção também tem
                corte (`CONTINUE_LIMIT`, ver `visibleStaleSeries`) —
                sem ele, as séries além do corte ficariam inacessíveis.
                *
                * CORREÇÃO (2026-09-29, a pedido — mesma correção do
                * botão acima) — antes aparecia sempre (sem condição
                * nenhuma além do `staleSeries.length > 0` do bloco por
                * fora). Agora só aparece quando `staleSeries` (lista
                * completa, sem corte) tem mais itens do que o limite
                * já exibido (`CONTINUE_LIMIT`).
                *
                * CORREÇÃO DE CAUSA RAIZ (2026-12-10, mesma do botão de
                * "Continue assistindo" acima) — `staleSeries` também conta
                * série sem episódio pendente; agora só aparece com busca
                * de pendências concluída e série pendente de verdade na
                * seção (`visiblePendingStaleSeries`).
              */}
              {nextEpisodesLoaded && visiblePendingStaleSeries.length > 0 && staleSeries.length > CONTINUE_LIMIT && (
                <ViewAllButton
                  label={t("seriesHome.viewAllStaleSeries")}
                  onPress={() => router.push("/series/continue-de-onde-parou")}
                />
              )}
            </View>
          )}
        </ScrollView>
      )}
      {jaMontouEmBreve && (
        <ScrollView
          ref={emBreveScrollRef}
          style={tab === "minha-lista" ? styles.hidden : undefined}
          onScroll={reportDockScroll}
          scrollEventThrottle={16}
          contentContainerStyle={[styles.content, { paddingBottom: tabBarClearance }]}
        >
          {upcoming.isLoading ? (
            <UpcomingEpisodeCardSkeleton />
          ) : upcoming.isError ? (
            <PageError message={t("seriesHome.errorLoadUpcoming")} onRetry={() => upcoming.refetch()} />
          ) : upcoming.groups.length === 0 ? (
            <EmptyShelf
              message={t("seriesHome.emptyUpcoming")}
              actionLabel={t("seriesHome.exploreSeries")}
              actionHref="/(tabs)/explore"
            />
          ) : (
            /**
             * CORREÇÃO (bug real, reportado — "'em breve' não está
             * igual a web", 2026-09-04) — faltava a trilha vertical
             * (ponto + linha) conectando os cards do MESMO grupo de
             * data, que `EmBreveSection.tsx` do web tem desde a
             * TASK-063 ("ajuda a ler 'isso é uma sequência de
             * próximos lançamentos', não N caixas soltas"). Estrutura
             * portada 1:1: cada linha é uma `View` `flexDirection:
             * "row"` com uma coluna de trilha (ponto + linha, largura
             * 12) ao lado da coluna de conteúdo (card + um "spacer"
             * quando não é o último do grupo) — o spacer fica DENTRO
             * da coluna de conteúdo (não como margem do lado de fora)
             * pra que a trilha (irmã, que estica pra cobrir a altura
             * do que está do lado dela por padrão do flexbox) cubra
             * esse espaço também e a linha fique contínua, ponto a
             * ponto — mesmo truque do web (ver comentário lá). Ponto
             * do PRIMEIRO episódio de cada grupo é âmbar
             * (`colors.primary`); os demais, cinza claro translúcido.
             */
            <View style={styles.groupList}>
              {upcoming.groups.map((group) => (
                <View key={group.dateKey}>
                  {/*
                    PORTE DO WEB (2026-09-09) — a pílula do dia era um
                    retângulo de `colors.surface`. No `EmBreveSection.tsx`
                    do web ela é, com o comentário dizendo isso lá,
                    "mesmo padrão de SectionTitle.tsx": a mesma pílula de
                    vidro do título de seção, e centralizada
                    (`flex justify-center`).
                  */}
                  <View style={styles.dayPillWrapper}>
                    <SectionTitle>{translateDayLabel(group.label, t)}</SectionTitle>
                  </View>
                  <View>
                    {group.episodes.map((episode, index) => {
                      const isFirstInGroup = index === 0;
                      const hasNextInGroup = index < group.episodes.length - 1;
                      return (
                        <View key={`${episode.seriesId}-${episode.seasonNumber}-${episode.episodeNumber}`} style={styles.timelineRow}>
                          <View style={styles.track}>
                            <View style={[styles.trackLineHalf, !isFirstInGroup && styles.trackLineHalfVisible]} />
                            <View style={[styles.trackDot, isFirstInGroup ? styles.trackDotFirst : styles.trackDotMuted]} />
                            <View style={[styles.trackLineHalf, hasNextInGroup && styles.trackLineHalfVisible]} />
                            {hasNextInGroup && <View style={styles.trackLine} />}
                          </View>
                          <View style={styles.timelineContent}>
                            <UpcomingEpisodeCard episode={episode} />
                            {hasNextInGroup && <View style={styles.timelineSpacer} />}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                </View>
              ))}
            </View>
          )}
        </ScrollView>
      )}
      {showMemoryGameFab && <MemoryGameFab bottom={tabBarClearance} />}
      </GlassTargetProvider>

    </Screen>
  );
}

const styles = StyleSheet.create({
  /** O provedor precisa ocupar a tela toda pras manchas cobrirem tudo — mesmo estilo de `explore.tsx`/`profile.tsx`. */
  glassFill: {
    flex: 1,
  },
  /** Ver comentário grande em `jaMontouMinhaLista`/`jaMontouEmBreve` — esconde sem desmontar, pra trocar de aba não remontar a árvore inteira. */
  hidden: {
    display: "none",
  },
  tabsRow: {
    paddingTop: spacing.sm,
  },
  // CORREÇÃO (2026-09-03, decisão do usuário: padronizar borda de tela
  // em 16px app-wide) — `paddingHorizontal` era `spacing.lg` (24); web
  // usa `px-4` (`spacing.md`=16) como borda de tela.
  content: {
    paddingHorizontal: spacing.md,
    paddingBottom: spacing.xl,
  },
  /** `mb-3` = 12 no web (`MinhaListaSection.tsx`); estava `spacing.sm` = 8. */
  sectionHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 12,
  },
  /**
   * SEM `gap` (2026-09-09): quem espaça é o `marginBottom` de cada card
   * (`ESPACO_ENTRE_CARDS`), como no web. Os dois juntos davam 16 de
   * respiro em vez de 12.
   *
   * O `marginBottom` negativo cancela o do ÚLTIMO card — é o
   * `last:mb-0` do web, que aqui não tem equivalente direto.
   */
  listRows: {
    marginBottom: -ESPACO_ENTRE_CARDS,
  },
  // CORREÇÃO (2026-09-03) — `marginHorizontal` era `-spacing.lg` pra
  // cancelar exatamente o `paddingHorizontal` do `content` (acima) —
  // ver comentário no JSX que usa este estilo. Atualizado junto.
  /**
   * CORREÇÃO (2026-09-10, agora que o vazio usa `EmptyLibraryHero`) —
   * `marginTop` era `spacing.lg` (24, distância do CARD antigo do
   * `EmptyShelf`); o web usa `mt-2` (8) entre o divisor "OU" e a
   * fileira "Populares", medido a partir do `EmptyLibraryHero.tsx`.
   */
  popularSection: {
    marginTop: spacing.sm,
    marginHorizontal: -spacing.md,
  },
  flameTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  /** `mt-8` = 32 no web. */
  staleSection: {
    marginTop: 32,
  },
  /** `mt-3` = 12 entre título e conteúdo no web; estava `spacing.sm` = 8. */
  staleTitle: {
    marginBottom: 12,
  },
  groupList: {
    gap: spacing.lg,
  },
  // CORREÇÃO (fontes/espaçamento — mesma auditoria, conferido contra
  // `EmBreveSection.tsx` do web) — `mb-3`=12 (não `spacing.sm`=8),
  // `px-3.5`=14 (não `spacing.md`=16), `text-xs`=12 (não 11).
  dayPillWrapper: {
    alignItems: "center",
    marginBottom: 12,
  },
  // Trilha (ponto + linha) conectando os cards do mesmo grupo — ver
  // comentário grande acima, no JSX do modo "Em breve".
  timelineRow: {
    flexDirection: "row",
    gap: 12,
  },
  track: {
    width: 12,
    alignItems: "center",
  },
  /**
   * CORREÇÃO DE RAIZ (2026-09-15, bug real reportado com print — "a
   * bolinha... deixa ela mais no centro do card, atualmente ela é mais
   * pra cima", nos dois lados, web incluso — ver mesma correção em
   * `EmBreveSection.tsx` do web) — a trilha (`track`) inteira estica
   * pra cobrir a altura do card + o `timelineSpacer` (via
   * `alignItems: "stretch"`, padrão da `timelineRow`, que ela precisa
   * pra desenhar a linha até o PRÓXIMO ponto). Antes, o ponto
   * (`trackDot`) era o primeiro filho dessa coluna esticada, sem
   * nenhum `justifyContent` — sentava direto no TOPO da trilha inteira
   * (card + spacer), não no centro do card.
   *
   * TENTATIVA 1 (revertida) — isolar o ponto num `flex: 1` só, com a
   * linha de conexão numa altura fixa: centralizava certo, mas
   * "cortava" a linha, que passou a cobrir só o `timelineSpacer` (10px)
   * — faltava o trecho entre o ponto (no meio do card) e o FIM do
   * card, deixando um vão visível entre um ponto e o próximo (bug
   * reportado com print, "a linha que liga um ponto ao outro ficou
   * bugada").
   *
   * SOLUÇÃO DE VERDADE — a trilha ganha DOIS espaçadores `flex: 1`
   * iguais, um ANTES e um DEPOIS do ponto (`trackLineHalf`), cada um
   * cobrindo METADE da altura "livre" (altura do card menos os 8px do
   * ponto) — como os dois são iguais, o ponto cai exatamente no centro
   * do card, não importa a altura dele. Cada metade some (some só a
   * COR, o espaço continua reservado) quando não tem nada a conectar
   * daquele lado (`!isFirstInGroup` pro de cima, `hasNextInGroup` pro
   * de baixo) — assim a linha fica visualmente contínua do centro de
   * um ponto ao centro do próximo: metade de baixo deste ponto + a
   * `trackLine` fixa (10, o mesmo `timelineSpacer`) + metade de cima
   * do próximo ponto, sem nenhum vão.
   */
  trackLineHalf: {
    width: 1,
    flex: 1,
  },
  trackLineHalfVisible: {
    backgroundColor: "rgba(255,255,255,0.13)",
  },
  trackDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  trackDotFirst: {
    backgroundColor: colors.primary,
  },
  trackDotMuted: {
    backgroundColor: "rgba(255,255,255,0.22)",
  },
  /** Trecho fixo entre o fim de um card e o começo do próximo — mesma altura do `timelineSpacer` (10). Ver comentário grande em `trackLineHalf`, acima. */
  trackLine: {
    width: 1,
    height: 10,
    backgroundColor: "rgba(255,255,255,0.13)",
  },
  timelineContent: {
    flex: 1,
    minWidth: 0,
  },
  timelineSpacer: {
    height: 10,
  },
});
