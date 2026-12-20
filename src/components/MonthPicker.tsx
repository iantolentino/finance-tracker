import React, { useState } from "react";
import { Pencil } from "lucide-react";

// iOS segmented picker for installment terms with a pencil for a custom number of months.
const PRESETS = [1, 3, 6, 9, 12];

export default function MonthPicker({ value, onChange }: { value: number; onChange: (m: number) => void }) {
  const isCustom = value > 0 && !PRESETS.includes(value);
  const [editing, setEditing] = useState(isCustom);
  return (
    <div className="flex items-center gap-2">
      {editing ? (
        <div className="flex-1 flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={120}
            inputMode="numeric"
            autoFocus
            onFocus={(e) => e.target.select()}
            value={value || ""}
            onChange={(e) => onChange(Math.max(0, Math.min(120, Math.floor(Number(e.target.value)))))}
            placeholder="Months"
            className="flex-1 text-[16px] p-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-transparent"
          />
          <span className="text-[13px] text-slate-500 dark:text-slate-400">months</span>
        </div>
      ) : (
        <div className="ios-segmented flex-1" style={{ margin: 0 }}>
          {PRESETS.map(m => (
            <button key={m} type="button" onClick={() => onChange(m)} className={value === m ? "on" : ""}>{m}</button>
          ))}
        </div>
      )}
      <button
        type="button"
        onClick={() => { if (editing && !PRESETS.includes(value)) onChange(PRESETS[0]); setEditing(!editing); }}
        className={`ios-icon-btn ${editing || isCustom ? "" : "plain"}`}
        aria-label={editing ? "Use preset months" : "Custom months"}
        title={editing ? "Use preset months" : "Custom months"}
      >
        <Pencil className="w-4 h-4" />
      </button>
    </div>
  );
}
