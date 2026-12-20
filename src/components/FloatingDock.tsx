import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { LayoutDashboard, CreditCard, Landmark, Calculator, Wallet } from "lucide-react";

// iOS-style floating capsule tab bar with a sliding highlight.
// Phones: along the bottom. Tablets: a vertical capsule on the right edge.
interface Props {
  currentTab: string;
  onSelect: (tab: string) => void;
}

const useVertical = () => {
  const q = "(min-width: 768px)";
  const [v, setV] = useState(() => typeof window !== "undefined" && window.matchMedia(q).matches);
  useEffect(() => {
    const m = window.matchMedia(q);
    const on = () => setV(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return v;
};

export default function FloatingDock({ currentTab, onSelect }: Props) {
  const vertical = useVertical();
  const refs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [pill, setPill] = useState<{ x: number; y: number; w: number; h: number } | null>(null);

  const items = [
    { id: "dashboard", label: "Home", icon: LayoutDashboard },
    { id: "spaylater", label: "SPayLater", icon: CreditCard },
    { id: "creditcard", label: "Card", icon: Landmark },
    { id: "lending", label: "Loans", icon: Calculator },
    { id: "budget", label: "Budget", icon: Wallet }
  ];
  const activeId = items.some(i => i.id === currentTab) ? currentTab : "";

  useLayoutEffect(() => {
    const el = activeId ? refs.current[activeId] : null;
    setPill(el ? { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight } : null);
  }, [activeId, vertical]);

  return (
    <nav className={`ios-dock ${vertical ? "vertical" : ""} print:hidden`} aria-label="Main">
      {pill && <span className="ios-dock-pill" style={{ width: pill.w, height: pill.h, transform: `translate(${pill.x}px, ${pill.y}px)` }} />}
      {items.map(item => {
        const Icon = item.icon;
        return (
          <button
            key={item.id}
            ref={el => { refs.current[item.id] = el; }}
            onClick={() => onSelect(item.id)}
            className={`ios-dock-btn ${activeId === item.id ? "on" : ""}`}
            aria-current={activeId === item.id ? "page" : undefined}
          >
            <Icon className="w-[21px] h-[21px]" />
            <span>{item.label}</span>
          </button>
        );
      })}
    </nav>
  );
}
