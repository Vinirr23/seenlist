// supabase/functions/_shared/iap/store.ts
//
// Acesso ao banco (service_role) para o Premium. Só as Edge Functions
// `iap-verify` e `iap-notify` usam isto — o cliente nunca escreve.

import { createClient } from "jsr:@supabase/supabase-js@2";
import type { NormalizedSubscription } from "./common.ts";

// deno-lint-ignore no-explicit-any
export type Admin = any;

export function adminClient(): Admin {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export type ApplyOutcome =
  | "inserted"
  | "updated"
  | "noop_same"
  | "noop_older"
  | "conflict_owner"
  | "tie_needs_reconcile"
  | "owner_not_found";

export async function applyEvent(
  admin: Admin,
  sub: NormalizedSubscription,
  userId: string | null,
  allowCreate: boolean,
): Promise<ApplyOutcome> {
  const { data, error } = await admin.rpc("premium_apply_event", {
    p_platform: sub.platform,
    p_store_ref: sub.storeRef,
    p_user_id: userId,
    p_product_id: sub.productId,
    p_plan: sub.plan,
    p_status: sub.status,
    p_expires_at: sub.expiresAt ? sub.expiresAt.toISOString() : null,
    p_auto_renew: sub.autoRenew,
    p_environment: sub.environment,
    p_transaction: sub.latestTransaction,
    p_event_at: sub.eventAt.toISOString(),
    p_allow_create: allowCreate,
  });
  if (error) throw new Error(`premium_apply_event: ${error.message}`);
  return data as ApplyOutcome;
}

export interface EntitlementRow {
  platform: string;
  store_ref: string;
  user_id: string;
  product_id: string;
  plan: string;
  status: string;
  expires_at: string | null;
  auto_renew: boolean;
  environment: string;
}

export async function readEntitlement(
  admin: Admin,
  platform: string,
  storeRef: string,
): Promise<EntitlementRow | null> {
  const { data, error } = await admin
    .from("premium_entitlements")
    .select("platform, store_ref, user_id, product_id, plan, status, expires_at, auto_renew, environment")
    .eq("platform", platform)
    .eq("store_ref", storeRef)
    .maybeSingle();
  if (error) throw new Error(`read entitlement: ${error.message}`);
  return data as EntitlementRow | null;
}

export function rowGrantsAccess(row: Pick<EntitlementRow, "status" | "expires_at">): boolean {
  if (row.status !== "active" && row.status !== "grace") return false;
  return !row.expires_at || new Date(row.expires_at).getTime() > Date.now();
}

export async function userExists(admin: Admin, userId: string): Promise<boolean> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)) return false;
  const { data, error } = await admin.rpc("premium_user_exists", { p_user_id: userId });
  if (error) throw new Error(`premium_user_exists: ${error.message}`);
  return data === true;
}
