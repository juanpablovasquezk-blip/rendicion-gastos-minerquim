import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatClp, formatDate, REPORT_STATUS_CONFIG } from "@/lib/format";
import { deleteExpense, submitReport, reopenReportAction, switchReportTypeAction } from "./actions";
import { EditExpenseModal } from "./edit-expense-modal";
import { Plus, FileSpreadsheet, Receipt, AlertCircle, CheckCircle2, FileText, Trash2, Send, Clock, Building2, User, RotateCcw, Wallet } from "lucide-react";
import Link from "next/link";
import { getSignedFileUrl } from "@/lib/supabase/storage";
import { getUserAuthorizedCompanies } from "@/lib/companies";

export default async function GastosPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; success?: string; view?: string }>;
}) {
  const profile = await requireRole();
  const { error, success, view } = await searchParams;

  const isManagement = profile.role === "admin" || profile.role === "general_manager" || profile.role === "manager";
  const currentView = isManagement ? (view || "empresa") : "personal";

  const sb = await createClient();

  // Obtener catálogos y fondos activos para la Bolsa Única
  const [companies, { data: departments }, { data: categories }, { data: receiptTypes }, { data: userActiveFunds }] =
    await Promise.all([
      getUserAuthorizedCompanies(sb, profile.id, profile.role),
      sb.from("departments").select("id, name, code").eq("is_active", true).order("name"),
      sb.from("categories").select("id, name").eq("is_active", true).order("name"),
      sb.from("receipt_types").select("id, name, code, requires_receipt").eq("is_active", true).order("name"),
      sb.from("cash_advances").select("id, user_id, initial_amount, current_balance, purpose").eq("status", "active"),
    ]);

  const userPersonalFunds = (userActiveFunds || []).filter((f) => f.user_id === profile.id);
  const totalFundPool = userPersonalFunds.reduce((sum, f) => sum + Number(f.initial_amount || 0), 0);

  // Obtener informes con sus gastos detallados
  let reportsQuery = sb
    .from("expense_reports")
    .select(`
      *,
      user_profile:user_id(id, full_name, email),
      cash_advances(purpose, initial_amount, current_balance),
      expenses(
        id, date, supplier_name, supplier_rut, invoice_number,
        total_amount, tax_amount, has_receipt, receipt_path, is_duplicate_flag,
        description, justification, status, rejection_reason,
        company_id, department_id, category_id, receipt_type_id,
        companies(name), departments(name, code), categories(name), receipt_types(name)
      )
    `)
    .order("created_at", { ascending: false });

  if (currentView === "personal") {
    reportsQuery = reportsQuery.eq("user_id", profile.id);
  }

  const { data: reports } = await reportsQuery;

  // Obtener URLs firmadas de comprobantes
  const receiptUrls: Record<string, string | null> = {};
  if (reports) {
    const allExpenses = reports.flatMap((r) => r.expenses || []);
    await Promise.all(
      allExpenses
        .filter((e) => e.receipt_path)
        .map(async (e) => {
          receiptUrls[e.id] = await getSignedFileUrl("receipts", e.receipt_path);
        })
    );
  }

  // Separar por estados
  const drafts = reports?.filter((r) => (r.status === "draft" || r.status === "partially_approved") && r.user_id === profile.id) ?? [];
  const inReview = reports?.filter((r) => r.status === "submitted" || r.status === "partially_approved") ?? [];
  const history = reports?.filter((r) => r.status === "approved" || r.status === "settled" || r.status === "rejected") ?? [];

  return (
    <section className="mx-auto max-w-5xl space-y-6">
      {/* Encabezado y botón */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold">
            {currentView === "empresa" ? "Supervisión de Gastos y Rendiciones" : "Mis Rendiciones y Gastos"}
          </h1>
          <p className="text-sm text-muted-foreground">
            {currentView === "empresa"
              ? "Vista general de todas las rendiciones de gastos y comprobantes registrados por colaboradores."
              : "Registra tus gastos con boletas/facturas y envíalos a revisión para su aprobación."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
        <Link
          href="/gastos/importar"
          className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-4 py-2.5 text-sm font-semibold shadow-sm transition hover:bg-muted active:scale-95"
        >
          <FileSpreadsheet size={18} />
          Importar Excel
        </Link>
        <Link
          href="/gastos/nuevo"
          className="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-white shadow transition hover:bg-brand-600 active:scale-95"
        >
          <Plus size={18} strokeWidth={2.5} />
          Registrar Gasto
        </Link>
        </div>
      </div>

      {/* Selector de Vista para Gerencia */}
      {isManagement && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-surface p-1.5 shadow-sm max-w-md">
          <Link
            href="/gastos?view=empresa"
            className={`flex flex-1 items-center justify-center gap-2 rounded-xl py-2 text-xs font-bold transition ${
              currentView === "empresa"
                ? "bg-primary text-white shadow"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <Building2 size={15} />
            Todos los Gastos Empresa
          </Link>
          <Link
            href="/gastos?view=personal"
            className={`flex flex-1 items-center justify-center gap-2 rounded-xl py-2 text-xs font-bold transition ${
              currentView === "personal"
                ? "bg-primary text-white shadow"
                : "text-muted-foreground hover:bg-muted hover:text-foreground"
            }`}
          >
            <User size={15} />
            Mis Gastos Personales
          </Link>
        </div>
      )}

      {/* Alertas */}
      {error && (
        <div className="flex items-center gap-3 rounded-2xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300">
          <AlertCircle size={20} className="shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {success === "gasto_agregado" && (
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 size={20} className="shrink-0" />
          <span>Gasto guardado en tu informe borrador. Puedes agregar más gastos o pulsar &quot;{isManagement ? "Autorizar Rendición" : "Enviar a Revisión"}&quot;.</span>
        </div>
      )}
      {success === "informe_auto_aprobado" && (
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 size={20} className="shrink-0" />
          <span>¡Informe y gastos autorizados directamente con éxito!</span>
        </div>
      )}
      {success === "informe_enviado" && (
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 size={20} className="shrink-0" />
          <span>Informe enviado a revisión por Gerencia de Operaciones.</span>
        </div>
      )}
      {success === "gasto_eliminado" && (
        <div className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900/50 dark:text-slate-300">
          <CheckCircle2 size={20} className="shrink-0" />
          <span>Gasto eliminado.</span>
        </div>
      )}
      {success === "informe_reabierto" && (
        <div className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300">
          <CheckCircle2 size={20} className="shrink-0" />
          <span>Informe devuelto a borrador con éxito. Ya puedes seguir agregando o editando gastos.</span>
        </div>
      )}

      {/* 1. SECCIÓN: INFORMES EN BORRADOR (Solo personales) */}
      <div className="space-y-4">
        <h2 className="text-base font-bold flex items-center gap-2">
          <Clock size={18} className="text-primary" />
          Mis Informes en Borrador (Pendientes de Envío)
        </h2>

        {drafts.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-surface p-6 text-center text-sm text-muted-foreground">
            No tienes informes pendientes de envío. Pulsa &quot;Registrar Gasto&quot; para crear uno nuevo.
          </div>
        ) : (
          drafts.map((report) => {
            const statusCfg = REPORT_STATUS_CONFIG[report.status] || { label: report.status, bg: "bg-gray-100", text: "text-gray-700" };
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const items = (report.expenses || []) as any[];
            const reportUserFunds = (userActiveFunds || []).filter((f) => f.user_id === report.user_id);
            const reportUserPool = reportUserFunds.reduce((sum, f) => sum + Number(f.initial_amount || 0), 0);

            return (
              <div key={report.id} className="rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-4">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-border pb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-lg">{report.title}</h3>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusCfg.bg} ${statusCfg.text}`}>
                        {statusCfg.label}
                      </span>
                    </div>
                    {report.report_type === "fund_rendition" ? (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                        <span className="font-bold text-primary flex items-center gap-1">
                          <Wallet size={14} /> Bolsa de Fondos Activos:
                        </span>
                        <span className="text-muted-foreground">
                          Total asignado: <strong className="text-foreground">{formatClp(reportUserPool)}</strong> ({reportUserFunds.length} {reportUserFunds.length === 1 ? "fondo" : "fondos"})
                        </span>
                        <span className="text-muted-foreground">
                          · Rendido en este informe: <strong className="text-foreground">{formatClp(report.total_amount)}</strong>
                        </span>
                        <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                          · Saldo restante en bolsa: <strong>{formatClp(Math.max(0, reportUserPool - Number(report.total_amount || 0)))}</strong>
                        </span>
                        {report.status === "draft" && (
                          <form action={switchReportTypeAction} className="inline ml-1">
                            <input type="hidden" name="report_id" value={report.id} />
                            <input type="hidden" name="target_type" value="reimbursement" />
                            <button
                              type="submit"
                              className="inline-flex items-center gap-1 rounded-lg border border-border bg-background px-2 py-0.5 text-[11px] font-semibold text-muted-foreground hover:bg-muted hover:text-foreground transition cursor-pointer"
                              title="Cambiar todo este informe a Reembolso Directo"
                            >
                              <Receipt size={12} />
                              <span>Mover a Reembolso</span>
                            </button>
                          </form>
                        )}
                      </div>
                    ) : (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                        <p className="text-muted-foreground">
                          Modalidad: Reembolso Directo (Dinero Personal)
                        </p>
                        {report.status === "draft" && reportUserFunds.length > 0 && (
                          <form action={switchReportTypeAction} className="inline">
                            <input type="hidden" name="report_id" value={report.id} />
                            <input type="hidden" name="target_type" value="fund_rendition" />
                            <input type="hidden" name="fund_id" value={reportUserFunds[0]?.id || ""} />
                            <button
                              type="submit"
                              className="inline-flex items-center gap-1 rounded-lg border border-primary/40 bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary hover:bg-primary/20 transition cursor-pointer"
                              title="Asignar todo este informe a la Rendición de Fondos Activos"
                            >
                              <Wallet size={12} />
                              <span>Mover a Rendición de Fondo</span>
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-right">
                      <span className="block text-xs uppercase text-muted-foreground">Total Informe</span>
                      <span className="text-lg font-bold text-primary">{formatClp(report.total_amount)}</span>
                    </span>

                    {items.length > 0 && (
                      <form action={submitReport}>
                        <input type="hidden" name="report_id" value={report.id} />
                        <button
                          type="submit"
                          className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow transition hover:bg-emerald-700 active:scale-95"
                        >
                          {isManagement ? (
                            <>
                              <CheckCircle2 size={16} />
                              {report.report_type === "fund_rendition" ? "Autorizar Rendición" : "Autorizar Reembolso"}
                            </>
                          ) : (
                            <>
                              <Send size={16} />
                              Enviar a Revisión
                            </>
                          )}
                        </button>
                      </form>
                    )}
                  </div>
                </div>

                {/* Lista de gastos del informe */}
                <div className="divide-y divide-border">
                  {items.map((exp) => (
                    <div key={exp.id} className="py-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-sm">{exp.categories?.name || "Sin categoría"}</span>
                          <span className="text-xs text-muted-foreground">· {exp.companies?.name}</span>
                          <span className="text-xs text-muted-foreground">· {exp.departments?.name}</span>
                          {exp.is_duplicate_flag && (
                            <span className="rounded-md bg-amber-100 px-2 py-0.5 text-[10px] font-bold text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                              Posible Duplicado
                            </span>
                          )}
                          {!exp.has_receipt && (
                            <span className="rounded-md bg-orange-100 px-2 py-0.5 text-[10px] font-bold text-orange-800 dark:bg-orange-950 dark:text-orange-300">
                              Sin Comprobante
                            </span>
                          )}
                        </div>

                        <p className="text-xs text-muted-foreground">
                          {formatDate(exp.date)} {exp.supplier_name ? `· ${exp.supplier_name}` : ""} {exp.invoice_number ? `· Folio: ${exp.invoice_number}` : ""}
                        </p>

                        {exp.justification && (
                          <p className="text-xs italic text-amber-800 dark:text-amber-300">
                            Justificación: {exp.justification}
                          </p>
                        )}
                        {exp.description && (
                          <p className="text-xs text-muted-foreground">
                            Glosa: {exp.description}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center gap-4 self-end sm:self-center">
                        <div className="text-right">
                          <span className="font-bold text-base">{formatClp(exp.total_amount)}</span>
                          {exp.tax_amount > 0 && (
                            <span className="block text-[11px] text-muted-foreground">IVA: {formatClp(exp.tax_amount)}</span>
                          )}
                        </div>

                        {exp.receipt_path && receiptUrls[exp.id] && (
                          <a
                            href={receiptUrls[exp.id]!}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="rounded-lg border border-border p-2 text-muted-foreground transition hover:border-primary hover:text-primary"
                            title="Ver documento adjunto"
                          >
                            <FileText size={16} />
                          </a>
                        )}

                        <EditExpenseModal
                          expense={exp}
                          companies={companies}
                          departments={departments || []}
                          categories={categories || []}
                          receiptTypes={receiptTypes || []}
                          currentReportType={report.report_type}
                          currentFundId={report.fund_id}
                          activeFunds={reportUserFunds}
                        />

                        <form action={deleteExpense}>
                          <input type="hidden" name="expense_id" value={exp.id} />
                          <button
                            type="submit"
                            title="Eliminar gasto"
                            className="rounded-lg p-2 text-rose-500 transition hover:bg-rose-50 hover:text-rose-700 dark:hover:bg-rose-950/40"
                          >
                            <Trash2 size={16} />
                          </button>
                        </form>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* 2. SECCIÓN: INFORMES EN REVISIÓN */}
      <div className="space-y-4">
        <h2 className="text-base font-bold flex items-center gap-2">
          <Receipt size={18} className="text-amber-600" />
          {currentView === "empresa" ? `Rendiciones en Revisión de la Empresa (${inReview.length})` : `Mis Rendiciones en Revisión (${inReview.length})`}
        </h2>

        {inReview.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-surface p-6 text-center text-sm text-muted-foreground">
            No hay rendiciones en proceso de revisión.
          </div>
        ) : (
          inReview.map((report) => {
            const statusCfg = REPORT_STATUS_CONFIG[report.status] || { label: report.status, bg: "bg-gray-100", text: "text-gray-700" };
            return (
              <div key={report.id} className="rounded-2xl border border-border bg-surface p-5 shadow-sm space-y-2">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="font-bold text-base">{report.title}</h3>
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${statusCfg.bg} ${statusCfg.text}`}>
                        {statusCfg.label}
                      </span>
                    </div>
                    {currentView === "empresa" && (
                      <p className="text-xs font-semibold text-primary mt-0.5">
                        Rendido por: {report.user_profile?.full_name || report.user_profile?.email}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Enviado el {formatDate(report.submitted_at)} · {report.expenses?.length || 0} gastos incluidos
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-left sm:text-right">
                      <span className="block text-xs uppercase text-muted-foreground">Total</span>
                      <span className="text-lg font-bold text-foreground">{formatClp(report.total_amount)}</span>
                    </div>
                    {(report.user_id === profile.id || isManagement) && (
                      <form action={reopenReportAction}>
                        <input type="hidden" name="report_id" value={report.id} />
                        <button
                          type="submit"
                          title="Reabrir a borrador para seguir editando o agregando gastos"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-muted-foreground transition hover:border-primary hover:text-primary active:scale-95"
                        >
                          <RotateCcw size={13} />
                          <span>Reabrir a Borrador</span>
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* 3. SECCIÓN: HISTORIAL DE RENDICIONES */}
      <div className="space-y-4">
        <h2 className="text-base font-bold flex items-center gap-2">
          <CheckCircle2 size={18} className="text-emerald-600" />
          {currentView === "empresa" ? `Historial de Rendiciones de la Empresa (${history.length})` : `Mi Historial de Rendiciones (${history.length})`}
        </h2>

        {history.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-border bg-surface p-6 text-center text-sm text-muted-foreground">
            Aún no hay rendiciones finalizadas en el historial.
          </div>
        ) : (
          <div className="divide-y divide-border rounded-2xl border border-border bg-surface p-5 shadow-sm">
            {history.map((report) => {
              const statusCfg = REPORT_STATUS_CONFIG[report.status] || { label: report.status, bg: "bg-gray-100", text: "text-gray-700" };
              return (
                <div key={report.id} className="py-3.5 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-sm">{report.title}</span>
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${statusCfg.bg} ${statusCfg.text}`}>
                        {statusCfg.label}
                      </span>
                    </div>
                    {currentView === "empresa" && (
                      <p className="text-xs font-semibold text-primary mt-0.5">
                        Colaborador: {report.user_profile?.full_name || report.user_profile?.email}
                      </p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      {report.report_type === "fund_rendition" ? `Fondo: ${report.cash_advances?.purpose || "Fondo Operativo"}` : "Reembolso Directo"} · Creado el {formatDate(report.created_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="text-base font-bold text-foreground">{formatClp(report.total_amount)}</span>
                    {report.status !== "settled" && (report.user_id === profile.id || isManagement) && (
                      <form action={reopenReportAction}>
                        <input type="hidden" name="report_id" value={report.id} />
                        <button
                          type="submit"
                          title="Reabrir informe a borrador para seguir agregando o editando gastos"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1 text-xs font-semibold text-muted-foreground transition hover:border-primary hover:text-primary active:scale-95"
                        >
                          <RotateCcw size={13} />
                          <span>Reabrir a Borrador</span>
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
