import { useEffect, useState } from "react";

export type ChartTheme = {
  dark: boolean;
  ink: string;
  muted: string;
  grid: string;
  track: string;
  card: string;
  tooltipBg: string;
  tooltipBorder: string;
  leader: string;
  blank: string;
  valid: string;
  pending: string;
};

export function getChartTheme(dark: boolean): ChartTheme {
  return dark
    ? {
        dark: true,
        ink: "#f1f0f7",
        muted: "#c2bfd0",
        grid: "#55536c",
        track: "#45435c",
        card: "#393751",
        tooltipBg: "#302f45",
        tooltipBorder: "#55536c",
        leader: "#9e95f5",
        blank: "#b9b6c3",
        valid: "#28c76f",
        pending: "#8d89a6"
      }
    : {
        dark: false,
        ink: "#3d3850",
        muted: "#625b6d",
        grid: "#eceaf3",
        track: "#f1f0f4",
        card: "#ffffff",
        tooltipBg: "#ffffff",
        tooltipBorder: "#eeedf3",
        leader: "#7367f0",
        blank: "#b9b6c3",
        valid: "#28c76f",
        pending: "#d8d6e0"
      };
}

export function useCompactChart() {
  const [compact, setCompact] = useState(() => window.innerWidth < 720);

  useEffect(() => {
    const sync = () => setCompact(window.innerWidth < 720);
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);

  return compact;
}

export function useChartTheme() {
  const [dark, setDark] = useState(() => Boolean(document.querySelector(".dashboard.theme-dark")));

  useEffect(() => {
    const root = document.querySelector(".dashboard");
    if (!root) return;
    const sync = () => setDark(root.classList.contains("theme-dark"));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(root, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);

  return getChartTheme(dark);
}
