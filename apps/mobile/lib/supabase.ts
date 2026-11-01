import "react-native-url-polyfill/auto";
import { useEffect } from "react";
import { AppState, type AppStateStatus } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { createClient } from "@supabase/supabase-js";

/**
 * TASK-052 (integração) — cliente Supabase pro mobile, com sessão
 * persistida em AsyncStorage. Não existia antes — é o mínimo de
 * infraestrutura necessário pra "sessão restaurada ao abrir o app"
 * funcionar (sem storage persistente, toda sessão se perderia ao
 * fechar o app, e "restaurar sessão" nunca aconteceria).
 *
 * Variáveis: `EXPO_PUBLIC_*` é a convenção do Expo pra env vars
 * embutidas no bundle do cliente (equivalente ao `NEXT_PUBLIC_*` que
 * o app web já usa) — precisam estar definidas em apps/mobile/.env
 * ou no app.config, com os MESMOS valores de URL/anon key do projeto
 * Supabase que o web já usa (é o mesmo projeto, não um separado).
 */
const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error(
    "[supabase] EXPO_PUBLIC_SUPABASE_URL / EXPO_PUBLIC_SUPABASE_ANON_KEY ausentes — configure em apps/mobile/.env."
  );
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: AsyncStorage,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false, // não se aplica a app nativo, evita warning
  },
});

/**
 * INSTRUMENTAÇÃO TEMPORÁRIA (branch de teste
 * `test/auto-refresh-lock-instrumentation`, NÃO publicar) — investigação
 * da hipótese de lock de autenticação compartilhado travando `getSession()`
 * de Em breve/Explorar/Perfil ao mesmo tempo.
 *
 * `logPerfTest` manda cada evento pros DOIS lugares: `console.log` (só
 * útil com cabo/depuração sem fio conectada) E um POST solto (fire-and-
 * forget, nunca lança, nunca bloqueia quem chama) pro endpoint HTTP
 * temporário do webhook.site — permite ver os logs sem precisar de cabo.
 * Endpoint público, sem login, só pra este teste de alguns dias — ver
 * `claude/SEENLIST-INVESTIGACAO-2026-10-29-latencia-intermitente-deadlock-series-season-counts.md`.
 * Nenhum dado sensível é mandado (nunca token, sessão, e-mail ou id de
 * usuário) — só nome de evento, duração em ms e timestamp.
 *
 * TROCA (mesmo dia) — endpoint anterior era o Beeceptor
 * (`slt-perftest-7q3kx9.free.beeceptor.com`), mas ele é um endpoint
 * PÚBLICO/compartilhado com cota diária gratuita — bateu o limite de
 * outros usuários do serviço e passou a devolver 429 pra qualquer POST
 * novo (confirmado abrindo o console dele: "Daily free quota... resets
 * in 2 hours"). Trocado pro webhook.site, que gera uma URL única por
 * token (não compartilhada) — mas o plano grátis tem um teto de 50
 * requisições TOTAIS por URL (não diário, visto no próprio console:
 * "INBOX (0/50)"), então pode ser necessário gerar uma nova URL de
 * novo se o teste gerar mais de 50 eventos.
 *
 * TROCA 4 (30/10) — a URL anterior (`325e0be7-...`) bateu o teto de
 * 50 de novo, ainda por volume de `get_session` rápido (8-56ms) de
 * várias telas montando juntas — não por travamento de verdade. Dessa
 * vez, além da URL nova, `getCurrentAuthUser()` (abaixo) só loga
 * quando `duracao_ms > 500` — ver comentário lá.
 *
 * TROCA 5 (30/10, mesmo dia) — a URL anterior (`10b96e3b-...`) bateu
 * o teto de 50 de novo, mesmo com o filtro de 500ms — mas agora por
 * um motivo NOVO, confirmado observando IPs/user-agents dos eventos
 * recebidos: como esta branch de teste está publicada no canal
 * "production" do EAS Update (OTA), USUÁRIOS REAIS da produção (não
 * só o celular do desenvolvedor) também estão gerando telemetria pro
 * mesmo endpoint — vários IPs diferentes, vários com
 * `user-agent: okhttp/4.9.2` (Android), bem diferente do
 * `SeenList/14 CFNetwork/... Darwin/...` do iOS do desenvolvedor.
 * Ou seja, o teto de 50 está sendo consumido pelo VOLUME AGREGADO de
 * todo mundo, não só pelos testes manuais. Por isso, além da URL
 * nova de novo, o limiar sobe de `duracao_ms > 500` pra
 * `duracao_ms > 3000` em TODOS os pontos instrumentados (aqui,
 * `discover.ts`, `library.ts`, `seriesDetails.ts`) — filtra bem mais
 * volume, deixando passar só travamentos de verdade.
 *
 * TROCA 6 (31/10) — a URL anterior (`f76ac3d9-...`) capturou o melhor
 * travamento desta investigação até agora (50,1s em
 * `fetch_library_items`, 3x `fetch_library_statuses_for` liberadas
 * juntas — ver seção 7 do doc de investigação), mas esgotou de novo
 * (50/50) antes de publicar a rodada 2 de instrumentação (medição por
 * passo interno, `logPerfTestTimed`, mesmo arquivo). Troca de URL de
 * novo, sem mudar o limiar (continua `duracao_ms > 3000`).
 *
 * TROCA 7 (01/11) — a URL anterior (`aa3fa4d2-...`) esgotou (50/50)
 * durante a decodificação do travamento das 17:06 (31/10, ver seção 7
 * do doc de investigação). Capturou o 2º travamento completo desta
 * investigação (9 operações de fontes diferentes, iniciadas em
 * momentos bem diferentes, liberadas todas dentro de 83ms — ver seção
 * 7). Trocada por uma URL nova (`acca265e-...`), gerada agora
 * (01/11) e confirmada vazia (INBOX 0/50) antes de ser usada aqui.
 *
 * Remover ESTA função e todo chamador dela antes de qualquer
 * merge/publicação fora desta branch de teste.
 */
const PERF_TEST_ENDPOINT = "https://webhook.site/acca265e-55a3-467f-b72f-5a2e547d7535";

export function logPerfTest(evento: string, detalhes?: Record<string, number | string>) {
  const payload = { evento, em: Date.now(), ...detalhes };
  console.log("[perf-test]", payload);
  fetch(PERF_TEST_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }).catch(() => {
    // Envio remoto é só conveniência de diagnóstico — uma falha aqui
    // (sem rede, Beeceptor fora do ar, etc.) nunca pode afetar o app.
  });
}

supabase.auth.onAuthStateChange((event) => {
  if (event === "TOKEN_REFRESHED" || event === "SIGNED_OUT" || event === "SIGNED_IN") {
    logPerfTest("auth_state_change", { evento_supabase: event });
  }
});

/**
 * INSTRUMENTAÇÃO TEMPORÁRIA 3 (30-31/10, branch de teste, NÃO publicar)
 * — rodada 2 da investigação: o travamento de 50,1s capturado às
 * 14:47 (31/10) confirmou que `getCurrentAuthUser()` NÃO é o ponto
 * lento (nenhum `get_session` >3000ms apareceu na janela do
 * travamento) — a demora está em algum passo DEPOIS da autenticação,
 * dentro das próprias chamadas de dados (`fetchLibraryItemsUncached`,
 * `fetchLibraryStatusesFor`). Esse helper genérico mede UM passo
 * específico (uma consulta Supabase, um `fetch()`, etc.) em vez do
 * tempo total da função — só assim dá pra saber QUAL passo interno
 * trava, não só que a função como um todo travou. Mesmo filtro
 * (`duracao_ms > 3000`) e mesmo destino (`PERF_TEST_ENDPOINT`) de
 * sempre.
 *
 * Ver `claude/SEENLIST-INVESTIGACAO-2026-10-29-latencia-intermitente-deadlock-series-season-counts.md`,
 * seção 7.
 */
export async function logPerfTestTimed<T>(
  evento: string,
  fn: () => PromiseLike<T>,
  detalhesExtras?: Record<string, number | string>
): Promise<T> {
  const inicio = Date.now();
  try {
    return await fn();
  } finally {
    const duracao_ms = Date.now() - inicio;
    if (duracao_ms > 3000) {
      logPerfTest(evento, { duracao_ms, inicio, ...(detalhesExtras ?? {}) });
    }
  }
}

/**
 * TASK-135 (correção — "sessão sumindo" ao abrir o app) — substituto
 * de `supabase.auth.getUser()`, com o MESMO formato de retorno
 * (`{ data: { user }, error }`) — troca direta em qualquer lugar que
 * já chamava `supabase.auth.getUser()`, sem precisar mudar mais nada
 * ao redor da chamada.
 *
 * Causa raiz confirmada por log real (não suposição): `getUser()`
 * valida a sessão contra o servidor e pode falhar com
 * "AuthSessionMissingError" se rodar antes do cliente Supabase
 * terminar de carregar a sessão salva na memória — mesmo a sessão
 * existindo de verdade (visto no log: `getSession()` achava a
 * sessão, `getUser()` não achava a MESMA sessão, milissegundos
 * depois). `getSession()` lê do armazenamento local, sem essa
 * corrida — por isso esta função usa `getSession()` por baixo.
 */
export async function getCurrentAuthUser() {
  /**
   * INSTRUMENTAÇÃO TEMPORÁRIA (branch de teste, NÃO publicar) — mede
   * quanto tempo `getSession()` fica pendurado, por chamador. `Date.now()`
   * (não `performance.now()`) pra bater com o timestamp dos eventos de auth
   * acima e dos logs de biblioteca/descoberta.
   *
   * FILTRO (29/10, mesmo dia) — só loga quando `duracao_ms > 500`.
   * `getCurrentAuthUser()` é chamado de forma independente por várias
   * telas toda vez que elas montam — em uso normal isso gera dezenas de
   * eventos de poucos ms cada (visto nos logs: 8ms, 47ms, 56ms...), que
   * sozinhos já esgotavam a cota de 50 requisições antes de qualquer
   * travamento de verdade acontecer. 500ms é bem acima de qualquer
   * tempo observado em uso normal até agora — qualquer coisa acima
   * disso já é suspeita o bastante pra valer a pena registrar.
   *
   * FILTRO 2 (30/10, TROCA 5) — subiu pra `duracao_ms > 3000`: o
   * teto de 50 por URL está sendo consumido por telemetria agregada
   * de USUÁRIOS REAIS da produção, não só o teste manual — ver
   * comentário em `PERF_TEST_ENDPOINT` acima.
   */
  const inicio = Date.now();
  const { data, error } = await supabase.auth.getSession();
  const duracao_ms = Date.now() - inicio;
  if (duracao_ms > 3000) {
    logPerfTest("get_session", { duracao_ms, inicio });
  }
  return { data: { user: data.session?.user ?? null }, error };
}

/**
 * PORTADO de `7e61cf4` (`apps/mobile/lib/supabase.ts`), SEM nenhuma outra
 * mudança desse commit — ver investigação em
 * `claude/SEENLIST-INVESTIGACAO-2026-10-29-latencia-intermitente-deadlock-series-season-counts.md`.
 * Texto do comentário original preservado abaixo, só adaptado pra esta
 * branch de teste.
 *
 * CORREÇÃO (2026-10-20, achado na validação da Fase 1 — migração
 * mobile sem Vercel) — `autoRefreshToken: true` (acima) mantém um
 * timer interno renovando o access token antes de expirar, mas esse
 * timer é um `setTimeout`/`setInterval` comum do JS, que o React
 * Native PAUSA quando o app vai pra segundo plano (limitação de
 * qualquer app RN, não um bug deste projeto). A documentação oficial
 * do `supabase-js` para React Native recomenda explicitamente ligar
 * esse timer ao ciclo de vida do app via `AppState`
 * (https://supabase.com/docs/reference/javascript/auth-startautorefresh) —
 * sem isso, reabrir o app depois de muito tempo em segundo plano pode
 * disparar a primeira chamada com o token já expirado, recebendo 401
 * até o timer conseguir renovar.
 *
 * `startAutoRefresh()`/`stopAutoRefresh()` SÓ controlam esse timer —
 * não disparam login/logout nem mudam a sessão guardada no
 * AsyncStorage, então o fluxo de login/logout/recuperação de sessão
 * (`AuthProvider.tsx`, `getCurrentAuthUser` acima) continua
 * exatamente como está, sem nenhuma mudança de comportamento.
 *
 * Registrado como HOOK (não como efeito solto no escopo do módulo,
 * que rodaria de novo a cada Fast Refresh em dev e arriscaria
 * registrar o listener mais de uma vez) — mesmo padrão já usado por
 * `useInAppUpdateCheck`/`useOtaUpdateCheck`/`useNotificationDeepLinks`
 * (`app/_layout.tsx`): chamado uma única vez no componente raiz, com
 * `useEffect`/`[]` garantindo um único registro durante a vida do
 * app e `subscription.remove()` no cleanup garantindo que nenhum
 * listener fique duplicado.
 */
export function useSupabaseAutoRefresh(): void {
  useEffect(() => {
    function handleAppStateChange(state: AppStateStatus) {
      /**
       * INSTRUMENTAÇÃO TEMPORÁRIA (branch de teste, NÃO publicar) — confirma
       * que cada transição dispara UMA vez só (ponto 4 pedido: "verificar se
       * o hook está registrado apenas uma vez").
       */
      logPerfTest("app_state_change", { estado: state });
      if (state === "active") {
        supabase.auth.startAutoRefresh();
      } else {
        supabase.auth.stopAutoRefresh();
      }
    }

    // `AppState.currentState` já reflete o estado atual de forma
    // síncrona (sem esperar o primeiro evento de mudança) — sem isso,
    // um app aberto direto em "active" ficaria sem o timer rodando
    // até a PRÓXIMA transição de estado.
    handleAppStateChange(AppState.currentState);

    const subscription = AppState.addEventListener("change", handleAppStateChange);
    return () => subscription.remove();
  }, []);
}

/**
 * INSTRUMENTAÇÃO TEMPORÁRIA 4 (01/11, branch de teste
 * `test/auto-refresh-lock-instrumentation`, NÃO publicar) — rodada 3
 * da investigação, a pedido do usuário ("investigar diretamente se a
 * thread JavaScript do SeenList está ficando bloqueada").
 *
 * CONTEXTO (ver seção 7 do doc de investigação, captura das 17:06 de
 * 31/10): 8 chamadas a `step_library_summaries_http_fetch` começaram
 * dentro de 3ms uma da outra; uma chamada totalmente diferente
 * (`fetch_library_statuses_for`, Supabase direto, sem passar pela
 * rota Vercel) começou 12,2 SEGUNDOS depois. Mesmo assim, as 9
 * terminaram todas dentro de uma janela de 83ms — e SEM nenhuma
 * transição de `app_state_change` antes/durante o travamento (só
 * depois, já resolvido). Isso não bate com "o SO suspende toda rede
 * pendente em segundo plano, libera tudo ao voltar pro primeiro
 * plano" (não houve idas/voltas de segundo plano nesta janela) — e
 * sugere, em vez disso, que a própria thread JS pode estar travando
 * por um tempo (trabalho síncrono pesado, GC, etc.), represando os
 * callbacks de `then`/`finally` de operações que já tinham terminado
 * de verdade na rede, e todos disparando juntos só quando a thread
 * volta a processar.
 *
 * O QUE ESTE HEARTBEAT TESTA: agenda um `setInterval` de
 * `HEARTBEAT_INTERVAL_MS` (500ms) e, a cada disparo, mede o tempo
 * REAL transcorrido desde o disparo anterior (`Date.now()`, não
 * `performance.now()` — precisa bater com o relógio de parede dos
 * outros eventos já instrumentados). Com a thread JS livre, esse
 * intervalo real fica perto de 500ms; se a thread ficou bloqueada por
 * qualquer motivo, o callback do timer só roda quando ela volta a
 * processar, e o atraso medido aqui reflete isso diretamente.
 *
 * IMPORTANTE, A PEDIDO DO USUÁRIO — NÃO CONCLUIR SOZINHO: um
 * heartbeat atrasado PROVA que o callback deste timer rodou atrasado
 * (ou seja, que a fila de tarefas da thread JS estava ocupada ou
 * suspensa naquele intervalo) — isso NÃO prova por si só QUAL é a
 * causa desse atraso (pode ser trabalho síncrono pesado no próprio
 * JS, mas também pode ser o timer sendo pausado/atrasado pelo sistema
 * operacional por outro motivo, ex. app em segundo plano há muito
 * tempo). Serve pra CORRELACIONAR no tempo com os eventos já
 * existentes (`get_session`, `fetch_library_items`,
 * `fetch_library_statuses_for`, `step_library_summaries_http_fetch`,
 * `step_fetch_library_statuses_queries`, `app_state_change`) — a
 * causa raiz só fica clara olhando o conjunto, não este evento
 * isolado.
 *
 * SÓ LOGA O ATRASO, NUNCA O HEARTBEAT EM SI — disparar
 * `logPerfTest` a cada 500ms inundaria a cota de 50 requisições do
 * webhook.site em segundos (seria pior que o problema de volume já
 * documentado acima, TROCA 5). Só quando o atraso real passa de
 * `HEARTBEAT_DELAY_THRESHOLD_MS` (2000ms) é que um evento é mandado.
 *
 * DADOS ENVIADOS (nenhum dado sensível — nunca token, sessão, e-mail,
 * id de usuário ou conteúdo de biblioteca): nome do evento, o atraso
 * medido em ms, o timestamp (`Date.now()`) de quando o heartbeat
 * finalmente rodou, e o `AppState.currentState` NAQUELE INSTANTE —
 * pedido explícito do usuário (ponto 4: "Registre AppState para
 * distinguir atrasos em primeiro plano de períodos em segundo
 * plano"). Isso permite filtrar, na análise, atrasos que aconteceram
 * com o app em "active" (mais interessantes, pois o SO tende a não
 * suspender o JS de um app em primeiro plano) dos que aconteceram em
 * "background"/"inactive" (menos surpreendentes, o próprio SO já
 * reduz prioridade de apps em segundo plano por padrão).
 *
 * CUSTO/PERFORMANCE (ponto 7 pedido: não introduzir trabalho
 * significativo) — o `setInterval` em si não faz nada além de 1
 * subtração de números e 1 comparação a cada 500ms; só no caso raro
 * de atraso > 2s é que roda `logPerfTest` (que já existe e já é usado
 * em todos os outros pontos desta instrumentação). Mesma categoria de
 * custo do timer de auto-refresh do Supabase (`useSupabaseAutoRefresh`
 * acima, já ligado em produção nesta branch) — nenhuma alocação nem
 * trabalho síncrono pesado por disparo.
 *
 * COMPATIBILIDADE COM A OTA PUBLICADA (ponto 8 pedido) — mesmo padrão
 * de hook já usado por `useSupabaseAutoRefresh`/`useInAppUpdateCheck`/
 * `useOtaUpdateCheck` (registrado uma vez no layout raiz, cleanup via
 * `clearInterval` no retorno do `useEffect`); não usa nenhuma API
 * nova além de `setInterval`/`clearInterval`/`AppState`, já presentes
 * em qualquer build desta branch — é um JS puro, totalmente compatível
 * com o mecanismo de OTA do EAS Update (não precisa de rebuild nativo).
 *
 * REMOÇÃO FÁCIL (ponto 8 pedido) — esta função é autocontida: remover
 * ESTA função, a constante `HEARTBEAT_INTERVAL_MS`/
 * `HEARTBEAT_DELAY_THRESHOLD_MS` e a chamada a `useJsThreadHeartbeat()`
 * em `app/_layout.tsx` é suficiente pra tirar 100% desta
 * instrumentação, sem deixar nenhum resíduo — não toca em nenhum outro
 * código do app (não é um wrapper em volta de nada existente, só um
 * timer próprio observando a si mesmo).
 *
 * Remover ESTA função e todo chamador dela antes de qualquer
 * merge/publicação fora desta branch de teste.
 */
const HEARTBEAT_INTERVAL_MS = 500;
const HEARTBEAT_DELAY_THRESHOLD_MS = 2000;

export function useJsThreadHeartbeat(): void {
  useEffect(() => {
    let ultimoTickEm = Date.now();

    const intervalId = setInterval(() => {
      const agora = Date.now();
      const atraso_ms = agora - ultimoTickEm - HEARTBEAT_INTERVAL_MS;
      if (atraso_ms > HEARTBEAT_DELAY_THRESHOLD_MS) {
        logPerfTest("js_thread_heartbeat_delay", {
          atraso_ms,
          em: agora,
          app_state: AppState.currentState,
        });
      }
      ultimoTickEm = agora;
    }, HEARTBEAT_INTERVAL_MS);

    return () => clearInterval(intervalId);
  }, []);
}
