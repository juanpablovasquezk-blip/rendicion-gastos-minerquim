"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export type ImportRowInput = {
  date: string;
  supplier_name: string;
  description: string;
  invoice_number: string;
  tax_amount: number;
  total_amount: number;
};

export type ImportExpensesInput = {
  report_type: "reimbursement" | "fund_rendition";
  fund_id?: string | null;
  company_id: string;
  department_id: string;
  category_id: string;
  receipt_type_id: string;
  supplier_override?: string;
  skip_existing?: boolean;
  rows: ImportRowInput[];
};

export type ImportExpensesResult = {
  success: boolean;
  inserted: number;
  skipped: number;
  error?: string;
};

const MAX_ROWS = 300;

/** Importa en bloque gastos leídos desde una planilla Excel/CSV al informe borrador del usuario. */
export async function importExpensesAction(input: ImportExpensesInput): Promise<ImportExpensesResult> {
  const res = (error: string): ImportExpensesResult => ({ success: false, inserted: 0, skipped: 0, error });
  try {
    const profile = await requireRole("employee", "manager", "admin");
    const sb = await createClient();

    const reportType = input.report_type === "fund_rendition" ? "fund_rendition" : "reimbursement";
    if (!input.company_id) return res("Debes seleccionar la empresa.");
    if (!input.department_id) return res("Debes seleccionar el Área / Centro de Costo.");
    if (!input.category_id) return res("Debes seleccionar la categoría.");
    if (!input.receipt_type_id) return res("Debes seleccionar el tipo de comprobante.");
    if (!Array.isArray(input.rows) || input.rows.length === 0) return res("No hay gastos para importar.");
    if (input.rows.length > MAX_ROWS) return res(`Máximo ${MAX_ROWS} gastos por importación.`);

    // Validar filas
    const rows = input.rows.map((r) => ({
      date: String(r.date ?? "").trim(),
      supplier_name: String(input.supplier_override || r.supplier_name || "").trim(),
      description: String(r.description ?? "").trim(),
      invoice_number: String(r.invoice_number ?? "").trim(),
      tax_amount: Math.max(0, Math.round(Number(r.tax_amount) || 0)),
      total_amount: Math.round(Number(r.total_amount) || 0),
    }));
    for (const [i, r] of rows.entries()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(r.date)) return res(`Fila ${i + 1}: fecha inválida.`);
      if (r.total_amount <= 0) return res(`Fila ${i + 1}: monto total inválido.`);
      if (r.tax_amount > r.total_amount) return res(`Fila ${i + 1}: el IVA no puede superar el total.`);
    }

    // Tipo de comprobante: si no requiere respaldo, la glosa se usa como justificación
    const { data: receiptType } = await sb
      .from("receipt_types")
      .select("requires_receipt")
      .eq("id", input.receipt_type_id)
      .single();
    const requiresReceipt = receiptType?.requires_receipt ?? true;
    if (!requiresReceipt) {
      const bad = rows.findIndex((r) => r.description.length < 5);
      if (bad >= 0) {
        return res(`Fila ${bad + 1}: sin comprobante, la glosa/detalle debe tener al menos 5 caracteres (se usa como justificación).`);
      }
    }

    // Fondo (si es rendición de fondos)
    let targetFundId: string | null = null;
    if (reportType === "fund_rendition") {
      const { data: funds } = await sb
        .from("cash_advances")
        .select("id")
        .eq("user_id", profile.id)
        .eq("status", "active")
        .order("created_at", { ascending: true });
      if (!funds || funds.length === 0) return res("No tienes ningún fondo activo para rendir estos gastos.");
      targetFundId = input.fund_id && funds.some((f) => f.id === input.fund_id) ? input.fund_id : funds[0].id;
    }

    // Informe borrador (misma lógica que el registro individual)
    let query = sb
      .from("expense_reports")
      .select("id")
      .eq("user_id", profile.id)
      .eq("status", "draft")
      .eq("report_type", reportType);
    if (reportType === "reimbursement") query = query.is("fund_id", null);
    const { data: existingDraft } = await query.order("created_at", { ascending: false }).limit(1).maybeSingle();

    let reportId = existingDraft?.id as string | undefined;
    if (!reportId) {
      const title =
        reportType === "fund_rendition"
          ? "Rendición de Fondos en Curso"
          : `Reembolso de Gastos - ${new Date().toLocaleDateString("es-CL")}`;
      const { data: newReport, error: reportErr } = await sb
        .from("expense_reports")
        .insert({ user_id: profile.id, title, report_type: reportType, fund_id: targetFundId, status: "draft" })
        .select("id")
        .single();
      if (reportErr || !newReport) return res(`Error al crear el informe borrador: ${reportErr?.message}`);
      reportId = newReport.id;
    }

    // Evitar importar dos veces la misma planilla: mismo usuario + fecha + monto + glosa
    let toInsert = rows;
    let skipped = 0;
    if (input.skip_existing !== false) {
      const dates = rows.map((r) => r.date).sort();
      const { data: existing } = await sb
        .from("expenses")
        .select("date, total_amount, description")
        .eq("user_id", profile.id)
        .neq("status", "rejected")
        .gte("date", dates[0])
        .lte("date", dates[dates.length - 1]);
      const key = (d: string, t: number, desc: string | null) => `${d}|${t}|${(desc ?? "").trim().toLowerCase()}`;
      const seen = new Set((existing ?? []).map((e) => key(e.date, Number(e.total_amount), e.description)));
      toInsert = rows.filter((r) => {
        const k = key(r.date, r.total_amount, r.description);
        if (seen.has(k)) {
          skipped++;
          return false;
        }
        return true;
      });
    }

    if (toInsert.length === 0) {
      return { success: true, inserted: 0, skipped, error: undefined };
    }

    const payload = toInsert.map((r) => ({
      report_id: reportId,
      user_id: profile.id,
      company_id: input.company_id,
      department_id: input.department_id,
      category_id: input.category_id,
      receipt_type_id: input.receipt_type_id,
      date: r.date,
      supplier_name: r.supplier_name || null,
      supplier_rut: null,
      invoice_number: r.invoice_number || null,
      has_receipt: requiresReceipt,
      receipt_path: null,
      receipt_hash: null,
      total_amount: r.total_amount,
      tax_amount: Math.min(r.tax_amount, r.total_amount),
      description: r.description || null,
      justification: requiresReceipt ? null : r.description,
    }));

    const { error: insErr } = await sb.from("expenses").insert(payload);
    if (insErr) return res(`Error al guardar los gastos (no se guardó ninguno): ${insErr.message}`);

    revalidatePath("/gastos");
    revalidatePath("/fondos");
    revalidatePath("/dashboard");
    return { success: true, inserted: payload.length, skipped };
  } catch (err: unknown) {
    const e = err as { digest?: string; message?: string };
    if (e?.digest?.startsWith?.("NEXT_REDIRECT")) throw err;
    console.error("Error en importExpensesAction:", err);
    return res(e?.message || "Error inesperado al importar los gastos.");
  }
}
