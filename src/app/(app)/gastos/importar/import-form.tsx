"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, AlertTriangle, CheckCircle2, FileSpreadsheet, Loader2, Upload, Wallet } from "lucide-react";
import { formatClp, formatDate } from "@/lib/format";
import { parseExpenseFile, type ParsedExpenseRow } from "@/lib/spreadsheet-import";
import { importExpensesAction } from "./actions";

type Company = { id: string; name: string; rut?: string | null };
type Department = { id: string; name: string; code: string };
type Category = { id: string; name: string };
type ReceiptType = { id: string; name: string; code: string; requires_receipt: boolean };
type ActiveFund = { id: string; purpose: string; current_balance: number; initial_amount: number; spent_amount: number };

const selectCls =
  "w-full rounded-xl border border-border bg-background px-3 py-2.5 text-sm font-medium outline-none focus:border-primary focus:ring-2 focus:ring-brand-200";
const labelCls = "mb-1.5 block text-xs font-semibold text-muted-foreground";

export function ImportForm({
  companies,
  departments,
  categories,
  receiptTypes,
  activeFunds,
}: {
  companies: Company[];
  departments: Department[];
  categories: Category[];
  receiptTypes: ReceiptType[];
  activeFunds: ActiveFund[];
}) {
  const router = useRouter();
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ParsedExpenseRow[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [parseError, setParseError] = useState<string | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; msg: string } | null>(null);

  const [reportType, setReportType] = useState<"reimbursement" | "fund_rendition">(
    activeFunds.length > 0 ? "fund_rendition" : "reimbursement"
  );
  const [companyId, setCompanyId] = useState(companies.length === 1 ? companies[0].id : "");
  const [departmentId, setDepartmentId] = useState("");
  const [categoryId, setCategoryId] = useState(
    categories.find((c) => c.name.toLowerCase().includes("locomo"))?.id ?? ""
  );
  const [receiptTypeId, setReceiptTypeId] = useState("");
  const [supplierOverride, setSupplierOverride] = useState("");

  const selectedRows = useMemo(() => rows.filter((_, i) => selected.has(i)), [rows, selected]);
  const total = selectedRows.reduce((s, r) => s + r.total_amount, 0);
  const receiptType = receiptTypes.find((r) => r.id === receiptTypeId);
  const fmt = (n: number) => `$${new Intl.NumberFormat("es-CL").format(n)}`;
  const poolDelivered = activeFunds.reduce((s, f) => s + f.initial_amount, 0);
  const poolSpent = activeFunds.reduce((s, f) => s + f.spent_amount, 0);
  const poolAvailable = poolDelivered - poolSpent;
  const poolAfter = poolAvailable - total;

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setResult(null);
    setParseError(null);
    setRows([]);
    setSelected(new Set());
    if (!file) return;
    setFileName(file.name);
    setIsParsing(true);
    try {
      const parsed = await parseExpenseFile(file);
      if (parsed.length === 0) throw new Error("La planilla no tiene gastos bajo los encabezados.");
      setRows(parsed);
      setSelected(new Set(parsed.map((r, i) => (r.errors.length ? -1 : i)).filter((i) => i >= 0)));
      // Sugerir "Sin comprobante" si ninguna fila trae número de documento
      if (!receiptTypeId && parsed.every((r) => !r.invoice_number)) {
        const sinComp = receiptTypes.find((r) => !r.requires_receipt);
        if (sinComp) setReceiptTypeId(sinComp.id);
      }
    } catch (err) {
      setParseError(err instanceof Error ? err.message : "No se pudo leer el archivo.");
    } finally {
      setIsParsing(false);
      e.target.value = "";
    }
  }

  function toggle(i: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  }

  async function onImport() {
    setResult(null);
    if (!companyId || !departmentId || !categoryId || !receiptTypeId) {
      setResult({ ok: false, msg: "Completa empresa, área, categoría y tipo de comprobante." });
      return;
    }
    if (selectedRows.length === 0) {
      setResult({ ok: false, msg: "Selecciona al menos un gasto." });
      return;
    }
    setIsSaving(true);
    try {
      const r = await importExpensesAction({
        report_type: reportType,
        fund_id: reportType === "fund_rendition" ? activeFunds[0]?.id ?? null : null,
        company_id: companyId,
        department_id: departmentId,
        category_id: categoryId,
        receipt_type_id: receiptTypeId,
        supplier_override: supplierOverride.trim() || undefined,
        skip_existing: true,
        rows: selectedRows.map(({ date, supplier_name, description, invoice_number, tax_amount, total_amount }) => ({
          date,
          supplier_name,
          description,
          invoice_number,
          tax_amount,
          total_amount,
        })),
      });
      if (!r.success) {
        setResult({ ok: false, msg: r.error ?? "No se pudieron importar los gastos." });
      } else {
        const extra = r.skipped ? ` (${r.skipped} ya existían y se omitieron)` : "";
        setResult({
          ok: true,
          msg: `Se importaron ${r.inserted} gastos al informe borrador${extra}. Revísalos y envía el informe desde "Mis Rendiciones".`,
        });
        setRows([]);
        setSelected(new Set());
        router.refresh();
      }
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* 1. Archivo */}
      <div className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
        <h2 className="mb-3 flex items-center gap-2 text-sm font-bold">
          <FileSpreadsheet size={16} /> 1. Selecciona la planilla
        </h2>
        <label className="flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed border-border p-6 text-sm text-muted-foreground transition hover:border-primary hover:bg-muted">
          {isParsing ? <Loader2 className="animate-spin" size={22} /> : <Upload size={22} />}
          <span className="font-semibold">{fileName || "Haz clic para elegir un archivo .xlsx o .csv"}</span>
          <input type="file" accept=".xlsx,.csv,.txt" className="hidden" onChange={onFile} />
        </label>
        {parseError && (
          <p className="mt-3 flex items-center gap-2 text-sm text-rose-600">
            <AlertCircle size={16} /> {parseError}
          </p>
        )}
      </div>

      {/* Modalidad: igual que en Registrar Gasto */}
      <div className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
        <label className="mb-3 block text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          Modalidad del Gasto
        </label>
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={() => setReportType("reimbursement")}
            className={`rounded-xl border p-3.5 text-left text-sm font-semibold transition ${
              reportType === "reimbursement"
                ? "border-primary bg-brand-50/50 text-primary ring-2 ring-primary/20 dark:bg-brand-950/30"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            }`}
          >
            <span className="block font-bold">1. Reembolso Posterior</span>
            <span className="text-xs font-normal opacity-80">Pagado con dinero personal</span>
          </button>
          <button
            type="button"
            onClick={() => setReportType("fund_rendition")}
            disabled={activeFunds.length === 0}
            className={`rounded-xl border p-3.5 text-left text-sm font-semibold transition disabled:opacity-40 ${
              reportType === "fund_rendition"
                ? "border-primary bg-brand-50/50 text-primary ring-2 ring-primary/20 dark:bg-brand-950/30"
                : "border-border bg-background text-muted-foreground hover:text-foreground"
            }`}
          >
            <span className="block font-bold">2. Fondo por Rendir</span>
            <span className="text-xs font-normal opacity-80">
              {activeFunds.length > 0 ? `Bolsa: ${fmt(poolAvailable)} disp.` : "No tienes fondos activos"}
            </span>
          </button>
        </div>

        {reportType === "fund_rendition" && activeFunds.length > 0 && (
          <div className="mt-4 rounded-2xl border border-primary/20 bg-gradient-to-r from-brand-500/10 via-brand-500/5 to-transparent p-4 shadow-sm">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-white shadow-sm">
                  <Wallet size={20} />
                </div>
                <div>
                  <h4 className="text-sm font-bold text-foreground">Bolsa Única de Fondos de Empresa</h4>
                  <p className="text-xs text-muted-foreground">
                    Los gastos importados se descuentan del dinero depositado en tus fondos.
                  </p>
                </div>
              </div>
              <div className="text-left sm:text-right">
                <span className="block text-[11px] font-bold uppercase tracking-wider text-emerald-600 dark:text-emerald-400">
                  Saldo Disponible en Bolsa
                </span>
                <span className="text-xl font-black text-foreground">{fmt(poolAvailable)}</span>
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5 text-xs text-muted-foreground">
              <span>Total recibido en fondos: <strong className="text-foreground">{fmt(poolDelivered)}</strong></span>
              <span>Gastos registrados en curso: <strong className="text-foreground">{fmt(poolSpent)}</strong></span>
              {selectedRows.length > 0 && (
                <span>Saldo tras importar: <strong className={poolAfter < 0 ? "text-rose-600" : "text-foreground"}>{poolAfter < 0 ? `-${fmt(-poolAfter)}` : fmt(poolAfter)}</strong></span>
              )}
            </div>
            {selectedRows.length > 0 && poolAfter < 0 && (
              <p className="mt-3 flex items-start gap-2 rounded-xl bg-amber-50 p-3 text-xs text-amber-800 dark:bg-amber-950/40 dark:text-amber-300">
                <AlertTriangle size={16} className="shrink-0" />
                Los gastos seleccionados ({fmt(total)}) superan el saldo de la bolsa en {fmt(-poolAfter)}. Se registrarán igual y, al
                cerrar el fondo, la diferencia se generará como reembolso a tu favor.
              </p>
            )}
          </div>
        )}
      </div>

      {/* 2. Clasificación */}
      <div className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
        <h2 className="mb-3 text-sm font-bold">2. Clasificación (se aplica a todos los gastos)</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block">
            <span className={labelCls}>Empresa Compradora</span>
            <select value={companyId} onChange={(e) => setCompanyId(e.target.value)} className={selectCls}>
              <option value="">— Selecciona la empresa —</option>
              {companies.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Área / Centro de Costo</span>
            <select value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} className={selectCls}>
              <option value="">— Selecciona el área —</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>{d.name} ({d.code})</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Categoría</span>
            <select value={categoryId} onChange={(e) => setCategoryId(e.target.value)} className={selectCls}>
              <option value="">— Selecciona la categoría —</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className={labelCls}>Tipo de comprobante</span>
            <select value={receiptTypeId} onChange={(e) => setReceiptTypeId(e.target.value)} className={selectCls}>
              <option value="">— Selecciona el tipo —</option>
              {receiptTypes.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </select>
            {receiptType && !receiptType.requires_receipt && (
              <span className="mt-1 block text-xs text-muted-foreground">
                La glosa de cada fila se usará como justificación.
              </span>
            )}
          </label>
          <label className="block sm:col-span-2">
            <span className={labelCls}>Proveedor (opcional — reemplaza el de la planilla, ej. &quot;Uber&quot;)</span>
            <input
              value={supplierOverride}
              onChange={(e) => setSupplierOverride(e.target.value)}
              placeholder="Dejar vacío para usar la columna Proveedor"
              className={selectCls}
            />
          </label>
        </div>
      </div>

      {/* 3. Vista previa */}
      {rows.length > 0 && (
        <div className="rounded-2xl border border-border bg-surface p-5 shadow-sm">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold">
              3. Revisa los gastos ({selectedRows.length} de {rows.length} seleccionados · {formatClp(total)})
            </h2>
            <div className="flex gap-2 text-xs font-semibold">
              <button type="button" className="rounded-lg border border-border px-2 py-1 hover:bg-muted"
                onClick={() => setSelected(new Set(rows.map((r, i) => (r.errors.length ? -1 : i)).filter((i) => i >= 0)))}>
                Todos
              </button>
              <button type="button" className="rounded-lg border border-border px-2 py-1 hover:bg-muted" onClick={() => setSelected(new Set())}>
                Ninguno
              </button>
            </div>
          </div>
          <div className="max-h-[28rem] overflow-auto rounded-xl border border-border">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted text-left text-xs text-muted-foreground">
                <tr>
                  <th className="p-2"></th>
                  <th className="p-2">Fecha</th>
                  <th className="p-2">Proveedor</th>
                  <th className="p-2">Glosa</th>
                  <th className="p-2">Doc</th>
                  <th className="p-2 text-right">IVA</th>
                  <th className="p-2 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} className={`border-t border-border ${r.errors.length ? "bg-rose-50 dark:bg-rose-950/30" : ""}`}>
                    <td className="p-2">
                      <input type="checkbox" checked={selected.has(i)} disabled={r.errors.length > 0} onChange={() => toggle(i)} />
                    </td>
                    <td className="whitespace-nowrap p-2">{r.date ? formatDate(r.date) : "—"}</td>
                    <td className="p-2">{supplierOverride.trim() || r.supplier_name || "—"}</td>
                    <td className="p-2">
                      {r.description || "—"}
                      {r.errors.length > 0 && <span className="block text-xs text-rose-600">Fila {r.rowNumber}: {r.errors.join(", ")}</span>}
                    </td>
                    <td className="p-2">{r.invoice_number || "S/F"}</td>
                    <td className="p-2 text-right">{formatClp(r.tax_amount)}</td>
                    <td className="p-2 text-right font-semibold">{formatClp(r.total_amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {result && (
        <div className={`flex items-center gap-3 rounded-2xl border p-4 text-sm ${result.ok
          ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300"
          : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300"}`}>
          {result.ok ? <CheckCircle2 size={20} className="shrink-0" /> : <AlertCircle size={20} className="shrink-0" />}
          <span>{result.msg}</span>
        </div>
      )}

      {rows.length > 0 && (
        <button
          type="button"
          onClick={onImport}
          disabled={isSaving || selectedRows.length === 0}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-white shadow transition hover:bg-brand-600 active:scale-95 disabled:opacity-60"
        >
          {isSaving ? <Loader2 className="animate-spin" size={18} /> : <Upload size={18} />}
          Importar {selectedRows.length} gastos ({formatClp(total)})
        </button>
      )}
    </div>
  );
}
