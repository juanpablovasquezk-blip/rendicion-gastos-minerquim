import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { getUserAuthorizedCompanies } from "@/lib/companies";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { ImportForm } from "./import-form";

export default async function ImportarGastosPage() {
  const profile = await requireRole("employee", "manager", "admin");
  const sb = await createClient();

  const [companies, { data: departments }, { data: categories }, { data: receiptTypes }, { data: activeFunds }] =
    await Promise.all([
      getUserAuthorizedCompanies(sb, profile.id, profile.role),
      sb.from("departments").select("id, name, code").eq("is_active", true).order("name"),
      sb.from("categories").select("id, name").eq("is_active", true).order("name"),
      sb.from("receipt_types").select("id, name, code, requires_receipt").eq("is_active", true).order("name"),
      sb
        .from("cash_advances")
        .select("id, purpose, initial_amount, current_balance, expense_reports(id, status, expenses(id, total_amount, status))")
        .eq("user_id", profile.id)
        .eq("status", "active")
        .order("created_at", { ascending: false }),
    ]);

  // Mismo cálculo que "Registrar Gasto": saldo = depositado − gastos registrados (incluye borradores)
  type FundRow = {
    id: string;
    purpose: string;
    initial_amount: number | null;
    current_balance: number | null;
    expense_reports: { expenses: { total_amount: number; status: string }[] | null }[] | null;
  };
  const computedFunds = ((activeFunds || []) as unknown as FundRow[]).map((f) => {
    const initial = Number(f.initial_amount || 0);
    const spent = (f.expense_reports || [])
      .flatMap((r) => r.expenses || [])
      .filter((e) => e.status !== "rejected")
      .reduce((sum, e) => sum + Number(e.total_amount || 0), 0);
    return {
      id: f.id as string,
      purpose: f.purpose as string,
      initial_amount: initial,
      spent_amount: spent,
      current_balance: initial > 0 ? initial - spent : Number(f.current_balance || 0),
    };
  });

  return (
    <section className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center gap-3">
        <Link
          href="/gastos"
          className="rounded-xl border border-border p-2 text-muted-foreground transition hover:bg-muted hover:text-foreground"
        >
          <ArrowLeft size={18} />
        </Link>
        <div>
          <h1 className="text-2xl font-bold">Importar Gastos desde Excel</h1>
          <p className="text-sm text-muted-foreground">
            Sube una planilla (.xlsx o .csv) con columnas Fecha, Proveedor, Glosa, Doc, IVA y Total.
          </p>
        </div>
      </div>

      <ImportForm
        companies={companies}
        departments={departments ?? []}
        categories={categories ?? []}
        receiptTypes={receiptTypes ?? []}
        activeFunds={computedFunds}
      />
    </section>
  );
}
