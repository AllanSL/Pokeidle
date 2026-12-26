export const HUD_CSS = `
  :host {
    all: initial;
    position: fixed;
    z-index: 2147483640;
    font-family: 'Segoe UI', system-ui, -apple-system, Roboto, sans-serif;
    font-size: 12px;
    color: #e2e8f0;
    user-select: none;
  }
  * {
    box-sizing: border-box;
  }
  .panel {
    width: 332px;
    background: rgba(13, 19, 33, 0.95);
    backdrop-filter: blur(10px);
    border: 1px solid rgba(96, 165, 250, 0.35);
    border-radius: 12px;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.65);
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }
  .panel.min {
    width: 240px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 8px 10px;
    background: linear-gradient(135deg, rgba(30, 41, 59, 0.95), rgba(15, 23, 42, 0.95));
    border-bottom: 1px solid rgba(148, 163, 184, 0.16);
    cursor: grab;
  }
  .head:active {
    cursor: grabbing;
  }
  .brand {
    display: flex;
    align-items: center;
    gap: 7px;
    font-weight: 700;
    font-size: 12.5px;
    color: #f8fafc;
  }
  .dot {
    width: 9px;
    height: 9px;
    border-radius: 50%;
    background: #22c55e;
    box-shadow: 0 0 8px #22c55e;
    flex-shrink: 0;
  }
  .dot.paused {
    background: #f59e0b;
    box-shadow: 0 0 8px #f59e0b;
  }
  .dot.shiny {
    background: #fde047;
    box-shadow: 0 0 10px #fde047;
  }
  .dot.center {
    background: #38bdf8;
    box-shadow: 0 0 8px #38bdf8;
  }
  .head-btns {
    display: flex;
    gap: 4px;
  }
  .icon-btn {
    border: 1px solid rgba(148, 163, 184, 0.22);
    background: rgba(51, 65, 85, 0.55);
    color: #f1f5f9;
    height: 22px;
    min-width: 22px;
    padding: 0 6px;
    border-radius: 6px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .icon-btn:hover {
    background: rgba(71, 85, 105, 0.85);
  }
  .icon-btn.pause-on {
    background: rgba(245, 158, 11, 0.28);
    border-color: rgba(251, 191, 36, 0.55);
    color: #fef3c7;
  }
  .summary-bar {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 8px;
    padding: 7px 10px;
    background: rgba(30, 41, 59, 0.52);
    border-bottom: 1px solid rgba(148, 163, 184, 0.12);
    font-size: 11px;
  }
  .sum-item {
    display: flex;
    justify-content: space-between;
    gap: 4px;
    overflow: hidden;
  }
  .sum-item.wide {
    grid-column: span 2;
  }
  .sum-lbl {
    color: #94a3b8;
    flex-shrink: 0;
  }
  .sum-val {
    color: #f8fafc;
    font-weight: 600;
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
    grid-column: span 2;
    height: 5px;
    background: rgba(15, 23, 42, 0.85);
    border-radius: 999px;
    overflow: hidden;
    margin-top: 1px;
  }
  .hp-mini-fill {
    height: 100%;
    background: linear-gradient(90deg, #22c55e, #4ade80);
    transition: width 0.25s ease;
  }
  .hp-mini-fill.low {
    background: linear-gradient(90deg, #ef4444, #f97316);
  }

  .panel.min .tabs,
  .panel.min .body {
    display: none;
  }

  .tabs {
    display: grid;
    grid-template-columns: repeat(4, 1fr);
    background: rgba(15, 23, 42, 0.8);
    border-bottom: 1px solid rgba(148, 163, 184, 0.15);
  }
  .tab {
    border: none;
    background: transparent;
    color: #94a3b8;
    padding: 7px 3px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    border-bottom: 2px solid transparent;
    transition: color 0.15s, background 0.15s;
  }
  .tab:hover {
    color: #e2e8f0;
    background: rgba(255, 255, 255, 0.03);
  }
  .tab.active {
    color: #ffffff;
    border-bottom-color: #3b82f6;
    background: rgba(59, 130, 246, 0.14);
  }

  .body {
    padding: 9px 10px;
    max-height: 410px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .pane {
    display: none;
    flex-direction: column;
    gap: 8px;
  }
  .pane.active {
    display: flex;
  }
  .card {
    background: rgba(30, 41, 59, 0.45);
    border: 1px solid rgba(148, 163, 184, 0.14);
    border-radius: 8px;
    padding: 8px;
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .card.highlight {
    border-color: rgba(251, 191, 36, 0.38);
    background: rgba(251, 191, 36, 0.06);
  }
  .card-title {
    font-size: 10.5px;
    font-weight: 700;
    text-transform: uppercase;
    letter-spacing: 0.4px;
    color: #93c5fd;
    display: flex;
    justify-content: space-between;
    align-items: center;
  }
  .card.highlight .card-title {
    color: #fcd34d;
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
    gap: 6px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .field label {
    font-size: 10.5px;
    color: #94a3b8;
  }
  input[type="text"],
  input[type="number"],
  select,
  textarea {
    width: 100%;
    background: rgba(15, 23, 42, 0.85);
    border: 1px solid rgba(148, 163, 184, 0.28);
    color: #f8fafc;
    border-radius: 6px;
    padding: 5px 7px;
    font-size: 11px;
    font-family: inherit;
    user-select: text;
  }
  input:focus,
  select:focus,
  textarea:focus {
    outline: none;
    border-color: #60a5fa;
  }
  textarea {
    min-height: 46px;
    max-height: 110px;
    resize: vertical;
  }
  .tog {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 5px 7px;
    border-radius: 6px;
    background: rgba(15, 23, 42, 0.55);
    border: 1px solid rgba(148, 163, 184, 0.16);
    cursor: pointer;
    font-size: 11px;
  }
  .tog.on {
    background: rgba(34, 197, 94, 0.14);
    border-color: rgba(34, 197, 94, 0.48);
  }
  .tog span.state {
    font-size: 10px;
    font-weight: 700;
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(148, 163, 184, 0.18);
    color: #cbd5e1;
  }
  .tog.on span.state {
    background: rgba(34, 197, 94, 0.28);
    color: #86efac;
  }
  .btn {
    border: 1px solid rgba(148, 163, 184, 0.25);
    background: rgba(51, 65, 85, 0.65);
    color: #f1f5f9;
    border-radius: 6px;
    padding: 6px 8px;
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
    text-align: center;
  }
  .btn:hover {
    background: rgba(71, 85, 105, 0.9);
  }
  .btn.primary {
    background: rgba(37, 99, 235, 0.35);
    border-color: rgba(96, 165, 250, 0.55);
    color: #eff6ff;
  }
  .btn.primary:hover {
    background: rgba(37, 99, 235, 0.52);
  }
  .btn.success {
    background: rgba(16, 185, 129, 0.25);
    border-color: rgba(52, 211, 153, 0.5);
    color: #ecfdf5;
  }
  .btn.warn {
    background: rgba(245, 158, 11, 0.26);
    border-color: rgba(251, 191, 36, 0.6);
    color: #fef3c7;
  }
  .btn.warn:hover {
    background: rgba(245, 158, 11, 0.4);
  }
  .btn.sm {
    padding: 4px 7px;
    font-size: 10.5px;
  }
  .team-list {
    display: flex;
    flex-direction: column;
    gap: 5px;
    max-height: 215px;
    overflow-y: auto;
  }
  .team-item {
    display: flex;
    flex-direction: column;
    gap: 3px;
    padding: 6px 7px;
    border-radius: 7px;
    background: rgba(15, 23, 42, 0.65);
    border: 1px solid rgba(148, 163, 184, 0.16);
    font-size: 11px;
    cursor: pointer;
  }
  .team-item:hover {
    border-color: rgba(96, 165, 250, 0.48);
  }
  .team-item.active {
    border-color: rgba(59, 130, 246, 0.7);
    background: rgba(59, 130, 246, 0.16);
  }
  .team-top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }
  .team-left {
    display: flex;
    align-items: center;
    gap: 5px;
    overflow: hidden;
  }
  .rank-badge {
    font-size: 10px;
    font-weight: 800;
    padding: 1px 6px;
    border-radius: 5px;
    letter-spacing: 0.3px;
    flex-shrink: 0;
  }
  .rank-splus { background: rgba(250, 204, 21, 0.25); color: #fde047; border: 1px solid rgba(250, 204, 21, 0.65); }
  .rank-s { background: rgba(168, 85, 247, 0.25); color: #d8b4fe; border: 1px solid rgba(168, 85, 247, 0.6); }
  .rank-a { background: rgba(34, 197, 94, 0.22); color: #86efac; border: 1px solid rgba(34, 197, 94, 0.55); }
  .rank-b { background: rgba(56, 189, 248, 0.2); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.5); }
  .rank-c { background: rgba(251, 146, 60, 0.2); color: #fdba74; border: 1px solid rgba(251, 146, 60, 0.5); }
  .rank-d { background: rgba(239, 68, 68, 0.22); color: #fca5a5; border: 1px solid rgba(239, 68, 68, 0.55); }
  .rank-mid { background: rgba(148, 163, 184, 0.18); color: #cbd5e1; border: 1px solid rgba(148, 163, 184, 0.35); }
  .team-meta {
    font-size: 10px;
    color: #cbd5e1;
    line-height: 1.3;
  }
  .team-ivs {
    font-size: 9.5px;
    color: #94a3b8;
    font-family: ui-monospace, Consolas, monospace;
  }
  .team-verdict {
    font-size: 9.8px;
    color: #93c5fd;
  }
  .team-box-tip {
    font-size: 9.8px;
    color: #fde047;
    font-weight: 600;
  }
  .team-hp {
    font-size: 10px;
    color: #86efac;
    font-weight: 600;
    flex-shrink: 0;
  }
  .team-hp.low {
    color: #fca5a5;
  }
  .events {
    display: flex;
    flex-direction: column;
    gap: 3px;
    max-height: 95px;
    overflow-y: auto;
    font-size: 10.5px;
    background: rgba(15, 23, 42, 0.65);
    padding: 5px 7px;
    border-radius: 6px;
  }
  .ev {
    color: #cbd5e1;
    line-height: 1.35;
  }
  .ev.ok { color: #86efac; }
  .ev.warn { color: #fcd34d; }
  .ev.shiny { color: #fde047; font-weight: 700; }
  .ev.info { color: #93c5fd; }

  .rec-list {
    display: flex;
    flex-direction: column;
    gap: 4px;
    margin-top: 2px;
  }
  .rec-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 6px;
    border-radius: 6px;
    background: rgba(15, 23, 42, 0.62);
    border: 1px solid rgba(148, 163, 184, 0.14);
    font-size: 10.5px;
  }
  .rec-info {
    display: flex;
    flex-direction: column;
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
    font-size: 9.8px;
  }
  .mult-good { color: #4ade80; font-weight: 700; }
  .mult-bad { color: #f87171; font-weight: 700; }
  .mult-ok { color: #cbd5e1; font-weight: 600; }

  .foot {
    padding: 6px 10px;
    font-size: 10.5px;
    color: #93c5fd;
    background: rgba(15, 23, 42, 0.9);
    border-top: 1px solid rgba(148, 163, 184, 0.14);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
`;
