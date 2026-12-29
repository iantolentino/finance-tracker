import React, { useState } from "react";
import { Share, Download, X } from "lucide-react";
import { notify } from "../dialogs";
import type { StatementItem, StatementMonth } from "../schedule";

interface SoaModalProps {
  name: string;
  paid: number;
  due: number;
  dueLabel: string;
  unpaid: number;
  heading: string;
  items: StatementItem[];
  months?: StatementMonth[]; // every month with its status (loans)
  emptyText: string;
  formatCurrency: (amount: number) => string;
  onClose: () => void;
}

const STATUS_COLOR = { "Paid": "#1b7f3b", "Partly paid": "#8a5a00", "Unpaid": "#b3261e" };

// Statement of account shared by SPayLater and Loans: on-screen sheet plus the same thing as a PNG.
export default function SoaModal({ name, paid, due, dueLabel, unpaid, heading, items, months = [], emptyText, formatCurrency, onClose }: SoaModalProps) {
  const [isSavingImage, setIsSavingImage] = useState(false);

  // Drawn directly from the data: capturing the page can silently produce a blank
  // image in Safari, Android browsers and dark mode.
  const handleSaveAsImage = async (mode: "save" | "share" = "save") => {
    if (isSavingImage) return;
    setIsSavingImage(true);
    try {
      const width = 960;
      const pad = 64;
      const usable = width - pad * 2;
      const measure = document.createElement("canvas").getContext("2d");
      if (!measure) throw new Error("Canvas is not supported by this browser.");

      // Build a display list first to ensure the PNG is exactly as tall as
      // the statement, regardless of how many purchased items it contains.
      type Draw = (ctx: CanvasRenderingContext2D) => void;
      const draws: Draw[] = [];
      let y = pad;
      const ink = "#111028";
      const muted = "#5d5775";
      const purple = "#5029ae";
      const line = "#dcd9e8";
      const currency = (amount: number) => formatCurrency(amount);
      const textLine = (value: string, x: number, baseline: number, font: string, color: string, align: CanvasTextAlign = "left") => {
        draws.push(ctx => {
          ctx.font = font;
          ctx.fillStyle = color;
          ctx.textAlign = align;
          ctx.fillText(value, x, baseline);
        });
      };
      const rule = (baseline: number) => draws.push(ctx => {
        ctx.strokeStyle = line;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(pad, baseline);
        ctx.lineTo(width - pad, baseline);
        ctx.stroke();
      });
      const wrap = (value: string, font: string, maxWidth: number): string[] => {
        measure.font = font;
        const output: string[] = [];
        for (const paragraph of String(value || "").split("\n")) {
          let row = "";
          for (const word of paragraph.split(/\s+/).filter(Boolean)) {
            const test = row ? row + " " + word : word;
            if (row && measure.measureText(test).width > maxWidth) {
              output.push(row);
              row = word;
            } else {
              row = test;
            }
          }
          output.push(row);
        }
        return output;
      };
      const section = (heading: string) => {
        y += 22;
        textLine(heading, pad, y, '700 22px "Spectral", serif', purple);
        y += 26;
        rule(y);
        y += 20;
      };

      textLine(name, pad, y + 38, '700 42px "Lora", serif', ink);
      y += 77;
      textLine("Generated " + new Date().toLocaleDateString("en-PH"), pad, y, '22px "Spectral", serif', muted);
      y += 30;
      rule(y);
      y += 48;

      const summaryTop = y;
      draws.push(ctx => {
        ctx.fillStyle = "#f5f4fb";
        ctx.fillRect(pad, summaryTop, usable, 116);
        ctx.strokeStyle = line;
        ctx.strokeRect(pad, summaryTop, usable, 116);
        ctx.beginPath();
        for (const x of [pad + usable / 3, pad + (usable * 2) / 3]) {
          ctx.moveTo(x, summaryTop + 14);
          ctx.lineTo(x, summaryTop + 102);
        }
        ctx.stroke();
      });
      ([["PAID", paid, ink], [dueLabel.toUpperCase(), due, purple], ["UNPAID BALANCE", unpaid, ink]] as [string, number, string][])
        .forEach(([label, amount, color], i) => {
          const x = pad + (usable / 3) * i + 20;
          textLine(label, x, y + 34, '700 18px "Spectral", serif', muted);
          textLine(currency(amount), x, y + 82, '700 32px "Lora", serif', color);
        });
      y += 140;

      section(heading);
      if (items.length === 0) {
        textLine(emptyText, pad, y + 26, '23px "Spectral", serif', muted);
        y += 56;
      }
      for (const item of items) {
        const rows = wrap(item.title, '700 24px "Spectral", serif', usable - 255);
        for (const [index, row] of rows.entries()) {
          textLine(row, pad, y + 28 + index * 33, '700 24px "Spectral", serif', ink);
        }
        textLine(currency(item.amount), width - pad, y + 29, '700 24px "Spectral", serif', ink, "right");
        y += rows.length * 33 + 4;
        if (item.detail) {
          textLine(item.detail, pad, y + 15, '20px "Spectral", serif', muted);
          y += 29;
        }
        rule(y + 10);
        y += 30;
      }
      if (months.length > 0) {
        y += 20;
        section("Monthly payments");
        for (const m of months) {
          textLine(m.title, pad, y + 24, '24px "Spectral", serif', ink);
          textLine(currency(m.amount), width - pad - 170, y + 24, '700 24px "Spectral", serif', ink, "right");
          textLine(m.status, width - pad, y + 24, '700 22px "Spectral", serif', STATUS_COLOR[m.status], "right");
          rule(y + 42);
          y += 56;
        }
      }
      y += 20;

      const canvas = document.createElement("canvas");
      const scale = Math.min(2, Math.max(1, 3200 / Math.max(y + pad, width)));
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round((y + pad) * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Unable to draw the statement.");
      ctx.scale(scale, scale);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, y + pad);
      draws.forEach(draw => draw(ctx));
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      if (!blob || blob.size === 0) throw new Error("The statement PNG could not be generated.");

      const filename = "SOA-" + name.replace(/[^a-z0-9_-]+/gi, "-") + "-" + new Date().toISOString().slice(0, 10) + ".png";
      if (mode === "share") {
        const file = new File([blob], filename, { type: "image/png" });
        if (navigator.canShare?.({ files: [file] })) {
          try { await navigator.share({ files: [file], title: "SOA - " + name }); }
          catch (e: any) { if (e?.name !== "AbortError") throw e; }
          return;
        }
        notify("Sharing isn't supported on this device, so the image was saved instead.", "info");
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (error) {
      console.error("Statement image export failed:", error);
      notify("Could not create the SOA image. Please try again.", "error");
    } finally {
      setIsSavingImage(false);
    }
  };

  return (
    <div
      onClick={() => onClose()}
      className="print-area fixed inset-0 bg-slate-950/60 backdrop-blur-xs z-50 flex justify-center items-center p-4 print:block print:bg-white print:p-0 print:absolute print:inset-0"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="bg-white dark:bg-slate-900 rounded-xl w-full max-w-2xl flex flex-col max-h-full overflow-hidden shadow-2xl animate-in fade-in-50 zoom-in-95 print:block print:shadow-none print:rounded-none print:w-full print:max-h-none print:overflow-visible"
      >
        <div className="p-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 print:hidden shrink-0">
          <h4 className="font-semibold text-[17px] text-slate-900 dark:text-white">SOA</h4>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => handleSaveAsImage("share")} disabled={isSavingImage} aria-label="Share SOA" className="ios-icon-btn"><Share className="w-4 h-4" /></button>
            <button type="button" onClick={() => handleSaveAsImage("save")} disabled={isSavingImage} aria-label="Save as image" className="ios-icon-btn"><Download className="w-4 h-4" /></button>
            <button type="button" onClick={() => onClose()} aria-label="Close" className="ios-icon-btn"><X className="w-4 h-4" /></button>
          </div>
        </div>

        <div data-statement-content className="soa-sheet p-5 md:p-7 space-y-5 overflow-y-auto flex-1 print:p-0 print:overflow-visible">
          <div className="soa-rule pb-4">
            <h2 className="text-xl font-bold">{name}</h2>
            <p className="soa-muted text-[13px] mt-1">Generated {new Date().toLocaleDateString("en-PH")}</p>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="soa-box soa-paid flex flex-col justify-between">
              <p className="text-[11px] font-semibold">PAID</p>
              <p className="text-[15px] md:text-lg font-bold mt-1">{formatCurrency(paid)}</p>
            </div>
            <div className="soa-box flex flex-col justify-between">
              <p className="text-[11px] font-semibold">{dueLabel.toUpperCase()}</p>
              <p className="text-[15px] md:text-lg font-bold mt-1">{formatCurrency(due)}</p>
            </div>
            <div className="soa-box flex flex-col justify-between">
              <p className="soa-muted text-[11px] font-semibold">UNPAID BALANCE</p>
              <p className="text-[15px] md:text-lg font-bold mt-1">{formatCurrency(unpaid)}</p>
            </div>
          </div>
          <div className="space-y-1">
            <h3 className="soa-muted text-[12px] font-semibold uppercase tracking-wide">{heading}</h3>
            {items.map((item, i) => (
              <div key={i} className="soa-rule flex items-center justify-between gap-3 py-2.5 text-[15px]">
                <span>
                  <strong className="block">{item.title}</strong>
                  {item.detail && <span className="soa-muted text-[13px]">{item.detail}</span>}
                </span>
                <span className="font-semibold whitespace-nowrap">{formatCurrency(item.amount)}</span>
              </div>
            ))}
            {items.length === 0 && <p className="soa-muted text-[13px]">{emptyText}</p>}
          </div>
          {months.length > 0 && (
            <div className="space-y-1">
              <h3 className="soa-muted text-[12px] font-semibold uppercase tracking-wide">Monthly payments</h3>
              {months.map((m, i) => (
                <div key={i} className="soa-rule flex items-center gap-3 py-2 text-[15px]">
                  <span className="flex-1">{m.title}</span>
                  <span className="font-semibold tabular-nums whitespace-nowrap">{formatCurrency(m.amount)}</span>
                  <span className="w-20 text-right text-[13px] font-semibold whitespace-nowrap" style={{ color: STATUS_COLOR[m.status] }}>{m.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
