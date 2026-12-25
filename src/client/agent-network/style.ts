export const AGENT_NETWORK_STYLE_ID = 'dsh-gemini-team/agent-network.css'

export const agentNetworkStyles = String.raw`
.gemini-assistant-display {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  margin: 12px 0;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.gemini-castor-report {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  margin: 12px 0;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.gemini-castor-report-title {
  margin-bottom: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.gemini-actual-context {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  height: 28px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
}
.gemini-actual-context strong {
  color: var(--dsw-alias-label-primary);
  font-weight: 550;
}
.gemini-cache-guard-frame {
  box-sizing: border-box;
  display: flex;
  justify-content: center;
  padding: 6px calc(var(--dsh-composer-side-clearance) + 16px) 10px;
}
.gemini-cache-guard-card {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: var(--dsh-chat-content-width);
  min-width: 0;
  padding: 20px 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-label-primary);
}
.gemini-cache-guard-header {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 0 24px;
}
.gemini-cache-guard-eyebrow {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.gemini-cache-guard-title {
  margin: 0;
  font-size: 16px;
  font-weight: 550;
  line-height: 24px;
  overflow-wrap: anywhere;
}
.gemini-cache-guard-options {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 8px;
  padding: 4px 12px;
}
.gemini-cache-guard-option-row {
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-md);
}
.gemini-cache-guard-option-row:hover,
.gemini-cache-guard-option-row[data-selected="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-cache-guard-option-row[data-selected="true"] {
  border-color: var(--dsw-alias-border-l2);
}
.gemini-cache-guard-option {
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  min-height: 40px;
  padding: 8px 12px 8px 8px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.gemini-cache-guard-option:disabled {
  cursor: default;
  opacity: .6;
}
.gemini-cache-guard-option-number {
  display: grid;
  place-items: center;
  flex: 0 0 20px;
  width: 20px;
  height: 20px;
  margin-top: 2px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
}
.gemini-cache-guard-option-copy {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  min-width: 0;
}
.gemini-cache-guard-option-label {
  font-size: 14px;
  font-weight: 550;
  line-height: 24px;
}
.gemini-cache-guard-option-description {
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  line-height: 22px;
  overflow-wrap: anywhere;
}
.gemini-cache-guard-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  margin-top: 12px;
  padding: 0 19px 0 19px;
}
.gemini-cache-guard-progress {
  flex: none;
  padding: 0 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  font-weight: 500;
  line-height: 24px;
  white-space: nowrap;
}
.gemini-cache-guard-feedback {
  flex: 1;
  min-width: 0;
  min-height: 16px;
  color: var(--dsw-alias-state-error-primary, var(--color-red-500));
  font-size: 11px;
  line-height: 16px;
  text-align: right;
  overflow-wrap: anywhere;
}
.gemini-cache-guard-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
}
.gemini-cache-guard-action {
  box-sizing: border-box;
  flex: none;
  width: auto;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;
}
.gemini-cache-guard-action:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-cache-guard-action:disabled {
  cursor: default;
  opacity: .45;
}
.gemini-cache-guard-action-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
  color: var(--dsw-alias-label-primary-foreground, #fff);
}
.gemini-cache-guard-action-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
  filter: brightness(1.06);
}
@media (width <= 720px) {
  .gemini-cache-guard-frame {
    padding: 6px 12px 10px;
  }
  .gemini-cache-guard-card {
    padding-top: 14px;
  }
  .gemini-cache-guard-header {
    padding: 0 16px;
  }
  .gemini-cache-guard-footer {
    align-items: flex-end;
    padding: 0 12px;
  }
}
.gemini-prompt-view {
  box-sizing: border-box;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  width: min(100%, 980px);
  min-height: 100%;
  margin: 0 auto;
  padding: 20px 24px 28px;
  color: var(--dsw-alias-label-primary);
}
.gemini-prompt-state {
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.gemini-prompt-toolbar,
.gemini-prompt-title,
.gemini-prompt-footer {
  display: flex;
  align-items: center;
}
.gemini-prompt-toolbar {
  justify-content: space-between;
  gap: 12px;
}
.gemini-prompt-title {
  gap: 8px;
  min-width: 0;
}
.gemini-prompt-title strong {
  font-size: 14px;
  font-weight: 600;
}
.gemini-prompt-title span,
.gemini-prompt-count {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.gemini-prompt-title span[data-customized="true"] {
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
}
.gemini-prompt-editor {
  box-sizing: border-box;
  flex: 1;
  width: 100%;
  min-height: 360px;
  resize: vertical;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  outline: none;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: 13px/1.65 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  tab-size: 2;
}
.gemini-prompt-editor:focus {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent);
}
.gemini-prompt-editor:disabled {
  opacity: .65;
}
.gemini-prompt-footer {
  gap: 8px;
  min-height: 30px;
}
.gemini-prompt-actions {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.gemini-prompt-feedback {
  flex: 1;
  min-width: 0;
  min-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.gemini-prompt-feedback[role="alert"] {
  color: var(--dsw-alias-state-error-primary, var(--color-red-500));
}
.gemini-prompt-button {
  box-sizing: border-box;
  flex: none;
  width: auto;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.gemini-prompt-button:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-prompt-button[aria-pressed="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-brand-primary);
}
.gemini-prompt-button:disabled {
  cursor: default;
  opacity: .45;
}
.gemini-prompt-button-primary {
  border-color: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
  color: var(--dsw-alias-label-primary-foreground, #fff);
}
.gemini-prompt-button-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
  filter: brightness(1.06);
}
.gemini-recovery-button {
  display: grid;
  place-items: center;
  flex: none;
  order: -1;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.gemini-recovery-button:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.gemini-recovery-button:disabled {
  cursor: default;
  opacity: .55;
}
.gemini-recovery-spin {
  animation: gemini-session-status-spin 1.2s linear infinite;
}
.gemini-recovery-hint {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.55;
}
.gemini-recovery-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 1.55;
}
.gemini-session-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  box-sizing: border-box;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 550;
  line-height: 1;
  white-space: nowrap;
}
.gemini-session-status-working {
  color: #4f7cff;
  border-color: #4f7cff6b;
  background: #4f7cff12;
}
.gemini-session-status-waiting-user {
  color: #d48a14;
  border-color: #d48a146b;
  background: #d48a1412;
}
.gemini-session-status-idle {
  color: var(--dsw-alias-label-tertiary);
}
.gemini-session-status-spin {
  animation: gemini-session-status-spin 1.2s linear infinite;
}
@keyframes gemini-session-status-spin {
  to { transform: rotate(360deg); }
}
.gemini-ledger-section {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.gemini-ledger-view { box-sizing: border-box; padding: 12px; min-width: 0; }
.gemini-ledger-view .gemini-ledger-panel { margin-top: 0; }
.gemini-ledger-tabs { display: flex; gap: 6px; margin-bottom: 8px; }
.gemini-ledger-tabs button {
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 5px; padding: 3px 8px;
  background: transparent; color: inherit; font: inherit; font-size: 11px; cursor: pointer;
}
.gemini-ledger-tabs button[aria-selected="true"] { background: var(--dsw-alias-bg-layer-2); }
.gemini-ledger-tabs button:disabled { cursor: default; opacity: .7; }
.gemini-ledger-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.gemini-ledger-heading h3 { margin: 0; font-size: 12px; }
.gemini-ledger-heading span { color: var(--dsw-alias-label-secondary); font-size: 10px; }
.gemini-ledger-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 8px; margin-top: 8px; }
.gemini-ledger-card-head { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; }
.gemini-ledger-meta, .gemini-ledger-guidance, .gemini-ledger-empty, .gemini-ledger-missing {
  color: var(--dsw-alias-label-secondary); font-size: 10px; margin-top: 4px;
}
.gemini-ledger-body { margin-top: 6px; font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.gemini-ledger-body > pre, .gemini-ledger-body pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.gemini-ledger-corrections { margin-top: 8px; padding-left: 8px; border-left: 2px solid var(--dsw-alias-border-l2); }
.gemini-ledger-corrections-title, .gemini-ledger-correction-meta { color: var(--dsw-alias-label-secondary); font-size: 10px; }
.gemini-ledger-correction { margin-top: 5px; font-size: 10px; overflow-wrap: anywhere; }
.gemini-ledger-text { margin-top: 8px; font-size: 10px; }
.gemini-ledger-text pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto; }
.gemini-ledger-all { margin-top: 10px; }
.gemini-ledger-all-title { font-size: 11px; font-weight: 600; }

@media (prefers-reduced-motion: reduce) {
  .gemini-session-status-spin {
    animation: none;
  }
}
.gemini-panel {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.gemini-card {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.gemini-panel > .gemini-card {
  flex: 1 1 auto;
  min-height: 0;
}
.gemini-card-unframed {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.gemini-card-unframed.gemini-network-running {
  background: linear-gradient(180deg, color-mix(in srgb, #4f7cff 9%, transparent), transparent 38%);
}
.gemini-card-unframed.gemini-network-waiting {
  background: linear-gradient(180deg, color-mix(in srgb, #8d68d8 8%, transparent), transparent 38%);
}
.gemini-pollux-tasks {
  box-sizing: border-box;
  flex: none;
  max-height: 280px;
  min-width: 0;
  margin: 0;
  padding: 10px 12px 11px;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  line-height: 1.5;
  box-shadow: 0 3px 12px color-mix(in srgb, var(--color-neutral-500) 12%, transparent);
}
.gemini-pollux-tasks-compact {
  max-height: 218px;
  padding: 7px 10px 8px;
}
.gemini-pollux-tasks-anchor {
  position: absolute;
  box-sizing: border-box;
  z-index: 2;
  pointer-events: none;
}
.gemini-pollux-tasks-anchor > * {
  pointer-events: auto;
}
.gemini-pollux-tasks-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 7px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0;
}
.gemini-pollux-tasks-count {
  margin-left: auto;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.gemini-pollux-tasks-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.gemini-pollux-task {
  min-width: 0;
  padding: 6px 9px;
  border-left: 2px solid var(--dsw-alias-border-l1);
  border-radius: 0 5px 5px 0;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 90%, transparent);
  color: var(--dsw-alias-label-secondary);
}
.gemini-pollux-task-active {
  border-left-color: #4f7cff;
  background: color-mix(in srgb, #4f7cff 12%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.gemini-pollux-task-title {
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 650;
  line-height: 1.4;
}
.gemini-pollux-task-note {
  margin-top: 3px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
}
.gemini-pollux-task-active .gemini-pollux-task-title {
  color: #3167e8;
}
.gemini-pollux-task-active .gemini-pollux-task-note {
  color: color-mix(in srgb, var(--dsw-alias-label-primary) 80%, transparent);
}
.gemini-card-unframed .gemini-stage {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  overflow-x: hidden;
  overflow-y: auto;
}
.gemini-card-unframed .gemini-canvas {
  min-width: 0;
}
.gemini-card-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
  margin-bottom: 10px;
}
.gemini-card-title-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-size: 13px;
  font-weight: 650;
}
.gemini-card-sub {
  min-width: 0;
  flex: 1 1 160px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.4;
}
.gemini-model-row,
.gemini-model-list-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.gemini-model-row {
  flex-wrap: wrap;
  margin: -2px 0 10px;
}
.gemini-model-caption,
.gemini-model-list-title > span {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.gemini-model-current,
.gemini-model-list-title > button {
  min-width: 0;
  padding: 3px 7px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.gemini-model-current {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gemini-model-current:disabled,
.gemini-model-option:disabled {
  opacity: .55;
  cursor: default;
}
.gemini-model-current:hover:not(:disabled),
.gemini-model-list-title > button:hover,
.gemini-model-option:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-model-list {
  max-height: 210px;
  margin: -2px 0 10px;
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
.gemini-model-list-title {
  justify-content: space-between;
  margin-bottom: 4px;
}
.gemini-model-option {
  display: block;
  width: 100%;
  padding: 6px 7px;
  overflow: hidden;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.gemini-model-option[data-selected='true'] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f7cff) 10%, transparent);
  color: var(--dsw-alias-brand-primary, #4f7cff);
}
.gemini-model-failure {
  flex-basis: 100%;
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
  line-height: 1.45;
}
.gemini-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.gemini-chip {
  display: inline-flex;
  align-items: center;
  min-height: 22px;
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  white-space: nowrap;
}
.gemini-chip-on {
  color: var(--dsw-alias-state-success-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent);
}
.gemini-chip.gemini-chip-working {
  color: #4f7cff;
  border-color: #4f7cff6b;
  background: #4f7cff12;
}
.gemini-chip.gemini-chip-waiting-user {
  color: #d48a14;
  border-color: #d48a146b;
  background: #d48a1412;
}
.gemini-toggle {
  cursor: pointer;
  font: inherit;
  color: var(--dsw-alias-brand-primary, var(--color-blue-500));
}
.gemini-toggle:hover {
  border-color: var(--dsw-alias-brand-primary, var(--color-blue-500));
}
.gemini-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 12px;
  margin: 0 0 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 10.5px;
}
.gemini-legend > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.gemini-legend i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}
.gemini-legend .gemini-free {
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 18%, transparent);
}
.gemini-legend .gemini-edge {
  width: 14px;
  height: 0;
  border-radius: 0;
  border-top: 2px dashed var(--dsw-alias-label-secondary);
}
.gemini-stage {
  max-height: 560px;
  overflow: auto;
  overscroll-behavior-x: contain;
  overflow-x: hidden;
}
.gemini-stage-all {
  max-height: none;
}
.gemini-canvas {
  position: relative;
  min-height: 140px;
  margin: 0 auto;
}
.gemini-links {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.gemini-link {
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.5px;
  stroke-opacity: .42;
  transition: stroke-opacity .2s ease, filter .2s ease;
}
.gemini-link-live {
  stroke-width: 2px;
  stroke-opacity: .82;
  stroke-dasharray: 4 5;
  animation: gemini-dash 1.1s linear infinite;
}
.gemini-focus .gemini-link {
  stroke-opacity: .1;
}
.gemini-focus .gemini-link-on .gemini-link {
  stroke-opacity: .95;
}
.gemini-node {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 7px 9px;
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2));
  border-top: 2px solid var(--gemini-state-color);
  border-radius: 10px;
  background:
    linear-gradient(118deg,
      color-mix(in srgb, var(--gemini-state-color) 9%, transparent),
      transparent 52%,
      color-mix(in srgb, var(--gemini-state-color) 10%, transparent)),
    color-mix(in srgb, var(--dsw-alias-bg-layer-2) 65%, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 1px 2px color-mix(in srgb, var(--color-neutral-500) 10%, transparent);
  color: var(--dsw-alias-label-primary);
  outline: none;
  cursor: pointer;
  transition: opacity .2s ease, transform .2s ease, border-color .2s ease, box-shadow .2s ease, background .2s ease;
}
.gemini-node:hover, .gemini-node:focus-visible, .gemini-node-hover {
  border-color: color-mix(in srgb, var(--gemini-state-color) 28%, var(--dsw-alias-border-l2));
  border-top-color: var(--gemini-state-color);
  background:
    linear-gradient(118deg,
      color-mix(in srgb, var(--gemini-state-color) 12%, transparent),
      transparent 52%,
      color-mix(in srgb, var(--gemini-state-color) 13%, transparent)),
    color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 2px 10px color-mix(in srgb, var(--color-neutral-500) 18%, transparent);
  transform: translateY(-1px);
}
.gemini-node-compact {
  padding: 5px 7px;
  border-radius: 8px;
}
.gemini-node:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, var(--color-blue-500));
  outline-offset: 1px;
}
.gemini-focus .gemini-node:not(.gemini-node-connected) {
  opacity: .45;
}
.gemini-node-current {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, var(--color-blue-500)) 55%, var(--dsw-alias-border-l2));
  border-top-color: var(--gemini-state-color);
}
.gemini-node-head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}
.gemini-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  font-size: 9px;
  font-weight: 700;
}
.gemini-node-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 650;
  line-height: 1.35;
}
.gemini-self {
  flex: none;
  padding: 0 5px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 9px;
  line-height: 1.6;
}
.gemini-node-metric {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 4px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.gemini-node-billed {
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
}
.gemini-node-ledger {
  margin-left: auto;
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.gemini-bar {
  display: flex;
  height: 6px;
  margin-top: 7px;
  overflow: hidden;
  border-radius: 4px;
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 16%, transparent);
}
.gemini-bar i {
  display: block;
  height: 100%;
  min-width: 1px;
}
.gemini-node-meta {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 6px;
  margin-top: auto;
  padding-top: 5px;
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.gemini-node-meta span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gemini-empty, .gemini-error {
  padding: 18px 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.5;
  text-align: center;
}
.gemini-error {
  color: var(--dsw-alias-state-error-primary, var(--color-red-500));
}
@keyframes gemini-dash {
  to { stroke-dashoffset: -18; }
}
@media (prefers-reduced-motion: reduce) {
  .gemini-link-live {
    animation: none;
  }
  .gemini-node {
    transition: none;
  }
}
`
