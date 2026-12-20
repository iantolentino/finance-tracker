import { useEffect, useSyncExternalStore } from "react";
import { CheckCircle2, AlertTriangle, Info, X } from "lucide-react";

// In-app replacements for window.alert / window.confirm, which look out of
// place (and show the site URL) in the installed phone app.

type Tone = "success" | "error" | "info";
interface Toast { id: number; message: string; tone: Tone }
interface PendingConfirm { message: string; confirmLabel: string; cancelLabel?: string; danger: boolean; resolve: (ok: boolean) => void }

let toasts: Toast[] = [];
let pending: PendingConfirm | null = null;
let snapshot = { toasts, pending };
const listeners = new Set<() => void>();
const emit = () => { snapshot = { toasts, pending }; listeners.forEach(l => l()); };
let nextId = 1;

const dismissToast = (id: number) => { toasts = toasts.filter(t => t.id !== id); emit(); };

/** Show a toast. Resolves after ~1.2s so callers can `await` it before a page reload. */
export function notify(message: string, tone: Tone = "info"): Promise<void> {
  const id = nextId++;
  toasts = [...toasts.slice(-2), { id, message, tone }];
  emit();
  setTimeout(() => dismissToast(id), tone === "error" ? 6000 : 3500);
  return new Promise(resolve => setTimeout(resolve, 1200));
}

/** Promise-based confirm. Destructive wording (delete/remove/overwrite/replace) gets a red button. */
export function confirmDialog(message: string, confirmLabel?: string, cancelLabel?: string): Promise<boolean> {
  const lower = message.toLowerCase();
  const danger = /delete|remove|overwrite|replace/.test(lower);
  const label = confirmLabel ?? (/delete/.test(lower) ? "Delete" : /remove/.test(lower) ? "Remove" : danger ? "Yes, continue" : "Confirm");
  pending?.resolve(false);
  return new Promise(resolve => {
    pending = { message, confirmLabel: label, cancelLabel, danger, resolve };
    emit();
  });
}

const settle = (ok: boolean) => {
  if (!pending) return;
  pending.resolve(ok);
  pending = null;
  emit();
};

const toneStyles: Record<Tone, { cls: string; Icon: typeof Info }> = {
  success: { cls: "border-emerald-500/60 text-emerald-800 dark:text-emerald-200", Icon: CheckCircle2 },
  error: { cls: "border-red-500/60 text-red-800 dark:text-red-200", Icon: AlertTriangle },
  info: { cls: "border-brand-500/60 text-slate-800 dark:text-slate-100", Icon: Info },
};

export function DialogHost() {
  const state = useSyncExternalStore(
    l => { listeners.add(l); return () => listeners.delete(l); },
    () => snapshot
  );
  useEffect(() => {
    if (!state.pending) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") settle(false); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [state.pending]);

  return (
    <>
      <div
        aria-live="polite"
        className="fixed inset-x-0 top-0 z-[70] flex flex-col items-center gap-2 px-4 pointer-events-none print:hidden"
        style={{ paddingTop: "calc(env(safe-area-inset-top) + 12px)" }}
      >
        {state.toasts.map(t => {
          const { cls, Icon } = toneStyles[t.tone];
          return (
            <div
              key={t.id}
              role={t.tone === "error" ? "alert" : "status"}
              className={`toast-in pointer-events-auto w-full max-w-sm flex items-start gap-2.5 bg-white dark:bg-slate-850 border-l-4 border ${cls} px-3.5 py-3 text-sm font-medium shadow-lg`}
            >
              <Icon className="w-4 h-4 mt-0.5 shrink-0" />
              <span className="flex-1">{t.message}</span>
              <button onClick={() => dismissToast(t.id)} aria-label="Dismiss" className="-m-1 p-1 opacity-70 hover:opacity-100">
                <X className="w-4 h-4" />
              </button>
            </div>
          );
        })}
      </div>

      {state.pending && (
        <div
          className="fixed inset-0 z-[80] bg-slate-950/50 flex items-end sm:items-center justify-center sm:p-4 print:hidden"
          onClick={() => settle(false)}
        >
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-message"
            onClick={e => e.stopPropagation()}
            className="sheet-in w-full sm:max-w-sm bg-white dark:bg-slate-850 border border-slate-200 dark:border-slate-700 p-5 space-y-5"
            style={{ paddingBottom: "calc(env(safe-area-inset-bottom) + 20px)" }}
          >
            <p id="confirm-message" className="text-base text-slate-900 dark:text-slate-50 leading-relaxed">
              {state.pending.message}
            </p>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                autoFocus={state.pending.danger}
                onClick={() => settle(false)}
                className="py-3 text-sm font-bold border border-slate-300 dark:border-slate-600 text-slate-800 dark:text-slate-100"
              >
                {state.pending.cancelLabel ?? "Cancel"}
              </button>
              <button
                autoFocus={!state.pending.danger}
                onClick={() => settle(true)}
                className={`py-3 text-sm font-bold text-white ${state.pending.danger ? "bg-red-600 hover:bg-red-700" : "bg-brand-600 hover:bg-brand-700"}`}
              >
                {state.pending.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
