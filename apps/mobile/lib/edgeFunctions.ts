import { supabase } from "@/lib/supabase";

/**
 * MIGRAÇÃO MOBILE SEM VERCEL (2026-11-19, restauração de emergência) —
 * único ponto de chamada às Supabase Edge Functions no app. Substitui
 * `supabase.functions.invoke(...)` por três razões, todas comprovadas
 * no código/telemetria da investigação de latência (200,4 s em 01/11):
 *
 * 1. TIMEOUT REAL. Nenhuma chamada de rede do app tinha timeout
 *    (`grep AbortController apps/mobile/lib app` = vazio). O
 *    `functions.invoke` da versão instalada (`@supabase/functions-js`
 *    2.4.1, via `supabase-js` 2.45.4) não expõe `signal`/`timeout` de
 *    forma que eu tenha podido confirmar (o `node_modules` é de
 *    hardlinks pnpm, ilegível pelo bridge) — por isso este helper
 *    chama `fetch` direto, com `AbortController`, o que funciona
 *    independente da versão da lib.
 * 2. TETO DE CONCORRÊNCIA. A abertura do app dispara em rajada
 *    (`library-summaries` até 8 páginas + `series-data` N/20 lotes +
 *    "ended" N/20 lotes). Chamadas da faixa "bulk" passam por um
 *    semáforo de `BULK_MAX_CONCURRENT` simultâneas; as "interactive"
 *    (tocar num filme/série) nunca ficam presas atrás delas.
 * 3. RETRY LIMITADO E ÚTIL. Só tenta de novo em falha transitória
 *    (timeout, rede, 5xx exceto 546), com pausa + jitter e RE-ENTRANDO
 *    na fila (não segura vaga do semáforo enquanto espera). 4xx e 546
 *    (limite de CPU da função, determinístico) nunca repetem.
 *
 * Mesmo formato de retorno de `supabase.functions.invoke`
 * (`{ data, error }`) — trocar a chamada não muda o código ao redor.
 *
 * Autenticação: usa o token da sessão (`verify_jwt` das funções); se a
 * sessão não responder em `SESSION_WAIT_MS` ou não existir, cai na anon
 * key (também um JWT válido pro gateway — mesmo comportamento do
 * `functions.invoke` sem sessão). Isso evita que um `getSession()`
 * pendurado no lock interno de auth trave a chamada inteira.
 */

export type EdgeLane = "interactive" | "bulk";

export type EdgeErrorKind = "timeout" | "network" | "http" | "parse" | "config" | "aborted";

export class EdgeInvokeError extends Error {
  readonly kind: EdgeErrorKind;
  readonly status?: number;
  constructor(message: string, kind: EdgeErrorKind, status?: number) {
    super(message);
    this.name = "EdgeInvokeError";
    this.kind = kind;
    this.status = status;
  }
}

export interface EdgeInvokeResult<T> {
  data: T | null;
  error: EdgeInvokeError | null;
}

export interface InvokeEdgeOptions {
  body?: unknown;
  /** Tempo máximo (ms) da requisição em si — NÃO inclui a espera na fila do semáforo. */
  timeoutMs?: number;
  /** "bulk" = passa pelo semáforo (rajadas de abertura/recálculo); "interactive" = direto. Padrão: "interactive". */
  lane?: EdgeLane;
  /** Tentativas EXTRAS após a primeira, só pra falha transitória. Padrão: 0. */
  retries?: number;
  /** Pausa base antes de cada retry (ms); recebe jitter de até +50%. Padrão: 1500. */
  retryDelayMs?: number;
  /** Cancelamento externo opcional (ex.: tela desmontada). */
  signal?: AbortSignal;
  /**
   * A função exige SESSÃO DE USUÁRIO (ex.: `season-recap` chama `auth.getUser()`). Sem sessão, NÃO cai
   * na anon key (seria 401 garantido): devolve erro http 401 na hora, sem chamar a rede.
   */
  requireUser?: boolean;
}

export const BULK_MAX_CONCURRENT = 3;
export const DEFAULT_TIMEOUT_MS = 15_000;
export const BULK_DEFAULT_TIMEOUT_MS = 30_000;
const SESSION_WAIT_MS = 4_000;

/** Semáforo mínimo (FIFO). Exportado só pra teste. */
export class Semaphore {
  private active = 0;
  private readonly waiters: (() => void)[] = [];
  constructor(private readonly max: number) {}

  async acquire(): Promise<() => void> {
    if (this.active >= this.max) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    } else {
      this.active += 1;
    }
    // Se acordou da fila, a vaga foi transferida (active não mudou).
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = this.waiters.shift();
      if (next) next();
      else this.active -= 1;
    };
  }

  get inFlight(): number {
    return this.active;
  }
  get queued(): number {
    return this.waiters.length;
  }
}

const bulkLane = new Semaphore(BULK_MAX_CONCURRENT);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getBearerToken(anonKey: string): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      supabase.auth.getSession(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), SESSION_WAIT_MS);
      }),
    ]);
    const token = result?.data?.session?.access_token;
    if (token) return token;
  } catch {
    // cai na anon key abaixo
  } finally {
    if (timer) clearTimeout(timer);
  }
  return anonKey;
}

function isRetryable(error: EdgeInvokeError): boolean {
  if (error.kind === "timeout" || error.kind === "network") return true;
  if (error.kind === "http") {
    const status = error.status ?? 0;
    // 546 = limite de CPU da Edge Function (determinístico) — repetir só gasta mais CPU.
    return status >= 500 && status !== 546;
  }
  return false;
}

async function attemptOnce<T>(name: string, options: InvokeEdgeOptions, timeoutMs: number, forceAnon = false): Promise<EdgeInvokeResult<T>> {
  const baseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!baseUrl || !anonKey) {
    return { data: null, error: new EdgeInvokeError("EXPO_PUBLIC_SUPABASE_URL/ANON_KEY ausentes", "config") };
  }

  const token = forceAnon ? anonKey : await getBearerToken(anonKey);
  if (options.requireUser && token === anonKey) {
    return { data: null, error: new EdgeInvokeError(`${name}: exige sessão de usuário`, "http", 401) };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort);

  try {
    const response = await fetch(`${baseUrl}/functions/v1/${name}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        apikey: anonKey,
      },
      body: JSON.stringify(options.body ?? {}),
      signal: controller.signal,
    });

    if (!response.ok) {
      // 401 com o JWT do USUÁRIO (ex.: expirado entre o `getSession` e o gateway): as funções
      // não dependem da identidade do usuário (usam a chave de serviço internamente; o
      // `verify_jwt` só barra quem não é o app) — repete UMA vez com a anon key, que o
      // gateway também aceita. Não conta como retry e não repete em loop.
      if (response.status === 401 && !forceAnon && !options.requireUser && token !== anonKey) {
        return attemptOnce<T>(name, options, timeoutMs, true);
      }
      return { data: null, error: new EdgeInvokeError(`${name} respondeu ${response.status}`, "http", response.status) };
    }

    const text = await response.text();
    if (!text) return { data: null as T | null, error: null };
    try {
      return { data: JSON.parse(text) as T, error: null };
    } catch {
      return { data: null, error: new EdgeInvokeError(`${name}: resposta não é JSON`, "parse", response.status) };
    }
  } catch (error) {
    if (timedOut) return { data: null, error: new EdgeInvokeError(`${name}: timeout de ${timeoutMs}ms`, "timeout") };
    if (options.signal?.aborted) return { data: null, error: new EdgeInvokeError(`${name}: cancelada`, "aborted") };
    return { data: null, error: new EdgeInvokeError(`${name}: falha de rede (${String((error as Error)?.message ?? error)})`, "network") };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }
}

export async function invokeEdge<T = unknown>(name: string, options: InvokeEdgeOptions = {}): Promise<EdgeInvokeResult<T>> {
  const lane: EdgeLane = options.lane ?? "interactive";
  const timeoutMs = options.timeoutMs ?? (lane === "bulk" ? BULK_DEFAULT_TIMEOUT_MS : DEFAULT_TIMEOUT_MS);
  const maxRetries = Math.max(0, options.retries ?? 0);
  const retryDelayMs = options.retryDelayMs ?? 1500;

  let last: EdgeInvokeResult<T> = { data: null, error: new EdgeInvokeError(`${name}: não executada`, "aborted") };

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    if (attempt > 0) {
      await sleep(retryDelayMs * (1 + Math.random() * 0.5));
    }
    if (options.signal?.aborted) {
      return { data: null, error: new EdgeInvokeError(`${name}: cancelada`, "aborted") };
    }

    // A vaga do semáforo só é segurada durante a requisição (nunca durante a pausa do retry).
    const release = lane === "bulk" ? await bulkLane.acquire() : null;
    try {
      last = await attemptOnce<T>(name, options, timeoutMs);
    } finally {
      release?.();
    }

    if (!last.error) return last;
    if (!isRetryable(last.error)) return last;
  }
  return last;
}

/** Só pra teste. */
export function __bulkLaneStats(): { inFlight: number; queued: number } {
  return { inFlight: bulkLane.inFlight, queued: bulkLane.queued };
}
