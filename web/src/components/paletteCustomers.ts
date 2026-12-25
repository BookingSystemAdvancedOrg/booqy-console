import { useCallback, useState } from "react";
import { api } from "../api";
import type { TenantSummary } from "../types";
import type { PaletteItem } from "./ds";
import { STATUS_TEXT } from "./ui";

/** The customers opened in this tab, newest first (memory only). */
let opened: string[] = [];
export function customerOpened(path: string) {
  const id = /^\/tenants\/([^/]+)$/.exec(path)?.[1];
  if (id && id !== "new") opened = [id, ...opened.filter((x) => x !== id)].slice(0, 4);
}
/** Tests only. */
export function forgetCustomers() { opened = []; }

/** The search's customers: loaded each time it opens, the last answer kept meanwhile. */
export function useCustomers(go: (to: string) => void) {
  const [rows, setRows] = useState<TenantSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    setLoading(true);
    api.tenants().then(setRows, () => setFailed(true)).finally(() => setLoading(false));
  }, []);
  const items = useCallback((): PaletteItem[] => {
    const item = (c: TenantSummary): PaletteItem => ({
      id: `c-${c.tenantId}`, group: "Customers", label: c.name, icon: "users", searchOnly: true,
      hint: c.status === "active" ? undefined : STATUS_TEXT[c.status] ?? c.status,
      keywords: [c.slug, c.ownerEmail, c.primaryDomain, c.orgNumber].filter(Boolean).join(" "),
      run: () => go(`/tenants/${c.tenantId}`),
    });
    const recent = opened.flatMap((id) => rows.filter((c) => c.tenantId === id))
      .map((c): PaletteItem => ({ ...item(c), id: `rc-${c.tenantId}`, group: "Recent", searchOnly: false, emptyOnly: true }));
    return [...rows.map(item), ...recent];
  }, [rows, go]);
  return { items, load, loading, failure: failed ? { text: "Customers did not load", retry: load } : undefined };
}
