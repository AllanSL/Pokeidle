export const HUD_CSS = `
  :host {
    all: initial;
    position: fixed;
    z-index: 2147483640;
    font-family: 'Inter', 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
    font-size: 13px;
    color: #e2e8f0;
    user-select: none;
    -webkit-font-smoothing: antialiased;
  }
  * {
    box-sizing: border-box;
  }

  /* Custom sleek scrollbars */
  ::-webkit-scrollbar {
    width: 6px;
    height: 6px;
  }
  ::-webkit-scrollbar-track {
    background: rgba(15, 23, 42, 0.35);
    border-radius: 999px;
  }
  ::-webkit-scrollbar-thumb {
    background: rgba(148, 163, 184, 0.28);
    border-radius: 999px;
  }
  ::-webkit-scrollbar-thumb:hover {
    background: rgba(148, 163, 184, 0.48);
  }

  .panel {
    width: 540px;
    max-width: calc(100vw - 24px);
    background: linear-gradient(180deg, rgba(13, 19, 34, 0.96) 0%, rgba(8, 12, 23, 0.97) 100%);
    backdrop-filter: blur(18px) saturate(140%);
    -webkit-backdrop-filter: blur(18px) saturate(140%);
    border: 1px solid rgba(148, 163, 184, 0.2);
    border-radius: 16px;
    box-shadow:
      0 22px 54px rgba(0, 0, 0, 0.72),
      0 0 0 1px rgba(59, 130, 246, 0.12),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
    overflow: hidden;
    display: flex;
    flex-direction: column;
    transition: box-shadow 0.2s ease;
  }

  /* Modo minimizado: pílula compacta e discreta */
  .panel.min {
    width: 268px;
    border-radius: 14px;
    box-shadow:
      0 12px 30px rgba(0, 0, 0, 0.6),
      inset 0 1px 0 rgba(255, 255, 255, 0.08);
  }
  .panel.min .tabs,
  .panel.min .body,
  .panel.min .foot,
  .panel.min .sum-metrics,
  .panel.min #sum-target-row {
    display: none !important;
  }
  .panel.min .head {
    padding: 8px 12px;
  }
  .panel.min .summary-bar {
    padding: 7px 12px 9px;
    border-bottom: none;
    background: rgba(15, 23, 42, 0.55);
  }

  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 11px 14px;
    background: linear-gradient(135deg, rgba(30, 41, 59, 0.85) 0%, rgba(15, 23, 42, 0.92) 100%);
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
    cursor: grab;
  }
  .head:active {
    cursor: grabbing;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 9px;
    font-weight: 700;
    font-size: 13.5px;
    letter-spacing: -0.15px;
    color: #f8fafc;
  }
  .brand-ver {
    font-size: 10px;
    font-weight: 700;
    padding: 2px 6px;
    border-radius: 999px;
    background: rgba(59, 130, 246, 0.18);
    border: 1px solid rgba(96, 165, 250, 0.35);
    color: #93c5fd;
    letter-spacing: 0.2px;
  }
  .dot {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: #22c55e;
    box-shadow: 0 0 0 3px rgba(34, 197, 94, 0.2), 0 0 10px #22c55e;
    flex-shrink: 0;
  }
  .dot.paused {
    background: #f59e0b;
    box-shadow: 0 0 0 3px rgba(245, 158, 11, 0.2), 0 0 10px #f59e0b;
  }
  .dot.shiny {
    background: #fde047;
    box-shadow: 0 0 0 3px rgba(253, 224, 71, 0.28), 0 0 14px #fde047;
  }
  .dot.center {
    background: #38bdf8;
    box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.22), 0 0 10px #38bdf8;
  }
  .head-btns {
    display: flex;
    gap: 6px;
  }
  .icon-btn {
    border: 1px solid rgba(148, 163, 184, 0.22);
    background: rgba(51, 65, 85, 0.45);
    color: #e2e8f0;
    height: 26px;
    min-width: 28px;
    padding: 0 8px;
    border-radius: 8px;
    font-size: 12px;
    font-weight: 700;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    transition: background 0.15s, border-color 0.15s, transform 0.1s;
  }
  .icon-btn:hover {
    background: rgba(71, 85, 105, 0.78);
    border-color: rgba(148, 163, 184, 0.42);
    color: #ffffff;
  }
  .icon-btn:active {
    transform: translateY(1px);
  }
  .icon-btn.pause-on {
    background: rgba(245, 158, 11, 0.25);
    border-color: rgba(251, 191, 36, 0.6);
    color: #fef3c7;
  }

  /* Summary dashboard */
  .summary-bar {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding: 11px 14px;
    background: rgba(15, 23, 42, 0.52);
    border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  }
  .sum-hero {
    display: flex;
    flex-direction: column;
    gap: 5px;
  }
  .sum-item {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    overflow: hidden;
  }
  .sum-item.wide {
    width: 100%;
  }
  .sum-lbl {
    font-size: 11px;
    font-weight: 600;
    color: #94a3b8;
    flex-shrink: 0;
  }
  .sum-val {
    font-size: 12px;
    color: #f8fafc;
    font-weight: 700;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: right;
  }
  .sum-val.center-tag {
    color: #38bdf8;
  }
  .sum-val.target-tag {
    color: #fbbf24;
  }
  .hp-mini {
    width: 100%;
    height: 6px;
    background: rgba(15, 23, 42, 0.9);
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 999px;
    overflow: hidden;
  }
  .hp-mini-fill {
    height: 100%;
    background: linear-gradient(90deg, #16a34a, #4ade80);
    border-radius: 999px;
    transition: width 0.28s ease;
    box-shadow: 0 0 8px rgba(74, 222, 128, 0.35);
  }
  .hp-mini-fill.low {
    background: linear-gradient(90deg, #dc2626, #f97316);
    box-shadow: 0 0 8px rgba(239, 68, 68, 0.45);
  }
  .sum-metrics {
    display: grid;
    grid-template-columns: 1.45fr 0.95fr 0.85fr 0.85fr;
    gap: 7px;
  }
  .cap-rate-val {
    color: #86efac;
  }
  .cap-stats-grid {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    gap: 6px;
  }
  .pill-time {
    font-size: 10.5px;
    text-transform: none;
    letter-spacing: 0;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(148, 163, 184, 0.18);
    color: #cbd5e1;
  }
  .metric-chip {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 9px;
    border-radius: 10px;
    background: rgba(30, 41, 59, 0.5);
    border: 1px solid rgba(148, 163, 184, 0.12);
    overflow: hidden;
  }
  .metric-chip .sum-lbl {
    font-size: 9.8px;
    text-transform: uppercase;
    letter-spacing: 0.45px;
    color: #64748b;
  }
  .metric-chip .sum-val {
    font-size: 11.8px;
    text-align: left;
  }
  .target-banner {
    padding: 6px 10px;
    border-radius: 9px;
    background: rgba(245, 158, 11, 0.12);
    border: 1px solid rgba(251, 191, 36, 0.35);
  }

  /* Segmented pill tabs (6 abas dedicadas) */
  .tabs {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 4px;
    padding: 7px 12px;
    background: rgba(9, 13, 24, 0.72);
    border-bottom: 1px solid rgba(148, 163, 184, 0.12);
  }
  .tab {
    border: 1px solid transparent;
    background: transparent;
    color: #94a3b8;
    padding: 7px 4px;
    border-radius: 10px;
    font-size: 11.2px;
    font-weight: 600;
    cursor: pointer;
    transition: all 0.16s ease;
    white-space: nowrap;
  }
  .tab:hover {
    color: #f1f5f9;
    background: rgba(255, 255, 255, 0.05);
  }
  .tab.active {
    color: #ffffff;
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.85), rgba(79, 70, 229, 0.85));
    border-color: rgba(147, 197, 253, 0.35);
    box-shadow: 0 4px 14px rgba(37, 99, 235, 0.32);
  }

  /* Scrollable body */
  .body {
    padding: 13px 15px;
    max-height: 620px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 11px;
  }
  .pane {
    display: none;
    flex-direction: column;
    gap: 11px;
  }
  .pane.active {
    display: flex;
  }

  /* Cards */
  .card {
    background: linear-gradient(180deg, rgba(30, 41, 59, 0.44) 0%, rgba(15, 23, 42, 0.56) 100%);
    border: 1px solid rgba(148, 163, 184, 0.15);
    border-radius: 12px;
    padding: 12px 13px;
    display: flex;
    flex-direction: column;
    gap: 9px;
    box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.04);
  }
  .card.highlight {
    border-color: rgba(251, 191, 36, 0.38);
    background: linear-gradient(180deg, rgba(251, 191, 36, 0.09) 0%, rgba(15, 23, 42, 0.62) 100%);
  }
  .card-title {
    font-size: 11.2px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.55px;
    color: #93c5fd;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    padding-bottom: 4px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.1);
  }
  .card-title > span:last-child:not(:first-child) {
    font-size: 10.5px;
    text-transform: none;
    letter-spacing: 0;
    font-weight: 600;
    padding: 2px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(148, 163, 184, 0.18);
    color: #cbd5e1;
  }
  .card.highlight .card-title {
    color: #fcd34d;
    border-bottom-color: rgba(251, 191, 36, 0.16);
  }

  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .grid2 {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 8px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .field label {
    font-size: 11px;
    font-weight: 600;
    color: #94a3b8;
  }

  input[type="text"],
  input[type="number"],
  select,
  textarea {
    width: 100%;
    background: rgba(10, 15, 28, 0.85);
    border: 1px solid rgba(148, 163, 184, 0.24);
    color: #f8fafc;
    border-radius: 9px;
    padding: 7px 10px;
    font-size: 12px;
    font-family: inherit;
    user-select: text;
    transition: border-color 0.15s, box-shadow 0.15s;
  }
  input:hover,
  select:hover,
  textarea:hover {
    border-color: rgba(148, 163, 184, 0.42);
  }
  input:focus,
  select:focus,
  textarea:focus {
    outline: none;
    border-color: #60a5fa;
    box-shadow: 0 0 0 3px rgba(59, 130, 246, 0.22);
  }
  textarea {
    min-height: 58px;
    max-height: 130px;
    resize: vertical;
  }

  /* Modern sliding pill toggle switches */
  .tog {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 10px;
    padding: 8px 10px;
    border-radius: 10px;
    background: rgba(15, 23, 42, 0.56);
    border: 1px solid rgba(148, 163, 184, 0.14);
    cursor: pointer;
    font-size: 12px;
    color: #e2e8f0;
    transition: background 0.15s, border-color 0.15s;
  }
  .tog:hover {
    background: rgba(30, 41, 59, 0.65);
    border-color: rgba(148, 163, 184, 0.28);
  }
  .tog.on {
    background: rgba(16, 185, 129, 0.12);
    border-color: rgba(52, 211, 153, 0.38);
    color: #f8fafc;
  }
  .tog span.state {
    position: relative;
    width: 36px;
    height: 20px;
    border-radius: 999px;
    background: rgba(71, 85, 105, 0.72);
    border: 1px solid rgba(148, 163, 184, 0.28);
    font-size: 0;
    color: transparent;
    flex-shrink: 0;
    transition: background 0.18s ease, border-color 0.18s ease;
  }
  .tog span.state::after {
    content: '';
    position: absolute;
    top: 2px;
    left: 2px;
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #cbd5e1;
    box-shadow: 0 1px 3px rgba(0, 0, 0, 0.45);
    transition: transform 0.18s cubic-bezier(0.22, 1, 0.36, 1), background 0.18s ease;
  }
  .tog.on span.state {
    background: linear-gradient(135deg, #10b981, #22c55e);
    border-color: rgba(134, 239, 172, 0.55);
  }
  .tog.on span.state::after {
    transform: translateX(16px);
    background: #ffffff;
  }

  /* Buttons */
  .btn {
    border: 1px solid rgba(148, 163, 184, 0.24);
    background: rgba(51, 65, 85, 0.55);
    color: #f1f5f9;
    border-radius: 9px;
    padding: 8px 11px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-align: center;
    transition: background 0.15s, border-color 0.15s, transform 0.08s, box-shadow 0.15s;
  }
  .btn:hover {
    background: rgba(71, 85, 105, 0.82);
    border-color: rgba(148, 163, 184, 0.42);
  }
  .btn:active {
    transform: translateY(1px);
  }
  .btn.primary {
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.85), rgba(59, 130, 246, 0.85));
    border-color: rgba(147, 197, 253, 0.45);
    color: #ffffff;
    box-shadow: 0 4px 12px rgba(37, 99, 235, 0.26);
  }
  .btn.primary:hover {
    background: linear-gradient(135deg, rgba(37, 99, 235, 1), rgba(59, 130, 246, 1));
    box-shadow: 0 6px 16px rgba(37, 99, 235, 0.38);
  }
  .btn.success {
    background: linear-gradient(135deg, rgba(16, 185, 129, 0.35), rgba(34, 197, 94, 0.3));
    border-color: rgba(52, 211, 153, 0.55);
    color: #ecfdf5;
  }
  .btn.warn {
    background: linear-gradient(135deg, rgba(217, 119, 6, 0.38), rgba(245, 158, 11, 0.32));
    border-color: rgba(251, 191, 36, 0.65);
    color: #fef3c7;
  }
  .btn.warn:hover {
    background: linear-gradient(135deg, rgba(217, 119, 6, 0.52), rgba(245, 158, 11, 0.45));
  }
  .btn.sm {
    padding: 6px 10px;
    font-size: 11.5px;
  }

  /* Team cards */
  .team-list {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 7px;
    max-height: 360px;
    overflow-y: auto;
    padding-right: 2px;
  }
  .team-item {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 9px 11px;
    border-radius: 10px;
    background: rgba(15, 23, 42, 0.68);
    border: 1px solid rgba(148, 163, 184, 0.16);
    font-size: 12px;
    cursor: pointer;
    transition: border-color 0.15s, background 0.15s, transform 0.1s;
  }
  .team-item:hover {
    border-color: rgba(96, 165, 250, 0.5);
    background: rgba(30, 41, 59, 0.72);
  }
  .team-item.active {
    border-color: rgba(96, 165, 250, 0.72);
    background: linear-gradient(135deg, rgba(37, 99, 235, 0.2), rgba(15, 23, 42, 0.78));
    box-shadow: 0 0 0 1px rgba(59, 130, 246, 0.25);
  }
  .team-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .team-left {
    display: flex;
    align-items: center;
    gap: 6px;
    overflow: hidden;
    font-weight: 600;
    color: #f8fafc;
  }
  .rank-badge {
    font-size: 10.5px;
    font-weight: 800;
    padding: 2px 7px;
    border-radius: 6px;
    letter-spacing: 0.3px;
    flex-shrink: 0;
  }
  .rank-splus { background: rgba(250, 204, 21, 0.22); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.65); }
  .rank-s { background: rgba(168, 85, 247, 0.24); color: #e9d5ff; border: 1px solid rgba(168, 85, 247, 0.6); }
  .rank-a { background: rgba(34, 197, 94, 0.22); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.55); }
  .rank-b { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.5); }
  .rank-c { background: rgba(251, 146, 60, 0.2); color: #fdba74; border: 1px solid rgba(251, 146, 60, 0.5); }
  .rank-d { background: rgba(239, 68, 68, 0.22); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.55); }
  .rank-mid { background: rgba(148, 163, 184, 0.18); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.35); }

  .team-meta {
    font-size: 11px;
    color: #cbd5e1;
    line-height: 1.35;
  }
  .team-ivs {
    font-size: 10.5px;
    color: #94a3b8;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  }
  .team-verdict {
    font-size: 10.8px;
    color: #93c5fd;
  }
  .team-box-tip {
    font-size: 10.8px;
    color: #fde047;
    font-weight: 600;
  }
  .team-hp {
    font-size: 11px;
    color: #86efac;
    font-weight: 700;
    flex-shrink: 0;
  }
  .team-hp.low {
    color: #fca5a5;
  }

  /* Recommendations list */
  .rec-list {
    display: flex;
    flex-direction: column;
    gap: 6px;
    margin-top: 2px;
  }
  .rec-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 10px;
    border-radius: 9px;
    background: rgba(15, 23, 42, 0.66);
    border: 1px solid rgba(148, 163, 184, 0.14);
    font-size: 11.5px;
    transition: border-color 0.15s;
  }
  .rec-item:hover {
    border-color: rgba(96, 165, 250, 0.38);
  }
  .rec-info {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
  }
  .rec-name {
    color: #f8fafc;
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .rec-sub {
    color: #94a3b8;
    font-size: 10.8px;
  }
  .mult-good { color: #4ade80; font-weight: 700; }
  .mult-bad { color: #f87171; font-weight: 700; }
  .mult-ok { color: #cbd5e1; font-weight: 600; }

  /* Events log */
  .events {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-height: 145px;
    overflow-y: auto;
    font-size: 11.2px;
    background: rgba(10, 15, 28, 0.72);
    border: 1px solid rgba(148, 163, 184, 0.12);
    padding: 8px 10px;
    border-radius: 10px;
  }
  .ev {
    color: #cbd5e1;
    line-height: 1.4;
  }
  .ev.ok { color: #86efac; }
  .ev.warn { color: #fcd34d; }
  .ev.shiny { color: #fde047; font-weight: 700; }
  .ev.info { color: #93c5fd; }

  /* Comparator */
  .cmp-box {
    display: flex;
    flex-direction: column;
    gap: 7px;
    padding: 9px 10px;
    border-radius: 10px;
    background: rgba(10, 15, 28, 0.72);
    border: 1px solid rgba(148, 163, 184, 0.16);
  }
  .cmp-banner {
    font-size: 11.5px;
    font-weight: 700;
    padding: 6px 9px;
    border-radius: 8px;
    background: rgba(59, 130, 246, 0.14);
    border: 1px solid rgba(96, 165, 250, 0.35);
    color: #dbeafe;
    text-align: center;
  }
  .cmp-banner.win-a {
    background: rgba(34, 197, 94, 0.14);
    border-color: rgba(74, 222, 128, 0.42);
    color: #bbf7d0;
  }
  .cmp-banner.win-b {
    background: rgba(168, 85, 247, 0.16);
    border-color: rgba(192, 132, 252, 0.45);
    color: #e9d5ff;
  }
  .cmp-table {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .cmp-row {
    display: grid;
    grid-template-columns: 1fr 78px 1fr;
    align-items: center;
    gap: 6px;
    font-size: 11.2px;
    padding: 3px 4px;
    border-radius: 6px;
    background: rgba(30, 41, 59, 0.35);
  }
  .cmp-row .cmp-lbl {
    text-align: center;
    font-size: 10.2px;
    font-weight: 700;
    color: #94a3b8;
    text-transform: uppercase;
    letter-spacing: 0.3px;
  }
  .cmp-val-a {
    text-align: left;
    font-weight: 600;
    color: #cbd5e1;
  }
  .cmp-val-b {
    text-align: right;
    font-weight: 600;
    color: #cbd5e1;
  }
  .cmp-win {
    color: #4ade80 !important;
    font-weight: 800;
  }
  .cmp-lose {
    color: #94a3b8 !important;
  }
  .cmp-diff {
    font-size: 10px;
    font-weight: 700;
    margin-left: 4px;
    opacity: 0.9;
  }
  .cmp-iv-row {
    display: grid;
    grid-template-columns: 36px 1fr 44px 1fr 36px;
    align-items: center;
    gap: 6px;
    font-size: 10.8px;
    font-family: ui-monospace, 'Cascadia Code', Consolas, monospace;
  }
  .cmp-bar-wrap {
    height: 6px;
    background: rgba(15, 23, 42, 0.9);
    border-radius: 999px;
    overflow: hidden;
    display: flex;
  }
  .cmp-bar-wrap.left {
    justify-content: flex-end;
  }
  .cmp-bar-fill {
    height: 100%;
    border-radius: 999px;
    background: #64748b;
  }
  .cmp-bar-fill.win {
    background: linear-gradient(90deg, #22c55e, #4ade80);
  }
  .cmp-bar-fill.win-b {
    background: linear-gradient(90deg, #a855f7, #c084fc);
  }

  /* Capture History & Quality Tags */
  .cap-hist {
    display: flex;
    flex-direction: column;
    gap: 5px;
    max-height: 170px;
    overflow-y: auto;
    padding-right: 2px;
  }
  .cap-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 9px;
    border-radius: 9px;
    background: rgba(15, 23, 42, 0.68);
    border: 1px solid rgba(148, 163, 184, 0.14);
    font-size: 11.2px;
  }
  .cap-left {
    display: flex;
    flex-direction: column;
    gap: 2px;
    overflow: hidden;
  }
  .cap-top {
    display: flex;
    align-items: center;
    gap: 5px;
    flex-wrap: wrap;
  }
  .cap-sub {
    font-size: 10.2px;
    color: #94a3b8;
  }
  .cap-tag {
    font-size: 9.8px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
    white-space: nowrap;
  }
  .cap-tag.tag-top { background: rgba(250, 204, 21, 0.2); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.5); }
  .cap-tag.tag-good { background: rgba(34, 197, 94, 0.2); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.48); }
  .cap-tag.tag-mid { background: rgba(148, 163, 184, 0.16); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.35); }
  .cap-tag.tag-weak { background: rgba(239, 68, 68, 0.18); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.42); }
  .cap-tag.tag-shiny { background: rgba(253, 224, 71, 0.28); color: #fef08a; border: 1px solid rgba(250, 204, 21, 0.75); }

  /* Stat Guide Grid */
  .guide-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 7px;
  }
  .guide-item {
    padding: 7px 9px;
    border-radius: 9px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(148, 163, 184, 0.14);
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .guide-item b {
    font-size: 11px;
    color: #93c5fd;
  }
  .guide-item span {
    font-size: 10.4px;
    color: #cbd5e1;
    line-height: 1.35;
  }
  .guide-tip {
    font-size: 10.6px;
    color: #fcd34d;
    background: rgba(251, 191, 36, 0.08);
    border: 1px solid rgba(251, 191, 36, 0.25);
    border-radius: 8px;
    padding: 6px 9px;
    line-height: 1.35;
  }
  .cmp-sub {
    display: block;
    font-size: 8.8px;
    font-weight: 500;
    color: #64748b;
    text-transform: none;
    letter-spacing: 0;
  }

  /* Export species chips */
  .exp-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 5px;
    margin-top: 2px;
  }
  .exp-chip {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border-radius: 999px;
    background: rgba(59, 130, 246, 0.2);
    border: 1px solid rgba(96, 165, 250, 0.45);
    color: #dbeafe;
    font-size: 11px;
    font-weight: 600;
  }
  .exp-chip button {
    border: none;
    background: transparent;
    color: #93c5fd;
    font-size: 12px;
    font-weight: 800;
    line-height: 1;
    cursor: pointer;
    padding: 0 2px;
  }
  .exp-chip button:hover {
    color: #fca5a5;
  }

  /* Footer status bar */
  .foot {
    padding: 9px 14px;
    font-size: 11.2px;
    font-weight: 500;
    color: #93c5fd;
    background: rgba(8, 12, 23, 0.92);
    border-top: 1px solid rgba(148, 163, 184, 0.14);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`;
