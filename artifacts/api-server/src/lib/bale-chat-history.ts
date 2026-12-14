/**
 * t1170 (Mohammad t1170u): any expert who can access a customer sees that customer's FULL chat history,
 * including older messages exchanged through other experts' bots (and the shared / social-hub / platform bots).
 *
 * Before: the merged thread (GET /bale-bot/chats/:id?merged=1, t1068) only joined sibling rows the viewer could open
 * through chatFor (own bot, shared bot assigned to them, view-as grant, «همهٔ گفتگوها»). A customer's chat on another
 * expert's bot was dropped, so e.g. Ghasemi never saw Hasani's earlier conversation with Ghasemi's own customer.
 *
 * Access rule (read only): the viewer may read the history of a LINKED customer when they can access that customer:
 *   - bbView "all" (admin / sales manager / «همهٔ گفتگوها» grant),
 *   - the customer's own expert,
 *   - a view-as grant on the customer's expert,
 *   - the «دسترسی کارشناس‌ها» team / all view grant (smcCanViewCustomer).
 * Nothing else is widened: unlinked chats of other bots, customers the viewer cannot open, and user 29 stay as before.
 * Replying, editing, linking, retry … keep using chatFor / writable (unchanged).
 */
import type { AuthUser } from "./auth";
import { queryRow } from "./crm-db";
import { bbView, BB_EXCLUDED_USER_IDS, BB_SHARED_BOT_USER_ID, type BbUser } from "./bale-bot";
import { bvaCanAccessSalesperson } from "./bale-view-as";
import { smcCanViewCustomer } from "./smc-access-scope";

type ChatLike = { id: number; chat_id: string; customer_id: number | null; owner_id: number };

/** Customer ids (linked, not merged away) this viewer can access although the chat is on another expert's bot. Memoised per request. */
export function t1170CustomerAccess(u: BbUser, auth: AuthUser | undefined) {
  const memo = new Map<number, boolean>();
  const view = bbView(u);
  const check = (customerId: number | null | undefined): boolean => {
    if (!customerId || !view || BB_EXCLUDED_USER_IDS.includes(u.id)) return false;
    const cid = Number(customerId);
    const hit = memo.get(cid); if (hit !== undefined) return hit;
    let ok = false;
    const cu = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [cid]);
    if (cu) {
      if (view === "all") ok = true;
      else if (u.salesperson_id != null && cu.salesperson_id != null && Number(cu.salesperson_id) === Number(u.salesperson_id)) ok = true;
      else if (bvaCanAccessSalesperson(u, cu.salesperson_id)) ok = true;
      else if (auth && smcCanViewCustomer(auth, cid, "customers")) ok = true;
    }
    memo.set(cid, ok);
    return ok;
  };
  return check;
}

/** The chat row (with owner), if the viewer may READ it: chatFor scope, or it is linked to a customer the viewer can access. */
export function t1170CanReadCustomerChat(u: BbUser, c: ChatLike, canAccess: (cid: number | null | undefined) => boolean): boolean {
  if (BB_EXCLUDED_USER_IDS.includes(Number(c.owner_id))) return false;
  return c.customer_id != null && canAccess(c.customer_id);
}

export const t1170IsSharedOwner = (ownerId: number) => Number(ownerId) === BB_SHARED_BOT_USER_ID;
