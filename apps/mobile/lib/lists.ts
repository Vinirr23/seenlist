import { supabase, getCurrentAuthUser } from "@/lib/supabase";
import { fetchDisplaySummaries, fetchDisplaySummariesCached } from "@/lib/library";
import type { VerifiedTier } from "./publicProfile";

/**
 * LISTA COMPARTILHADA (2026-10-06) — retomada do zero, ver
 * `claude/SEENLIST-FEATURE-2026-10-06-lista-compartilhada.md` no
 * projeto pra todo o histórico de decisões. Sempre no máximo 1
 * co-dono por lista (nunca um grupo) — por isso 2 colunas na própria
 * tabela `lists` (migration `20261006000000_lists_co_owner.sql`), não
 * uma tabela de colaboradores.
 *
 * Co-dono tem direito IGUAL só sobre os ITENS da lista (adicionar/
 * remover) — nome e exclusão da lista continuam exclusivos de quem
 * criou (`ownerId`). Isso é reforçado no banco (RLS + trigger), não só
 * escondido na UI.
 */
/**
 * NOVO (2026-10-14 — "listas compartilhadas parecem individuais",
 * mockup aprovado). Perfil básico de um participante, sem o `status`
 * (que só faz sentido pro co-dono, nunca pro dono original).
 */
export interface ListParticipantProfile {
  userId: string;
  username: string;
  displayName: string | null;
  avatarUrl: string | null;
  verifiedTier: VerifiedTier;
}

export interface ListCoOwner extends ListParticipantProfile {
  status: "pending" | "accepted";
}

export interface UserList {
  id: string;
  name: string;
  createdAt: string;
  ownerId: string;
  coOwner: ListCoOwner | null;
  /**
   * NOVO (2026-10-14) — perfil do DONO ORIGINAL, só preenchido quando
   * `isCoOwnedByMe` é true (ou seja, só quando EU NÃO sou o dono).
   * Antes disto, a única pessoa que `attachParticipantProfiles`
   * buscava era o co-dono — do ponto de vista de quem É o co-dono,
   * `coOwner` acaba sendo o PRÓPRIO perfil (a linha do banco não
   * distingue quem está olhando), então não existia nenhum jeito de
   * mostrar o avatar do dono original pra quem é convidado. Sem isso,
   * o indicador "2 participantes" não teria como desenhar os dois
   * avatares do lado de quem é co-dono.
   */
  ownerProfile: ListParticipantProfile | null;
  /** Lista onde EU sou o co-dono (não o dono original) — controla o que a UI deixa eu fazer (não posso renomear/apagar). */
  isCoOwnedByMe: boolean;
}

/**
 * CACHE DE MÓDULO (2026-09-27, Etapa 3 — bug real reportado: "quando
 * entro nas bibliotecas... minhas listas... recarrega") — `app/lists/
 * index.tsx` é uma rota de PRIMEIRO NÍVEL (fora de `(tabs)`), então
 * desmonta de verdade sempre que você sai e volta — sem cache nenhum,
 * `useMyLists` refazia a busca do zero (com esqueleto) toda vez.
 *
 * Mesmo padrão já validado nesta auditoria pra `movieDetails.ts`/
 * `seriesDetails.ts` (`peekCachedMovieDetails`/`peekCachedSeriesDetails`):
 * TTL curto (5 min — as próprias listas mudam pouco, e criar/remover
 * lista já chama `refetch()` explicitamente, então não depende do TTL
 * pra ficar em dia), e o hook consumidor decide ANTES de mostrar
 * esqueleto se já tem algo em cache pra mostrar na hora.
 *
 * Chave por `userId` (não é dado global como `useDiscoverList` — é a
 * lista de UMA pessoa) — sem isso, trocar de conta no mesmo aparelho
 * sem reiniciar o app poderia mostrar as listas da conta anterior.
 */
const MY_LISTS_CACHE_TTL_MS = 5 * 60 * 1000;
let myListsCache: { userId: string; data: UserList[]; expiresAt: number } | null = null;

export function peekCachedMyLists(userId: string): UserList[] | null {
  return myListsCache && myListsCache.userId === userId && myListsCache.expiresAt > Date.now()
    ? myListsCache.data
    : null;
}

export interface ListItem {
  id: string;
  mediaType: "movie" | "series";
  mediaId: number;
  title: string;
  posterPath: string | null;
}

export interface ListWithPreview extends UserList {
  previewPosters: (string | null)[];
  itemCount: number;
}

/**
 * Idêntico a useMyLists do web, + co-dono (2026-10-06). A consulta
 * agora traz tanto as listas que EU criei quanto as que fui convidado
 * pra co-dono de (a RLS já permite SELECT nos dois casos — ver a
 * migration de co-dono) — sem isso, o client ia continuar assumindo
 * "toda linha que voltou é minha lista", o que não é mais verdade.
 */
export async function fetchMyLists(): Promise<UserList[]> {
  const {
    data: { user },
  } = await getCurrentAuthUser();

  const { data, error } = await supabase
    .from("lists")
    .select("id, name, created_at, user_id, co_owner_id, co_owner_status")
    .order("created_at", { ascending: false });
  if (error) throw error;

  const result = await attachParticipantProfiles(data ?? [], user?.id ?? null);

  if (user) {
    myListsCache = { userId: user.id, data: result, expiresAt: Date.now() + MY_LISTS_CACHE_TTL_MS };
  }

  return result;
}

interface RawListRow {
  id: string;
  name: string;
  created_at: string;
  user_id: string;
  co_owner_id: string | null;
  co_owner_status: "pending" | "accepted" | null;
}

/**
 * `lists.co_owner_id`/`lists.user_id` referenciam `auth.users`, não
 * `public.profiles` direto — não dá pra embutir num só `select` do
 * PostgREST (mesmo motivo pelo qual `fetchNotifications` busca
 * `actor_id` separado). Uma única consulta em lote busca o perfil de
 * todos os co-donos E donos distintos de uma vez (nunca uma consulta
 * por lista).
 *
 * NOVO (2026-10-14) — além do co-dono (como já era), agora também
 * busca o perfil do DONO ORIGINAL, mas só das linhas onde `viewerId`
 * NÃO é o dono (`row.user_id !== viewerId`) — ou seja, só quando EU
 * sou o convidado. Quando EU sou o dono, "meu próprio avatar" já vem
 * de `useCurrentUser()` na tela, então buscar meu próprio perfil de
 * novo aqui seria uma consulta desperdiçada.
 */
async function attachParticipantProfiles(rows: RawListRow[], viewerId: string | null): Promise<UserList[]> {
  const coOwnerIds = rows.map((r) => r.co_owner_id).filter((id): id is string => Boolean(id));
  const ownerIdsNeeded = rows.filter((r) => viewerId !== null && r.user_id !== viewerId).map((r) => r.user_id);
  const allProfileIds = [...new Set([...coOwnerIds, ...ownerIdsNeeded])];

  const { data: profiles } =
    allProfileIds.length > 0
      ? await supabase.from("profiles").select("user_id, username, display_name, avatar_url, verified_tier").in("user_id", allProfileIds)
      : { data: [] as { user_id: string; username: string; display_name: string | null; avatar_url: string | null; verified_tier: string | null }[] };
  const profileById = new Map((profiles ?? []).map((p) => [p.user_id, p]));

  function toParticipantProfile(profile: NonNullable<ReturnType<typeof profileById.get>>): ListParticipantProfile {
    return {
      userId: profile.user_id,
      username: profile.username,
      displayName: profile.display_name,
      avatarUrl: profile.avatar_url,
      verifiedTier: (profile.verified_tier as VerifiedTier) ?? null,
    };
  }

  return rows.map((row) => {
    const coOwnerProfile = row.co_owner_id ? profileById.get(row.co_owner_id) : null;
    const isCoOwnedByMe = viewerId !== null && row.co_owner_id === viewerId;
    const ownerProfile = isCoOwnedByMe ? profileById.get(row.user_id) : null;
    return {
      id: row.id,
      name: row.name,
      createdAt: row.created_at,
      ownerId: row.user_id,
      coOwner: coOwnerProfile && row.co_owner_status ? { ...toParticipantProfile(coOwnerProfile), status: row.co_owner_status } : null,
      ownerProfile: ownerProfile ? toParticipantProfile(ownerProfile) : null,
      isCoOwnedByMe,
    };
  });
}

/** Idêntico a useCreateList do web. */
export async function createList(name: string): Promise<void> {
  const trimmed = name.trim();
  if (!trimmed) return;

  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { error } = await supabase.from("lists").insert({ user_id: user.id, name: trimmed });
  if (error) throw error;
}

/** Idêntico a useAddToList do web — upsert ignora duplicata (mesmo item não entra duas vezes na mesma lista). */
export async function addToList(listId: string, mediaType: "movie" | "series", mediaId: number): Promise<void> {
  const { error } = await supabase
    .from("list_items")
    .upsert({ list_id: listId, media_type: mediaType, media_id: mediaId }, { onConflict: "list_id,media_type,media_id", ignoreDuplicates: true });
  if (error) throw error;
}

/**
 * TASK-172 (achado real — mesmo do web) — faltava desde sempre: dava
 * pra criar lista e adicionar item, mas nunca pra ver o que tinha
 * dentro. Junta `list_items` com o resumo do TMDB (título/pôster).
 */
export async function fetchListItems(listId: string, language = "pt-BR"): Promise<ListItem[]> {
  const { data: rows, error } = await supabase
    .from("list_items")
    .select("id, media_type, media_id, added_at")
    .eq("list_id", listId)
    .order("added_at", { ascending: false });
  if (error) throw error;
  if (!rows || rows.length === 0) return [];

  const movieIds = rows.filter((r) => r.media_type === "movie").map((r) => r.media_id);
  const seriesIds = rows.filter((r) => r.media_type === "series").map((r) => r.media_id);
  const summaries = await fetchDisplaySummaries(movieIds, seriesIds, language);

  return rows.map((row) => {
    const summary = row.media_type === "movie" ? summaries.movies[row.media_id] : summaries.series[row.media_id];
    return {
      id: row.id,
      mediaType: row.media_type as "movie" | "series",
      mediaId: row.media_id,
      title: summary?.title ?? (row.media_type === "movie" ? `Filme #${row.media_id}` : `Série #${row.media_id}`),
      posterPath: summary?.posterPath ?? null,
    };
  });
}

export async function removeFromList(itemId: string): Promise<void> {
  const { error } = await supabase.from("list_items").delete().eq("id", itemId);
  if (error) throw error;
}

export async function deleteList(listId: string): Promise<void> {
  const { error } = await supabase.from("lists").delete().eq("id", listId);
  if (error) throw error;
}

/**
 * Porta de `useMyListsWithPreview` do web — "Minhas listas" com
 * efeito baralho (até 4 pôsteres mais recentes por lista, o resto só
 * conta pra `itemCount`). Uma única consulta busca os itens de TODAS
 * as listas de uma vez (não uma consulta por lista), evitando N+1.
 */
export async function fetchMyListsWithPreview(language = "pt-BR"): Promise<ListWithPreview[]> {
  const {
    data: { user },
  } = await getCurrentAuthUser();

  const { data: rawLists, error } = await supabase
    .from("lists")
    .select("id, name, created_at, user_id, co_owner_id, co_owner_status")
    .order("created_at", { ascending: false });
  if (error) throw error;
  if (!rawLists || rawLists.length === 0) return [];

  const lists = await attachParticipantProfiles(rawLists, user?.id ?? null);

  const listIds = lists.map((l) => l.id);
  const { data: allItems, error: itemsError } = await supabase
    .from("list_items")
    .select("list_id, media_type, media_id, added_at")
    .in("list_id", listIds)
    .order("added_at", { ascending: false });
  if (itemsError) throw itemsError;

  const previewItemsByList = new Map<string, { media_type: "movie" | "series"; media_id: number }[]>();
  const countByList = new Map<string, number>();
  for (const item of allItems ?? []) {
    countByList.set(item.list_id, (countByList.get(item.list_id) ?? 0) + 1);
    const bucket = previewItemsByList.get(item.list_id) ?? [];
    if (bucket.length < 4) {
      bucket.push({ media_type: item.media_type as "movie" | "series", media_id: item.media_id });
      previewItemsByList.set(item.list_id, bucket);
    }
  }

  const movieIds: number[] = [];
  const seriesIds: number[] = [];
  for (const items of previewItemsByList.values()) {
    for (const item of items) {
      if (item.media_type === "movie") movieIds.push(item.media_id);
      else seriesIds.push(item.media_id);
    }
  }
  // CORREÇÃO (2026-11-30, "Minhas listas" demorava a carregar na abertura do app) — antes: `fetchDisplaySummaries`
  // (sem cache, faixa "bulk" compartilhada com recálculo/biblioteca/"Em breve" → ficava na fila atrás deles).
  // Agora: cache em memória de 5 min (pôsteres já buscados pela biblioteca nem vão à rede) + faixa "interactive"
  // pros que faltam (não espera vaga na fila "bulk"). `fetchListItems` (detalhe da lista) NÃO foi alterada.
  const { movies, series } = await fetchDisplaySummariesCached(movieIds, seriesIds, language, "interactive");

  return lists.map((list) => {
    const items = previewItemsByList.get(list.id) ?? [];
    const previewPosters = items.map((item) => {
      const summary = item.media_type === "movie" ? movies[item.media_id] : series[item.media_id];
      return summary?.posterPath ?? null;
    });
    return {
      ...list,
      previewPosters,
      itemCount: countByList.get(list.id) ?? 0,
    };
  });
}

/**
 * CORREÇÃO DE CAUSA RAIZ (2026-10-07, bug real reportado em teste
 * manual — "Não foi possível enviar o convite agora", e a 2ª tentativa
 * pro mesmo usuário já dava "Esta lista já tem um convite ativo") —
 * as 5 funções abaixo inseriam a notificação (`insert` em
 * `notifications`) DIRETO pelo app. A RLS de `notifications` só libera
 * cada usuário ler a própria caixa — nunca inserir notificação EM NOME
 * de outra pessoa. Isso derrubava sempre o `insert`, mas só DEPOIS do
 * `update` em `lists` já ter sido aplicado (ex.: o convite "pending"
 * ficava gravado de verdade) — por isso o erro genérico na 1ª
 * tentativa e "já tem convite ativo" na 2ª, mesmo sem nenhuma
 * notificação nunca ter chegado.
 *
 * Todo o resto do app que notifica OUTRA pessoa (recomendação,
 * curtida, resposta de comentário, selo concedido etc.) já resolve
 * isso com um trigger `SECURITY DEFINER` no banco, nunca com `insert`
 * direto do client (ver comentário de
 * `20260820000000_recommendation_notifications.sql`). A funcionalidade
 * de co-dono quebrou essa convenção sem querer. Corrigido com o mesmo
 * padrão: `lists_notify_coowner_events()` (trigger `AFTER UPDATE on
 * lists`, migration `20261007000000_lists_coowner_notify_trigger.sql`)
 * passou a inserir a notificação certa pra cada transição — a MESMA
 * lógica que estava aqui, só do lado do banco, que tem permissão de
 * ignorar a RLS. As 5 funções abaixo agora só fazem o `update` em
 * `lists`; o parâmetro de nome/id usado só pro `insert` antigo
 * (`listName`/`ownerId`/`coOwnerId`) ficou na assinatura pra não
 * quebrar quem já chama — o trigger lê o nome/id certo direto da linha
 * da própria `lists`, não precisa mais que o client mande de novo.
 */

/**
 * Convida alguém pra co-dono da lista — busca por username (reaproveita
 * `fetchUserSearch`, o mesmo mecanismo de "Descobrir pessoas"). Só o
 * dono original pode convidar (reforçado pela RLS: `with check` da
 * policy de update exige `user_id = auth.uid()` OU `co_owner_id =
 * auth.uid()`, e o trigger bloqueia o co-dono de setar um convite —
 * ele só pode aceitar/recusar o próprio). Falha se a lista já tiver um
 * convite ativo (pending ou accepted) — só 1 co-dono por vez.
 */
export async function inviteCoOwner(listId: string, listName: string, targetUserId: string): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  // `.is("co_owner_id", null)` garante atomicamente que não existe
  // convite ativo nenhum — sem o `.select()` pra checar `data.length`,
  // uma lista que já tem co-dono simplesmente não atualizaria nenhuma
  // linha e o erro passaria em branco (Supabase não trata "0 linhas
  // afetadas" como erro).
  const { data, error } = await supabase
    .from("lists")
    .update({ co_owner_id: targetUserId, co_owner_status: "pending" })
    .eq("id", listId)
    .is("co_owner_id", null)
    .select("id");
  if (error) throw error;
  if (!data || data.length === 0) throw new Error("Esta lista já tem um convite ativo.");
  // Notificação pro convidado: trigger `lists_notify_coowner_events` (ver comentário acima).
}

/** O convidado aceita — o trigger no banco só deixa essa transição exata (pending -> accepted) passar pela mão do co-dono. */
export async function acceptCoOwnerInvite(listId: string, _listName: string, _ownerId: string): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { error } = await supabase.from("lists").update({ co_owner_status: "accepted" }).eq("id", listId);
  if (error) throw error;
  // Notificação pro dono: trigger `lists_notify_coowner_events` (ver comentário acima).
}

/** O convidado recusa o convite — zera os dois campos (mesma transição que "saír", do ponto de vista do banco). */
export async function declineCoOwnerInvite(listId: string, _listName: string, _ownerId: string): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { error } = await supabase.from("lists").update({ co_owner_id: null, co_owner_status: null }).eq("id", listId);
  if (error) throw error;
  // Notificação pro dono: trigger `lists_notify_coowner_events` (ver comentário acima).
}

/**
 * O co-dono sai por conta própria (já aceito). Itens que ele adicionou
 * ficam na lista — decisão confirmada com o usuário. Tipo de
 * notificação PRÓPRIO (`list_coowner_left`, diferente de
 * `removeCoOwner` abaixo) porque quem recebe (o dono) precisa de um
 * texto diferente — "{co-dono} saiu" não é a mesma frase que "você
 * removeu {co-dono}". O trigger decide qual dos dois tipos emitir
 * olhando quem é `auth.uid()` na hora do `update` (o próprio co-dono
 * aqui; o dono em `removeCoOwner` abaixo) — mesma distinção que já
 * estava aqui, só do lado do banco agora.
 */
export async function leaveSharedList(listId: string, _listName: string, _ownerId: string): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { error } = await supabase.from("lists").update({ co_owner_id: null, co_owner_status: null }).eq("id", listId);
  if (error) throw error;
  // Notificação pro dono: trigger `lists_notify_coowner_events` (ver comentário acima).
}

/** O dono original remove o co-dono (a qualquer momento, aceito ou não). Itens que o co-dono adicionou ficam na lista. */
export async function removeCoOwner(listId: string, _listName: string, _coOwnerId: string): Promise<void> {
  const {
    data: { user },
  } = await getCurrentAuthUser();
  if (!user) throw new Error("not authenticated");

  const { error } = await supabase.from("lists").update({ co_owner_id: null, co_owner_status: null }).eq("id", listId);
  if (error) throw error;
  // Notificação pro co-dono removido: trigger `lists_notify_coowner_events` (ver comentário acima).
}
