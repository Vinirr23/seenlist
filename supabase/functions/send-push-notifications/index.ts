// supabase/functions/send-push-notifications/index.ts
//
// TASK-052 — responsabilidade única: pegar notificações com
// `pushed_at is null`, montar a mensagem + deep link, mandar pra API
// de push do Expo, e marcar como enviada. NUNCA decide "se" notificar
// (isso já foi decidido por quem inseriu a linha em `notifications` —
// os triggers de comentário/curtida, ou o check-new-releases) — só
// entrega o que já está pendente.
//
// Roda com frequência curta (ex.: a cada 2 minutos, ver
// README-cron.md) — não precisa ser diário como o check-new-releases,
// já que comment_reply/comment_like/review_like acontecem a qualquer
// hora.

import { createClient } from "jsr:@supabase/supabase-js@2";
import { sendWebPush, type WebPushSubscription } from "./webPush.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push/send";
const BATCH_SIZE = 100; // limite da API do Expo por requisição

interface NotificationRow {
  id: string;
  user_id: string;
  actor_id: string | null;
  type: string;
  target_type: string | null;
  target_id: string | null;
  target_media_type: string | null;
  target_media_id: number | null;
  target_season_number: number | null;
  target_episode_number: number | null;
  group_count: number;
  payload: Record<string, string | number> | null;
}

/**
 * TASK-052 — um lugar só decide o texto e o link de cada tipo. Se um
 * tipo novo for adicionado no futuro, é só acrescentar um case aqui —
 * evita a mesma lógica duplicada em dois lugares (app mobile pra
 * quando o usuário toca, e aqui pro corpo do push).
 */
function buildMessage(
  n: NotificationRow,
  actorName: string | null,
  commentContext: { mediaType: string; mediaId: number; seasonNumber: number | null; episodeNumber: number | null } | null
): { title: string; body: string; deepLink: string } | null {
  switch (n.type) {
    /*
     * A PEDIDO — texto das notificações reescrito. O padrão antigo
     * colocava o GENÉRICO no título ("📺 Novo episódio disponível") e
     * o específico no corpo. Na tela de bloqueio, muita gente lê só a
     * primeira linha — e ela era idêntica pra toda série, então não
     * dava pra saber DE QUAL série era sem abrir.
     *
     * Agora o título carrega a informação que decide se vale abrir (o
     * nome da série, a pessoa que agiu), e o corpo complementa. O
     * emoji continua: ajuda a reconhecer que é do SeenList de relance,
     * só que agora divide espaço com conteúdo útil em vez de ocupar a
     * linha inteira sozinho.
     */
    case "episode_new": {
      const seriesTitle = n.payload?.seriesTitle ?? "";
      const episodeCode = n.payload?.episodeCode ?? "";
      const episodeName = n.payload?.episodeName ?? "";
      return {
        title: `📺 ${seriesTitle}`,
        // O nome do episódio nem sempre vem preenchido pelo TMDB no
        // dia da estreia — sem esse cuidado, sobrava um traço solto.
        body: episodeName ? `${episodeCode} já saiu: ${episodeName}` : `${episodeCode} já saiu`,
        deepLink: `/series/${n.target_media_id}/season/${n.target_season_number}/episode/${n.target_episode_number}`,
      };
    }
    case "season_premiere": {
      const seriesTitle = n.payload?.seriesTitle ?? "";
      return {
        title: `🎬 ${seriesTitle}`,
        body: `A temporada ${n.target_season_number} estreou hoje.`,
        deepLink: `/series/${n.target_media_id}`,
      };
    }
    case "comment_reply": {
      if (!commentContext) return null;
      const link = commentDeepLink(commentContext, n.target_id);
      return { title: `💬 ${actorName ?? "Alguém"} respondeu você`, body: "Toque para ver a resposta.", deepLink: link };
    }
    case "comment_like": {
      if (!commentContext) return null;
      const link = commentDeepLink(commentContext, n.target_id);
      const title =
        n.group_count > 1
          ? `❤️ ${n.group_count} pessoas curtiram seu comentário`
          : `❤️ ${actorName ?? "Alguém"} curtiu seu comentário`;
      return { title, body: "Toque para ver.", deepLink: link };
    }
    case "review_like": {
      if (!commentContext) return null;
      const link = `/${commentContext.mediaType === "movie" ? "movies" : "series"}/${commentContext.mediaId}#review-${n.target_id}`;
      const title =
        n.group_count > 1
          ? `⭐ ${n.group_count} pessoas curtiram sua avaliação`
          : `⭐ ${actorName ?? "Alguém"} curtiu sua avaliação`;
      return { title, body: "Toque para ver.", deepLink: link };
    }
    /*
     * NOVO (a pedido, 2026-09-29 — "curti um post mas não recebi
     * notificação"). Causa raiz era `notify_like()` no banco: só
     * tratava `target_type` comment/review, então curtida em POST
     * nunca virou linha em `notifications` (ver migration
     * `20260929000002_post_like_notifications.sql`). `n.target_id`
     * aqui é o id do post curtido.
     *
     * CORREÇÃO DE CAUSA RAIZ (2026-10-14, bug real reportado — toque na
     * notificação push de curtida em post levava pra "Unmatched
     * Route"/`seenlist:///`) — o `deepLink` apontava pra
     * `/explore/posts/{id}`, mas a tela de detalhe do post no app
     * mobile vive em `app/posts/[id].tsx` (rota `/posts/{id}`, SEM
     * `/explore`). A lista de notificações dentro do app
     * (`getNotificationRoute` em `app/notifications.tsx`) já usava o
     * caminho certo pro mesmo tipo — só o link embutido no push, feito
     * aqui, estava errado. Precisa de um novo deploy desta function
     * (`supabase functions deploy send-push-notifications`) pra valer
     * — não é algo que um `eas update` do app resolve, o link é montado
     * no servidor.
     */
    case "post_like": {
      const title =
        n.group_count > 1
          ? `❤️ ${n.group_count} pessoas curtiram seu post`
          : `❤️ ${actorName ?? "Alguém"} curtiu seu post`;
      return { title, body: "Toque para ver.", deepLink: `/posts/${n.target_id}` };
    }
    case "recommendation": {
      const mediaType = n.target_media_type; // "movie" | "series"
      const mediaId = n.target_media_id;
      const customMessage = typeof n.payload?.message === "string" ? n.payload.message : null;
      /*
       * `mediaTitle` NÃO é gravado hoje pelo gatilho de recomendação
       * (`20260820000000`, que só guarda `message` no payload) — o
       * código já cai pro texto sem título. Fica preparado de
       * propósito: se um dia o gatilho passar a incluir o título,
       * a notificação melhora sozinha, sem mexer aqui.
       */
      const mediaTitle = typeof n.payload?.mediaTitle === "string" ? n.payload.mediaTitle : null;
      const title = mediaTitle
        ? `🎁 ${actorName ?? "Alguém"} recomendou ${mediaTitle}`
        : `🎁 ${actorName ?? "Alguém"} te recomendou um título`;
      const body = customMessage ? `"${customMessage}"` : "Toque para ver.";
      const deepLink = mediaId && mediaType ? `/${mediaType === "movie" ? "movies" : "series"}/${mediaId}` : "/profile/recommendations";
      return { title, body, deepLink };
    }
    /*
     * NOVO (rodada 29, 2026-09-23) — "Sua semana no SeenList". Inserida
     * por `week-review-notify` (domingo, 15h Brasília — ver comentário
     * grande naquela function pra decisões de horário/escopo), lida
     * daqui como qualquer outro tipo, sem lógica especial de envio.
     * Texto rascunhado sem confirmação do usuário (mesmo padrão já
     * usado pras frases de fallback genéricas da rodada 26) — sinalizar
     * pra revisão, fácil de trocar se não ficar bom.
     */
    case "week_review": {
      const obraTitle = typeof n.payload?.title === "string" ? n.payload.title : null;
      return {
        title: "📅 Sua semana no SeenList está pronta",
        body: obraTitle ? `${obraTitle} foi o destaque — veja e compartilhe.` : "Veja o resumo da sua semana e compartilhe.",
        deepLink: "/week-review",
      };
    }
    /*
     * NOVO (a pedido, 2026-09-29 — "manda as notificações sobre
     * selo"). Envio único (migration `20260929000006_...sql` já
     * insere uma linha por usuário) — decisão explícita do usuário:
     * MESMO texto pra todo mundo (dourado, azul, sem selo), sem
     * branching por `verified_tier`; o "se você foi um dos primeiros
     * 100..." já cobre os três casos sozinho. Sem ator/mídia, então
     * não depende de `actorName`/`commentContext` como os demais.
     */
    case "verified_badge": {
      return {
        title: "✅ Chegaram os selos de verificação",
        body: "Se você foi um dos primeiros 100 cadastrados, seu perfil agora tem o selo azul de verificação 💙",
        deepLink: "/profile",
      };
    }
    /*
     * NOVO (a pedido, 2026-10-02 — "manda a notificação pro
     * raylissonx", que ganhou o selo DEPOIS do envio único acima) —
     * `verified_badge` é o lançamento (29/09), texto fixo "chegaram os
     * selos... primeiros 100 cadastrados" — não faz sentido reenviar
     * esse texto pra quem ganha o selo numa atribuição avulsa,
     * posterior. Tipo novo, texto próprio, mesmo padrão (sem
     * ator/mídia).
     */
    case "verified_badge_granted": {
      return {
        title: "✅ Você tem o selo de verificação!",
        body: "Seu perfil no SeenList agora mostra o selo de verificação ✨",
        deepLink: "/profile",
      };
    }
    /*
     * NOVO (2026-10-07) — "só chegou no sininho, não chegou push" pras
     * 5 notificações de co-dono de lista. Causa raiz: essas 5 linhas já
     * eram inseridas (direto pelo client até ontem, agora pelo trigger
     * `lists_notify_coowner_events`, ver migration
     * `20261007000000_lists_coowner_notify_trigger.sql`), mas este
     * `switch` nunca teve um `case` pra elas — caía direto no
     * `default: return null`, que `claim_pending_notifications` já
     * marca como processada mesmo sem push nenhum (ver comentário logo
     * abaixo do loop principal, "sem tokens não significa tentar de
     * novo depois" — mesma regra vale pra "sem mensagem"). `listName`
     * vem do `payload` que o trigger grava; `target_id` é o id da
     * lista (`new.id` lá no trigger) em todos os 5 casos.
     */
    case "list_coowner_invite": {
      const listName = typeof n.payload?.listName === "string" ? n.payload.listName : "";
      return {
        title: `👥 ${actorName ?? "Alguém"} te convidou`,
        body: listName ? `Pra participar da lista "${listName}".` : "Pra participar de uma lista.",
        deepLink: "/notifications",
      };
    }
    case "list_coowner_accepted": {
      const listName = typeof n.payload?.listName === "string" ? n.payload.listName : "";
      return {
        title: `👥 ${actorName ?? "Alguém"} aceitou seu convite`,
        body: listName ? `Agora vocês dois editam "${listName}" juntos.` : "Toque para ver a lista.",
        deepLink: n.target_id ? `/lists/${n.target_id}` : "/lists",
      };
    }
    case "list_coowner_declined": {
      const listName = typeof n.payload?.listName === "string" ? n.payload.listName : "";
      return {
        title: `${actorName ?? "Alguém"} recusou seu convite`,
        body: listName ? `Pra participar de "${listName}".` : "Toque para ver.",
        deepLink: n.target_id ? `/lists/${n.target_id}` : "/lists",
      };
    }
    case "list_coowner_left": {
      const listName = typeof n.payload?.listName === "string" ? n.payload.listName : "";
      return {
        title: `${actorName ?? "Alguém"} saiu da lista`,
        body: listName ? `"${listName}" voltou a ser só sua.` : "Toque para ver.",
        deepLink: n.target_id ? `/lists/${n.target_id}` : "/lists",
      };
    }
    case "list_coowner_removed": {
      const listName = typeof n.payload?.listName === "string" ? n.payload.listName : "";
      return {
        title: "Você foi removido de uma lista",
        body: listName ? `${actorName ?? "O dono"} removeu você de "${listName}".` : "Toque para ver suas listas.",
        deepLink: "/lists",
      };
    }
    /*
     * NOVO (2026-12-01) — estreia de filme no cinema (Brasil, estreia
     * ampla). Inserida por `check-movie-releases` (cron 01:01 Brasília)
     * nos marcos 7 dias / 1 dia / hoje — `payload.daysUntil` diz qual.
     * Textos aprovados pelo usuário. Se `title` faltar (não deve), cai
     * num título genérico em vez de mandar push com título vazio.
     */
    case "movie_release": {
      if (!n.target_media_id) return null;
      const movieTitle = typeof n.payload?.title === "string" && n.payload.title ? n.payload.title : "Filme da sua lista";
      const daysUntil = typeof n.payload?.daysUntil === "number" ? n.payload.daysUntil : null;
      const body =
        daysUntil === 0
          ? "Estreia hoje no cinema"
          : daysUntil === 1
            ? "Estreia amanhã no cinema"
            : daysUntil !== null && daysUntil > 1
              ? `Faltam ${daysUntil} dias para estrear no cinema`
              : "Estreia em breve no cinema";
      return { title: `🎬 ${movieTitle}`, body, deepLink: `/movies/${n.target_media_id}` };
    }
    /*
     * NOVO (2026-12-01) — série cancelada / renovada. Inseridas por
     * `syncSeriesLifecycle` (dentro de `check-new-releases`). Renovada =
     * o TMDB passou a listar uma temporada a mais (`payload.seasonNumber`);
     * cancelada = status `Canceled`. TEXTOS PROPOSTOS — aguardam aprovação.
     */
    case "series_renewed": {
      if (!n.target_media_id) return null;
      const seriesTitle = typeof n.payload?.title === "string" && n.payload.title ? n.payload.title : "Série da sua lista";
      const seasonNumber = typeof n.payload?.seasonNumber === "number" ? n.payload.seasonNumber : null;
      return {
        title: `🔄 ${seriesTitle}`,
        body: seasonNumber ? `Ganhou uma nova temporada (temporada ${seasonNumber})` : "Ganhou uma nova temporada",
        deepLink: `/series/${n.target_media_id}`,
      };
    }
    case "series_canceled": {
      if (!n.target_media_id) return null;
      const seriesTitle = typeof n.payload?.title === "string" && n.payload.title ? n.payload.title : "Série da sua lista";
      return { title: `🛑 ${seriesTitle}`, body: "Foi cancelada", deepLink: `/series/${n.target_media_id}` };
    }
    /*
     * NOVO (2026-10-07) — "Novidades": notificação de lançamento,
     * reutilizável pra qualquer anúncio futuro (ver migration
     * `20261007030000_whats_new.sql`). Texto fixo, sem ator/mídia —
     * o conteúdo de verdade (quais features, com que descrição) mora
     * em `whats_new_entries` e é só lido dentro do app, na tela que
     * este deep link abre.
     */
    case "whats_new": {
      return {
        title: "✨ Chegaram novidades no SeenList",
        body: "Toque para ver o que mudou.",
        deepLink: "/whats-new",
      };
    }
    default:
      return null;
  }
}

function commentDeepLink(
  ctx: { mediaType: string; mediaId: number; seasonNumber: number | null; episodeNumber: number | null },
  commentId: string | null
): string {
  const base = ctx.mediaType === "movie" ? `/movies/${ctx.mediaId}/comments` : `/series/${ctx.mediaId}/comments`;
  const withEpisode =
    ctx.seasonNumber != null && ctx.episodeNumber != null
      ? `/series/${ctx.mediaId}/season/${ctx.seasonNumber}/episode/${ctx.episodeNumber}/comments`
      : base;
  return `${withEpisode}?highlight=${commentId}`;
}

Deno.serve(async () => {
  const supabase = createClient(SUPABASE_URL, SERVICE_ROLE_KEY);

  /*
   * CORREÇÃO (bug real, reportado com print — mesmo episódio
   * chegando ~30 vezes, depois 7 vezes num caso novo) — antes,
   * `pushed_at` só era marcado no FIM da função, depois de todo o
   * trabalho de montar mensagem, buscar token e ENVIAR de verdade
   * (Expo + Web Push, com criptografia por pessoa — trabalho real,
   * não instantâneo). Com muita gente seguindo a mesma série, isso
   * passa fácil dos 2 minutos entre uma execução do cron e a
   * próxima — a rodada seguinte fazia a MESMA busca (`pushed_at is
   * null`), encontrava as MESMAS linhas ainda sem marca, e reenviava
   * tudo de novo.
   *
   * Primeira correção (histórica): "reservar" as linhas ANTES de
   * gastar tempo com elas — só que isso foi feito em DOIS passos
   * (`SELECT` pendentes, depois `UPDATE pushed_at`). Resolve
   * execuções em SEQUÊNCIA (um ciclo de cron atrás do outro) pegarem
   * a mesma notificação de novo — mas NÃO resolve execuções
   * SOBREPOSTAS (rodando ao mesmo tempo de verdade). `net.http_post`
   * (como o cron chama esta function, ver README-cron.md) não espera
   * a chamada anterior terminar antes de disparar a próxima a cada 2
   * minutos — se uma execução demorar mais que isso (lentidão pro
   * Expo/navegador, pico de pendentes), várias rodam ao mesmo tempo.
   * Entre o `SELECT` de uma e o `UPDATE` de outra, as duas podiam
   * enxergar a MESMA notificação como "ainda não enviada" — e cada
   * execução só sabe da PRÓPRIA tentativa, então o `push_result`
   * gravado no fim mostrava só 1 envio, mesmo com várias tendo saído
   * de verdade (a última execução a gravar sobrescrevia o resultado
   * das anteriores).
   *
   * Corrigido de vez com `claim_pending_notifications` (ver migration
   * `20260902000000`) — um ÚNICO comando atômico (`UPDATE ... FOR
   * UPDATE SKIP LOCKED ... RETURNING`), que garante que cada linha só
   * pode ser reivindicada por UMA execução, mesmo com várias rodando
   * ao mesmo tempo de verdade.
   */
  const { data: pending, error } = await supabase.rpc("claim_pending_notifications", { p_limit: 500 });

  if (error) {
    console.error("[send-push-notifications] Falha ao reivindicar pendentes", error);
    return new Response(JSON.stringify({ error: error.message }), { status: 500 });
  }
  if (!pending || pending.length === 0) {
    return new Response(JSON.stringify({ sent: 0 }), { headers: { "Content-Type": "application/json" } });
  }

  /*
   * A PEDIDO — depois de uma investigação longa (tokens, logs,
   * cruzar tabela) pra descobrir que uma notificação específica não
   * chegou, fica registrado aqui: em vez de só `pushed_at` (um
   * timestamp cego, que não diz se o envio deu certo), cada
   * notificação processada agora grava um resumo de verdade do que
   * aconteceu — quantos tokens/inscrições existiam, quantos deram
   * certo, e o motivo de cada falha. Da próxima vez que "não
   * chegou" acontecer, uma consulta só (`select push_result from
   * notifications where id = ...`) já responde, sem precisar
   * reconstruir a investigação inteira de novo.
   */
  const pushResultByNotificationId = new Map<
    string,
    { hasToken: boolean; hasWebSub: boolean; appSent: number; appFailed: number; webSent: number; webFailed: number; webErrors: string[] }
  >();
  function getResult(notificationId: string) {
    let result = pushResultByNotificationId.get(notificationId);
    if (!result) {
      result = { hasToken: false, hasWebSub: false, appSent: 0, appFailed: 0, webSent: 0, webFailed: 0, webErrors: [] };
      pushResultByNotificationId.set(notificationId, result);
    }
    return result;
  }

  // `claim_pending_notifications` (chamado lá em cima) já reivindicou
  // e marcou `pushed_at` destas linhas de forma atômica — não precisa
  // de um `UPDATE` separado aqui (era exatamente esse segundo passo,
  // feito fora de qualquer atomicidade, que causava a duplicata).

  // Actor names (só pro que precisa: comment_reply/comment_like/review_like)
  const actorIds = [...new Set(pending.map((n) => n.actor_id).filter((id): id is string => !!id))];
  const { data: actors } = actorIds.length
    ? await supabase.from("profiles").select("user_id, display_name, username").in("user_id", actorIds)
    : { data: [] as { user_id: string; display_name: string | null; username: string }[] };
  const actorNameById = new Map((actors ?? []).map((a) => [a.user_id, a.display_name || a.username]));

  // Contexto de comentário/review (media_type/id/season/episode) — só lookup interno, não é TMDB.
  const commentIds = pending.filter((n) => n.type.startsWith("comment_")).map((n) => n.target_id).filter(Boolean) as string[];
  const reviewIds = pending.filter((n) => n.type === "review_like").map((n) => n.target_id).filter(Boolean) as string[];

  const { data: commentRows } = commentIds.length
    ? await supabase.from("comments").select("id, media_type, media_id, season_number, episode_number").in("id", commentIds)
    : { data: [] };
  const { data: reviewRows } = reviewIds.length
    ? await supabase.from("reviews").select("id, media_type, media_id, season_number, episode_number").in("id", reviewIds)
    : { data: [] };

  const contextById = new Map(
    [...(commentRows ?? []), ...(reviewRows ?? [])].map((r) => [
      r.id,
      { mediaType: r.media_type, mediaId: r.media_id, seasonNumber: r.season_number, episodeNumber: r.episode_number },
    ])
  );

  // Tokens de todos os destinatários de uma vez.
  const userIds = [...new Set(pending.map((n) => n.user_id))];
  /*
   * A PEDIDO — auditoria a fundo, mesmo padrão de bug do
   * check-new-releases. Com até 500 notificações pendentes por
   * rodada, e cada usuário podendo ter múltiplos tokens/inscrições,
   * essas duas buscas podiam chegar perto (ou passar) do limite de
   * 1000 linhas do Supabase — menos certeza de que já estava
   * acontecendo de verdade (diferente de `series_status`, onde a
   * conta batia claramente), mas o mesmo risco existe, então
   * corrigido por precaução, mesmo padrão de paginação (contagem
   * primeiro, depois todas as páginas em paralelo).
   */
  const PAGE_SIZE = 1000;

  /*
   * CORREÇÃO (bug real, achado em 2026-08-26 auditando o mesmo padrão
   * que causou o bug de status/paginação do web — ver comentário
   * grande em `apps/web/lib/queries/seriesCategoryRecalc.ts` e em
   * `check-new-releases/index.ts`) — as duas paginações desta função
   * buscavam as páginas em PARALELO sem nenhuma ordenação (`.order()`)
   * explícita. Sem isso, o Postgres/PostgREST não garante que a
   * página 2 comece exatamente onde a página 1 parou — com até 500
   * notificações pendentes por rodada (cada usuário podendo ter
   * múltiplos tokens/inscrições), essas buscas podem passar de 1000
   * linhas, e um usuário podia silenciosamente ficar de fora de uma
   * página, nunca recebendo o push daquela rodada (sem erro nenhum).
   *
   * Ordenar por `(user_id, id)` — `id` é a coluna que a própria
   * migration de deduplicação (`20260831000000_push_tokens_dedup.sql`)
   * já usa como desempate — torna cada página determinística.
   */
  const { count: tokenCount } = await supabase.from("push_tokens").select("id", { count: "exact", head: true }).in("user_id", userIds);
  const tokenPages = await Promise.all(
    Array.from({ length: Math.ceil((tokenCount ?? 0) / PAGE_SIZE) }, (_, i) =>
      supabase
        .from("push_tokens")
        .select("id, user_id, token")
        .in("user_id", userIds)
        .order("user_id", { ascending: true })
        .order("id", { ascending: true })
        .range(i * PAGE_SIZE, i * PAGE_SIZE + PAGE_SIZE - 1)
        .then(({ data }) => data ?? [])
    )
  );
  const tokenRows = tokenPages.flat();

  /*
   * A PEDIDO — envio Web Push (navegador), em paralelo ao Expo (app).
   * Motivo (dado real do painel): D7 de 36% com app vs 4% só site, e
   * 81% da base está só no site. Quem tem os dois recebe pelos dois —
   * é o comportamento certo: a pessoa pode estar no computador com o
   * celular longe.
   */
  const { data: webSubRows } = await (async () => {
    const { count: webSubCount } = await supabase
      .from("web_push_subscriptions")
      .select("id", { count: "exact", head: true })
      .in("user_id", userIds);
    // CORREÇÃO (mesmo achado documentado acima, na paginação de
    // `push_tokens`) — `id` aqui é a própria chave primária de
    // `web_push_subscriptions` (ver migration
    // `20260828000000_web_push_subscriptions.sql`).
    const pages = await Promise.all(
      Array.from({ length: Math.ceil((webSubCount ?? 0) / PAGE_SIZE) }, (_, i) =>
        supabase
          .from("web_push_subscriptions")
          .select("id, user_id, endpoint, p256dh, auth")
          .in("user_id", userIds)
          .order("user_id", { ascending: true })
          .order("id", { ascending: true })
          .range(i * PAGE_SIZE, i * PAGE_SIZE + PAGE_SIZE - 1)
          .then(({ data }) => data ?? [])
      )
    );
    return { data: pages.flat() };
  })();
  const webSubsByUser = new Map<string, WebPushSubscription[]>();
  for (const s of (webSubRows ?? []) as WebPushSubscription[]) {
    const list = webSubsByUser.get(s.user_id) ?? [];
    list.push(s);
    webSubsByUser.set(s.user_id, list);
  }
  const webQueue: { sub: WebPushSubscription; title: string; body: string; url: string; tag: string }[] = [];
  const tokensByUser = new Map<string, { id: string; token: string }[]>();
  for (const t of tokenRows ?? []) {
    const list = tokensByUser.get(t.user_id) ?? [];
    list.push({ id: t.id, token: t.token });
    tokensByUser.set(t.user_id, list);
  }

  const expoMessages: { to: string; title: string; body: string; data: { deepLink: string; notificationId: string } }[] = [];
  const processedNotificationIds: string[] = [];
  const tokenIdByExpoToken = new Map<string, string>();

  for (const n of pending as NotificationRow[]) {
    const context = n.target_id ? contextById.get(n.target_id) ?? null : null;
    const message = buildMessage(n, n.actor_id ? actorNameById.get(n.actor_id) ?? null : null, context ?? null);

    processedNotificationIds.push(n.id); // marcada como processada de qualquer forma — sem tokens não significa "tentar de novo depois"

    if (!message) continue;

    const tokens = tokensByUser.get(n.user_id) ?? [];
    if (tokens.length > 0) getResult(n.id).hasToken = true;
    for (const t of tokens) {
      tokenIdByExpoToken.set(t.token, t.id);
      expoMessages.push({ to: t.token, title: message.title, body: message.body, data: { deepLink: message.deepLink, notificationId: n.id } });
    }

    const webSubs = webSubsByUser.get(n.user_id) ?? [];
    if (webSubs.length > 0) getResult(n.id).hasWebSub = true;
    for (const sub of webSubs) {
      webQueue.push({
        sub,
        title: message.title,
        body: message.body,
        // O deep link do app usa o mesmo formato de caminho do site,
        // então serve para os dois sem conversão.
        url: message.deepLink,
        // Agrupa por notificação: se a mesma chegar duas vezes, o
        // navegador substitui em vez de empilhar.
        tag: n.id,
      });
    }
  }

  let sentCount = 0;
  const invalidTokens: string[] = [];
  const ticketErrors: unknown[] = [];

  for (let i = 0; i < expoMessages.length; i += BATCH_SIZE) {
    const batch = expoMessages.slice(i, i + BATCH_SIZE);
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(batch),
      });
      const apiResult = await response.json();
      const tickets: { status: string; details?: { error?: string } }[] = apiResult.data ?? [];

      tickets.forEach((ticket, index) => {
        const originalMessage = batch[index];
        const notifResult = getResult(originalMessage.data.notificationId);
        if (ticket.status === "ok") {
          sentCount += 1;
          notifResult.appSent += 1;
        } else if (ticket.details?.error === "DeviceNotRegistered") {
          invalidTokens.push(originalMessage.to);
          notifResult.appFailed += 1;
        } else {
          console.error("[send-push-notifications] Ticket com erro", ticket);
          ticketErrors.push(ticket);
          notifResult.appFailed += 1;
        }
      });
    } catch (error) {
      console.error("[send-push-notifications] Falha ao chamar API do Expo", error);
    }
  }

  /*
   * Envio web: um a um, porque cada mensagem é cifrada com as chaves
   * de UM navegador específico — não existe lote como no Expo. São
   * disparadas em paralelo (`Promise.all`) pra não virar fila lenta.
   */
  let webSentCount = 0;
  const expiredWebSubIds: string[] = [];
  if (webQueue.length > 0) {
    const results = await Promise.all(
      webQueue.map(async (item) => {
        const result = await sendWebPush(item.sub, { title: item.title, body: item.body, url: item.url, tag: item.tag });
        return { id: item.sub.id, notificationId: item.tag, ...result };
      })
    );
    for (const r of results) {
      const trackedResult = getResult(r.notificationId);
      if (r.ok) {
        webSentCount += 1;
        trackedResult.webSent += 1;
      } else {
        trackedResult.webFailed += 1;
        if (r.error) trackedResult.webErrors.push(r.expired ? `expirado (${r.error})` : r.error);
      }
      if (r.expired) expiredWebSubIds.push(r.id);
    }
  }

  // Inscrição que o navegador declarou morta (404/410) sai da tabela —
  // mesma lógica dos tokens inválidos do Expo logo abaixo.
  if (expiredWebSubIds.length > 0) {
    await supabase.from("web_push_subscriptions").delete().in("id", expiredWebSubIds);
  }

  // Remove tokens inválidos automaticamente (item explícito da tarefa).
  if (invalidTokens.length > 0) {
    const idsToRemove = invalidTokens.map((t) => tokenIdByExpoToken.get(t)).filter((id): id is string => !!id);
    if (idsToRemove.length > 0) {
      await supabase.from("push_tokens").delete().in("id", idsToRemove);
    }
  }

  // A marcação de `pushed_at` agora acontece bem antes (ver comentário
  // grande logo depois de buscar `pending`, no início da função) —
  // esse bloco no fim virou redundante, removido.

  /*
   * A PEDIDO — grava o resumo por notificação (ver comentário grande
   * lá em cima, junto de `pushResultByNotificationId`). Só grava
   * quem teve mensagem construída de verdade (`buildMessage`
   * retornou algo) — o resto nunca entrou no mapa, não teria nada
   * útil pra registrar.
   */
  const resultUpdates = Array.from(pushResultByNotificationId.entries()).map(([id, result]) => ({ id, result }));
  if (resultUpdates.length > 0) {
    await Promise.all(
      resultUpdates.map(({ id, result }) => supabase.from("notifications").update({ push_result: result }).eq("id", id))
    );
  }

  return new Response(
    JSON.stringify({
      processed: processedNotificationIds.length,
      sent: sentCount,
      webSent: webSentCount,
      invalidTokensRemoved: invalidTokens.length,
      expiredWebSubsRemoved: expiredWebSubIds.length,
      ticketErrors, // TEMPORÁRIO — debug do bug de push não chegando; remover depois de achar a causa.
    }),
    { headers: { "Content-Type": "application/json" } }
  );
});
