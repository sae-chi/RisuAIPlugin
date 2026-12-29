//@name autopilot
//@api 3.0
//@version 1.8.1
//@display-name Autopilot
//@update-url https://raw.githubusercontent.com/sae-chi/RisuAIPlugin/refs/heads/main/Autopilot.js

(async () => {
  'use strict';

  const api = globalThis.Risuai || globalThis.risuai;
  if (!api) {
    console.error('[Autopilot] RisuAI API를 찾을 수 없습니다.');
    return;
  }

  const PLUGIN_NAME = 'Autopilot';
  const DEFAULT_MESSAGE = '*says nothing*';
  const DEFAULT_INSTRUCTIONS = [
    '마지막 캐릭터 응답에 자연스럽게 이어지는 사용자의 다음 메시지를 작성하세요.',
    '사용자의 말과 행동만 작성하고 캐릭터의 말이나 행동을 대신 작성하지 마세요.',
  ].join('\n');
  const STORAGE_KEY = 'risu-autopilot:settings:v1';
  const CHAT_BUTTON_ID = 'risu-autopilot-chat-button';
  const MODE_FIXED = 'fixed';
  const MODE_SEQUENCE = 'sequence';
  const MODE_GENERATED = 'generated';
  const MIN_TURNS = 1;
  const MAX_TURNS = 100;
  const DEFAULT_TURNS = 10;
  const MIN_START_TURN = 1;
  const MAX_START_TURN = 999;
  const DEFAULT_START_TURN = 1;
  const SEQ_DELIMITER_DIVIDER = 'divider';
  const SEQ_DELIMITER_LINE = 'line';
  const SEQ_OVERFLOW_SYNC = 'sync';
  const SEQ_OVERFLOW_REPEAT = 'repeat';
  const SEQ_OVERFLOW_LOOP = 'loop';
  const OOC_POSITION_SUFFIX = 'suffix';
  const OOC_POSITION_PREFIX = 'prefix';
  const MIN_CONTEXT_MESSAGES = 1;
  const MAX_CONTEXT_MESSAGES = 10;
  const DEFAULT_CONTEXT_MESSAGES = 6;
  const COOLDOWN_MS = 800;
  const MAX_RETRIES = 10;
  const RETRY_DELAY_MS = 2000;

  const state = {
    running: false,
    stopRequested: false,
    sessionToken: 0,
    mode: MODE_FIXED,
    targetTurns: DEFAULT_TURNS,
    startTurn: DEFAULT_START_TURN,
    runStartTurn: DEFAULT_START_TURN,
    runTargetTurns: DEFAULT_TURNS,
    retryCount: 0,
    message: DEFAULT_MESSAGE,
    fixedOverrides: '',
    sequenceText: '',
    sequenceDelimiter: SEQ_DELIMITER_DIVIDER,
    sequenceOverflow: SEQ_OVERFLOW_SYNC,
    instructions: DEFAULT_INSTRUCTIONS,
    contextMessageLimit: DEFAULT_CONTEXT_MESSAGES,
    includePersona: false,
    generatedOocEnabled: false,
    generatedOocPosition: OOC_POSITION_SUFFIX,
    generatedOocTemplate: '',
    generatedOocOverrides: '',
    personaContext: null,
    generatedMessage: '',
    currentOutgoingMessage: '',
    currentTurnContext: null,
    completedTurns: 0,
    phase: 'idle',
    status: '자동 진행 모드와 턴 수를 설정해 주세요.',
    error: '',
    activeCharacterIndex: null,
    activeChatIndex: null,
    activeCharacterName: '',
    activeChatName: '',
    generatedReady: false,
    generatedBlockReason: '현재 채팅을 확인하는 중입니다.',
    panelPosition: null,
    showGuide: false,
    chatButtonPart: null,
    eventsBound: false,
  };

  let dragSession = null;
  let settingsSaveTimer = null;

  function normalizeMode(value) {
    if (value === MODE_SEQUENCE) return MODE_SEQUENCE;
    if (value === MODE_GENERATED) return MODE_GENERATED;
    return MODE_FIXED;
  }

  function normalizeSequenceDelimiter(value) {
    return value === SEQ_DELIMITER_LINE ? SEQ_DELIMITER_LINE : SEQ_DELIMITER_DIVIDER;
  }

  function normalizeSequenceOverflow(value) {
    if (value === SEQ_OVERFLOW_REPEAT) return SEQ_OVERFLOW_REPEAT;
    if (value === SEQ_OVERFLOW_LOOP) return SEQ_OVERFLOW_LOOP;
    return SEQ_OVERFLOW_SYNC;
  }

  function normalizeOocPosition(value) {
    return value === OOC_POSITION_PREFIX ? OOC_POSITION_PREFIX : OOC_POSITION_SUFFIX;
  }

  function clampTurnCount(value) {
    const number = Number.parseInt(String(value), 10);
    if (!Number.isFinite(number)) return DEFAULT_TURNS;
    return Math.min(MAX_TURNS, Math.max(MIN_TURNS, number));
  }

  function clampStartTurn(value) {
    const number = Number.parseInt(String(value), 10);
    if (!Number.isFinite(number)) return DEFAULT_START_TURN;
    return Math.min(MAX_START_TURN, Math.max(MIN_START_TURN, number));
  }

  function clampRetryCount(value) {
    const number = Number.parseInt(String(value), 10);
    return Number.isFinite(number) ? Math.min(MAX_RETRIES, Math.max(0, number)) : 0;
  }

  function clampContextMessageCount(value) {
    const number = Number.parseInt(String(value), 10);
    if (!Number.isFinite(number)) return DEFAULT_CONTEXT_MESSAGES;
    return Math.min(MAX_CONTEXT_MESSAGES, Math.max(MIN_CONTEXT_MESSAGES, number));
  }

  function buildTurnContext(stepIndex, startTurn, targetTurns) {
    const safeStart = clampStartTurn(startTurn);
    const safeSteps = Math.max(1, Number.parseInt(String(targetTurns), 10) || 1);
    const safeIndex = Math.max(0, Number.parseInt(String(stepIndex), 10) || 0);
    const turn = safeStart + safeIndex;
    const total = safeStart - 1 + safeSteps;
    return {
      turn,
      total,
      left: Math.max(0, total - turn),
      step: safeIndex + 1,
      steps: safeSteps,
    };
  }

  function resolveTurnTemplate(template, ctx) {
    const source = String(template ?? '');
    if (!source || !ctx) return source;
    const map = {
      turn: String(ctx.turn),
      total: String(ctx.total),
      left: String(ctx.left),
      remaining: String(ctx.left),
      step: String(ctx.step),
      steps: String(ctx.steps),
    };
    return source.replace(/\{(turn|total|left|remaining|step|steps)\}/g, (match, key, offset, full) => {
      const prev = offset > 0 ? full[offset - 1] : '';
      const next = full[offset + match.length] || '';
      if (prev === '{' && next === '}') return match;
      return map[key] ?? match;
    });
  }

  function parseSequenceMessages(rawText, delimiter) {
    const normalized = String(rawText ?? '').replace(/\r\n?/g, '\n');
    if (!normalized.trim()) return [];
    const parts = normalizeSequenceDelimiter(delimiter) === SEQ_DELIMITER_LINE
      ? normalized.split('\n')
      : normalized.split(/^[ \t]*---[ \t]*$/m);
    return parts.map((item) => item.trim()).filter(Boolean);
  }

  function parseTurnSelectorPart(part) {
    const token = String(part || '').trim().toLowerCase();
    if (!token) return null;
    if (token === 'last' || token === '마지막') {
      return { type: 'last', label: '마지막턴' };
    }
    const rangeMatch = token.match(/^(\d+)\s*[-~]\s*(\d+)$/);
    if (rangeMatch) {
      const start = Number.parseInt(rangeMatch[1], 10);
      const end = Number.parseInt(rangeMatch[2], 10);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < 1) return null;
      const min = Math.min(start, end);
      const max = Math.max(start, end);
      return { type: 'range', start: min, end: max, label: `${min}~${max}턴` };
    }
    if (/^\d+$/.test(token)) {
      const turn = Number.parseInt(token, 10);
      if (!Number.isFinite(turn) || turn < 1) return null;
      return { type: 'single', turn, label: `${turn}턴` };
    }
    return null;
  }

  function parseTurnOverrides(rawText) {
    const text = String(rawText ?? '').replace(/\r\n?/g, '\n');
    const rules = [];
    const invalidLines = [];
    if (!text.trim()) return { rules, invalidLines };

    const headerPattern = /^\s*((?:last|마지막|\d+(?:\s*[-~]\s*\d+)?)(?:\s*,\s*(?:last|마지막|\d+(?:\s*[-~]\s*\d+)?))*)\s*(=:|=>|:)\s*(.*)$/i;
    const lines = text.split('\n');
    let currentRule = null;

    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      const match = line.match(headerPattern);
      if (match) {
        const selectors = match[1]
          .split(',')
          .map(parseTurnSelectorPart)
          .filter(Boolean);
        if (selectors.length === 0) {
          invalidLines.push({ lineNumber: index + 1, text: line.trim() });
          currentRule = null;
          continue;
        }
        currentRule = {
          selectors,
          action: match[2] === ':' ? 'append' : 'replace',
          lines: [match[3] || ''],
        };
        rules.push(currentRule);
      } else if (currentRule) {
        currentRule.lines.push(line);
      } else if (line.trim()) {
        invalidLines.push({ lineNumber: index + 1, text: line.trim() });
      }
    }

    const validRules = [];
    for (const rule of rules) {
      const template = rule.lines.join('\n').trim();
      if (!template) continue;
      validRules.push({
        selectors: rule.selectors,
        action: rule.action,
        template,
      });
    }
    return { rules: validRules, invalidLines };
  }

  function matchesTurnSelectors(selectors, ctx) {
    return selectors.some((selector) => {
      if (selector.type === 'last') return ctx.turn === ctx.total;
      if (selector.type === 'single') return ctx.turn === selector.turn;
      if (selector.type === 'range') return ctx.turn >= selector.start && ctx.turn <= selector.end;
      return false;
    });
  }

  function resolveTextWithOverrides(baseTemplate, overridesText, ctx) {
    let result = resolveTurnTemplate(baseTemplate, ctx).trim();
    const { rules } = parseTurnOverrides(overridesText);
    for (const rule of rules) {
      if (!matchesTurnSelectors(rule.selectors, ctx)) continue;
      const ruleText = resolveTurnTemplate(rule.template, ctx).trim();
      if (!ruleText) continue;
      if (rule.action === 'replace') {
        result = ruleText;
      } else {
        result = result ? `${result}\n${ruleText}` : ruleText;
      }
    }
    return result;
  }

  function getEffectiveTurnPlan() {
    const startTurn = clampStartTurn(state.startTurn);
    if (state.mode === MODE_SEQUENCE) {
      const items = parseSequenceMessages(state.sequenceText, state.sequenceDelimiter);
      if (state.sequenceOverflow === SEQ_OVERFLOW_SYNC) {
        const remaining = Math.max(0, items.length - (startTurn - 1));
        const targetTurns = Math.min(MAX_TURNS, remaining);
        return {
          startTurn,
          targetTurns,
          totalTurn: targetTurns > 0 ? startTurn - 1 + targetTurns : items.length,
          sequenceItems: items,
          truncatedByMaxTurns: remaining > MAX_TURNS,
          startOutOfRange: items.length > 0 && startTurn > items.length,
        };
      }
      const targetTurns = clampTurnCount(state.targetTurns);
      return {
        startTurn,
        targetTurns,
        totalTurn: startTurn - 1 + targetTurns,
        sequenceItems: items,
        truncatedByMaxTurns: false,
        startOutOfRange: false,
      };
    }

    const targetTurns = clampTurnCount(state.targetTurns);
    return {
      startTurn,
      targetTurns,
      totalTurn: startTurn - 1 + targetTurns,
      sequenceItems: [],
      truncatedByMaxTurns: false,
      startOutOfRange: false,
    };
  }

  function resolveSequenceItemForTurn(items, turn, overflowMode) {
    if (!Array.isArray(items) || items.length === 0) return '';
    const zeroIndex = Math.max(0, turn - 1);
    if (overflowMode === SEQ_OVERFLOW_LOOP) {
      return items[zeroIndex % items.length] || '';
    }
    if (overflowMode === SEQ_OVERFLOW_REPEAT) {
      return items[Math.min(zeroIndex, items.length - 1)] || '';
    }
    return items[zeroIndex] || '';
  }

  function resolveOutgoingForNonGenerated(ctx, sequenceItems) {
    if (state.mode === MODE_SEQUENCE) {
      const rawItem = resolveSequenceItemForTurn(
        sequenceItems,
        ctx.turn,
        state.sequenceOverflow,
      );
      return resolveTurnTemplate(rawItem, ctx).trim();
    }
    return resolveTextWithOverrides(state.message, state.fixedOverrides, ctx);
  }

  function attachGeneratedOoc(generatedText, ctx) {
    const body = String(generatedText ?? '').trim();
    if (!state.generatedOocEnabled) return body;
    const oocText = resolveTextWithOverrides(
      state.generatedOocTemplate,
      state.generatedOocOverrides,
      ctx,
    );
    if (!oocText) return body;
    if (!body) return oocText;
    return state.generatedOocPosition === OOC_POSITION_PREFIX
      ? `${oocText}\n\n${body}`
      : `${body}\n\n${oocText}`;
  }

  function modeLabel(mode = state.mode) {
    if (mode === MODE_SEQUENCE) return '순차 메시지';
    if (mode === MODE_GENERATED) return 'AI 자동 응답';
    return '고정 메시지';
  }

  function getResumeInfo() {
    if (state.running) return null;
    if (state.phase !== 'stopped' && state.phase !== 'error') return null;
    const remaining = state.runTargetTurns - state.completedTurns;
    if (state.completedTurns <= 0 || remaining <= 0) return null;
    const nextStartTurn = state.runStartTurn + state.completedTurns;
    if (nextStartTurn > MAX_START_TURN) return null;
    return {
      nextStartTurn,
      remainingTurns: Math.min(MAX_TURNS, remaining),
      totalTurn: state.runStartTurn - 1 + state.runTargetTurns,
    };
  }

  function errorMessage(error) {
    if (error instanceof Error && error.message) return error.message;
    if (error && typeof error === 'object' && 'message' in error) {
      return String(error.message);
    }
    return String(error || '알 수 없는 오류');
  }

  function escapeHTML(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function messagesOf(chat) {
    return Array.isArray(chat?.message) ? chat.message : [];
  }

  function isCharacterMessage(message) {
    return message?.role === 'char';
  }

  function containsRisuError(message) {
    return isCharacterMessage(message)
      && /```risuerror(?:\s|$)/i.test(String(message?.data || ''));
  }

  function generationIdOf(message) {
    const generationId = message?.generationInfo?.generationId;
    return generationId == null ? '' : String(generationId);
  }

  function messageIdentity(message, index) {
    const generationId = generationIdOf(message);
    const time = message?.time == null ? '' : String(message.time);
    return `${index}|${generationId}|${time}|${String(message?.data || '')}`;
  }

  function conversationSignature(chat) {
    return JSON.stringify({
      bindedPersona: chat?.bindedPersona ?? '',
      messages: messagesOf(chat).map((message) => [
        message?.role || '',
        String(message?.data || ''),
        message?.time ?? null,
        generationIdOf(message),
        message?.disabled ?? false,
        message?.isComment === true,
      ]),
    });
  }

  function isRelevantConversationMessage(message) {
    return (message?.role === 'user' || message?.role === 'char')
      && message?.isComment !== true
      && message?.disabled !== true;
  }

  function generatedModeSource(chat) {
    const relevant = messagesOf(chat)
      .map((message, index) => ({ message, index }))
      .filter(({ message }) => isRelevantConversationMessage(message));

    const characterMessages = relevant.filter(({ message }) => isCharacterMessage(message));
    if (characterMessages.length === 0) {
      return {
        ok: false,
        reason: '첫 메시지를 제외한 실제 캐릭터 응답이 최소 1개 필요합니다.',
      };
    }

    const latest = relevant.at(-1);
    if (!latest || !isCharacterMessage(latest.message)) {
      return {
        ok: false,
        reason: '마지막 유효 메시지가 캐릭터 응답일 때만 시작할 수 있습니다.',
      };
    }
    if (containsRisuError(latest.message)) {
      return {
        ok: false,
        reason: '마지막 캐릭터 메시지가 RisuAI 오류 응답입니다.',
      };
    }
    if (!String(latest.message?.data || '').trim()) {
      return {
        ok: false,
        reason: '마지막 캐릭터 응답이 비어 있습니다.',
      };
    }

    return {
      ok: true,
      message: latest.message,
      index: latest.index,
      identity: messageIdentity(latest.message, latest.index),
    };
  }

  function updateGeneratedEligibility(chat) {
    const source = generatedModeSource(chat);
    state.generatedReady = source.ok === true;
    state.generatedBlockReason = source.ok ? '' : source.reason;
    return source;
  }

  function snapshotChat(chat) {
    const messages = messagesOf(chat);
    return {
      length: messages.length,
      generationIds: new Set(messages.map(generationIdOf).filter(Boolean)),
      risuErrorIdentities: new Set(
        messages
          .map((message, index) => ({ message, index }))
          .filter(({ message }) => containsRisuError(message))
          .map(({ message, index }) => messageIdentity(message, index)),
      ),
    };
  }

  function findNewRisuError(before, afterChat) {
    const afterMessages = messagesOf(afterChat);
    for (let index = 0; index < afterMessages.length; index += 1) {
      const message = afterMessages[index];
      if (!containsRisuError(message)) continue;
      const identity = messageIdentity(message, index);
      if (!before.risuErrorIdentities.has(identity)) return message;
    }
    return null;
  }

  function findNewCharacterMessages(before, afterChat, startedAt) {
    const afterMessages = messagesOf(afterChat);
    return afterMessages.filter((message, index) => {
      if (!isCharacterMessage(message)) return false;

      const generationId = generationIdOf(message);
      if (generationId && !before.generationIds.has(generationId)) return true;

      const messageTime = Number(message?.time || 0);
      if (index >= before.length && messageTime >= startedAt - 2000) return true;

      return false;
    });
  }

  function syncFormStateFromDOM() {
    const retryInput = document.getElementById('autopilot-retries');
    if (retryInput) state.retryCount = clampRetryCount(retryInput.value);
    const turnInput = document.getElementById('autopilot-turns');
    const startTurnInput = document.getElementById('autopilot-start-turn');
    const messageInput = document.getElementById('autopilot-message');
    const fixedOverridesInput = document.getElementById('autopilot-fixed-overrides');
    const sequenceTextInput = document.getElementById('autopilot-sequence-text');
    const sequenceDelimiterInput = document.getElementById('autopilot-sequence-delimiter');
    const sequenceOverflowInput = document.getElementById('autopilot-sequence-overflow');
    const instructionsInput = document.getElementById('autopilot-instructions');
    const contextMessagesInput = document.getElementById('autopilot-context-messages');
    const includePersonaInput = document.getElementById('autopilot-include-persona');
    const generatedOocEnabledInput = document.getElementById('autopilot-generated-ooc-enabled');
    const generatedOocPositionInput = document.getElementById('autopilot-generated-ooc-position');
    const generatedOocTemplateInput = document.getElementById('autopilot-generated-ooc-template');
    const generatedOocOverridesInput = document.getElementById('autopilot-generated-ooc-overrides');

    if (turnInput && !turnInput.disabled) {
      state.targetTurns = clampTurnCount(turnInput.value);
    }
    if (startTurnInput) {
      state.startTurn = clampStartTurn(startTurnInput.value);
    }
    if (messageInput) state.message = String(messageInput.value ?? state.message);
    if (fixedOverridesInput) {
      state.fixedOverrides = String(fixedOverridesInput.value ?? state.fixedOverrides);
    }
    if (sequenceTextInput) {
      state.sequenceText = String(sequenceTextInput.value ?? state.sequenceText);
    }
    if (sequenceDelimiterInput) {
      state.sequenceDelimiter = normalizeSequenceDelimiter(sequenceDelimiterInput.value);
    }
    if (sequenceOverflowInput) {
      state.sequenceOverflow = normalizeSequenceOverflow(sequenceOverflowInput.value);
    }
    if (instructionsInput) {
      state.instructions = String(instructionsInput.value ?? state.instructions);
    }
    if (contextMessagesInput) {
      state.contextMessageLimit = clampContextMessageCount(contextMessagesInput.value);
    }
    if (includePersonaInput) {
      state.includePersona = includePersonaInput.checked === true;
    }
    if (generatedOocEnabledInput) {
      state.generatedOocEnabled = generatedOocEnabledInput.checked === true;
    }
    if (generatedOocPositionInput) {
      state.generatedOocPosition = normalizeOocPosition(generatedOocPositionInput.value);
    }
    if (generatedOocTemplateInput) {
      state.generatedOocTemplate = String(
        generatedOocTemplateInput.value ?? state.generatedOocTemplate,
      );
    }
    if (generatedOocOverridesInput) {
      state.generatedOocOverrides = String(
        generatedOocOverridesInput.value ?? state.generatedOocOverrides,
      );
    }
  }

  async function loadSettings() {
    try {
      const raw = await api.pluginStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      state.targetTurns = clampTurnCount(parsed?.turns);
      state.startTurn = clampStartTurn(parsed?.startTurn);
      state.retryCount = clampRetryCount(parsed?.retries);
      state.contextMessageLimit = clampContextMessageCount(parsed?.contextMessages);
      state.mode = normalizeMode(parsed?.mode);
      if (typeof parsed?.fixedOverrides === 'string') {
        state.fixedOverrides = parsed.fixedOverrides;
      }
      if (typeof parsed?.message === 'string' && (parsed.message.trim() || state.fixedOverrides.trim())) {
        state.message = parsed.message;
      }
      if (typeof parsed?.sequenceText === 'string') {
        state.sequenceText = parsed.sequenceText;
      }
      state.sequenceDelimiter = normalizeSequenceDelimiter(parsed?.sequenceDelimiter);
      state.sequenceOverflow = normalizeSequenceOverflow(parsed?.sequenceOverflow);
      if (typeof parsed?.instructions === 'string') {
        state.instructions = parsed.instructions;
      }
      state.includePersona = parsed?.includePersona === true;
      state.generatedOocEnabled = parsed?.generatedOocEnabled === true;
      state.generatedOocPosition = normalizeOocPosition(parsed?.generatedOocPosition);
      if (typeof parsed?.generatedOocTemplate === 'string') {
        state.generatedOocTemplate = parsed.generatedOocTemplate;
      }
      if (typeof parsed?.generatedOocOverrides === 'string') {
        state.generatedOocOverrides = parsed.generatedOocOverrides;
      }
    } catch (error) {
      console.warn('[Autopilot] 설정을 불러오지 못했습니다.', error);
    }
  }

  async function saveSettings() {
    try {
      await api.pluginStorage.setItem(STORAGE_KEY, JSON.stringify({
        turns: state.targetTurns,
        startTurn: state.startTurn,
        retries: state.retryCount,
        mode: state.mode,
        message: state.message,
        fixedOverrides: state.fixedOverrides,
        sequenceText: state.sequenceText,
        sequenceDelimiter: state.sequenceDelimiter,
        sequenceOverflow: state.sequenceOverflow,
        instructions: state.instructions,
        contextMessages: state.contextMessageLimit,
        includePersona: state.includePersona,
        generatedOocEnabled: state.generatedOocEnabled,
        generatedOocPosition: state.generatedOocPosition,
        generatedOocTemplate: state.generatedOocTemplate,
        generatedOocOverrides: state.generatedOocOverrides,
      }));
    } catch (error) {
      console.warn('[Autopilot] 설정을 저장하지 못했습니다.', error);
    }
  }

  function scheduleSettingsSave(shouldSync = true) {
    if (shouldSync) syncFormStateFromDOM();
    if (settingsSaveTimer !== null) clearTimeout(settingsSaveTimer);
    settingsSaveTimer = setTimeout(() => {
      settingsSaveTimer = null;
      void saveSettings();
    }, 300);
  }

  async function flushSettingsSave() {
    syncFormStateFromDOM();
    if (settingsSaveTimer !== null) {
      clearTimeout(settingsSaveTimer);
      settingsSaveTimer = null;
    }
    await saveSettings();
  }

  async function closeUI() {
    await flushSettingsSave();
    state.showGuide = false;
    await api.hideContainer();
  }

  function installStyle() {
    if (document.getElementById('risu-autopilot-style')) return;
    const style = document.createElement('style');
    style.id = 'risu-autopilot-style';
    style.textContent = `
      :root {
        font-family: Inter, Pretendard, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background-color: transparent !important;
      }
      * {
        box-sizing: border-box;
        scrollbar-width: thin;
        scrollbar-color: #8064d6 rgba(255, 255, 255, .045);
      }
      *::-webkit-scrollbar { width: 10px; height: 10px; }
      *::-webkit-scrollbar-track {
        border-radius: 999px;
        background: rgba(255, 255, 255, .035);
      }
      *::-webkit-scrollbar-thumb {
        min-height: 34px;
        border: 2px solid transparent;
        border-radius: 999px;
        background: linear-gradient(180deg, #9678f0, #6650b9) padding-box;
      }
      *::-webkit-scrollbar-thumb:hover {
        background: linear-gradient(180deg, #aa91ff, #7960d4) padding-box;
      }
      *::-webkit-scrollbar-corner { background: transparent; }
      html, body {
        width: 100%;
        min-height: 100%;
        margin: 0;
        background: transparent !important;
      }
      body {
        min-height: 100vh;
        color: #f6f2ff;
        background: transparent !important;
      }
      button, input, textarea, select { font: inherit; }
      button { cursor: pointer; }
      .app {
        min-height: 100vh;
        display: grid;
        place-items: center;
        padding: 28px 18px;
        background: transparent;
      }
      .panel {
        position: fixed;
        top: 50%;
        left: 50%;
        display: flex;
        flex-direction: column;
        width: min(560px, 100%);
        max-height: calc(100vh - 32px);
        padding-bottom: 14px;
        border: 1px solid rgba(255, 255, 255, .12);
        border-radius: 24px;
        overflow: hidden;
        background: #181426;
        box-shadow: 0 24px 80px rgba(0, 0, 0, .42);
        transform: translate(-50%, -50%);
      }
      .header {
        flex: 0 0 auto;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 18px;
        padding: 22px 24px 16px;
        cursor: grab;
        touch-action: none;
        user-select: none;
      }
      .panel.dragging .header { cursor: grabbing; }
      .eyebrow {
        margin: 0 0 5px;
        color: #bdaaff;
        font-size: 12px;
        font-weight: 800;
        letter-spacing: .11em;
        text-transform: uppercase;
      }
      h1 { margin: 0; font-size: 24px; letter-spacing: -.03em; }
      .header-actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 0 0 auto;
      }
      .icon-button {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        width: 38px;
        height: 38px;
        border: 1px solid rgba(255, 255, 255, .12);
        border-radius: 12px;
        color: #eee8ff;
        background: rgba(255, 255, 255, .06);
        font-size: 16px;
        font-weight: 800;
      }
      .icon-button:hover {
        border-color: rgba(255, 255, 255, .24);
        background: rgba(255, 255, 255, .11);
      }
      .icon-button.active {
        border-color: rgba(180, 158, 255, .48);
        color: #fff;
        background: rgba(140, 104, 255, .28);
        box-shadow: 0 0 0 3px rgba(157, 124, 255, .14);
      }
      .guide {
        display: grid;
        gap: 12px;
      }
      .guide-intro {
        margin: 0 0 4px;
        color: #c8c0da;
        font-size: 13px;
        line-height: 1.55;
      }
      .guide-card {
        padding: 14px 15px;
        border: 1px solid rgba(255, 255, 255, .09);
        border-radius: 16px;
        background: rgba(255, 255, 255, .04);
      }
      .guide-card h2 {
        margin: 0 0 8px;
        color: #e4dcff;
        font-size: 14px;
        font-weight: 850;
      }
      .guide-list {
        margin: 0;
        padding-left: 18px;
        color: #d6cfe8;
        font-size: 13px;
        line-height: 1.6;
      }
      .guide-list li + li { margin-top: 4px; }
      .guide-list strong { color: #f6f2ff; }
      .guide-example {
        margin: 10px 0 0;
        padding: 10px 12px;
        border: 1px solid rgba(157, 124, 255, .18);
        border-radius: 12px;
        color: #e6deff;
        background: rgba(7, 6, 12, .5);
        font-family: "SFMono-Regular", Consolas, monospace;
        font-size: 12px;
        line-height: 1.55;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .guide-tip {
        margin: 8px 0 0;
        color: #a9a0be;
        font-size: 12px;
        line-height: 1.5;
      }
      .content {
        flex: 1 1 auto;
        min-height: 0;
        margin-right: 6px;
        padding: 8px 18px 14px 24px;
        overflow-y: auto;
      }
      .context {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
        margin-bottom: 16px;
      }
      .context-card, .message-card, .status-card, .availability {
        border: 1px solid rgba(255, 255, 255, .09);
        border-radius: 16px;
        background: rgba(255, 255, 255, .045);
      }
      .context-card { min-width: 0; padding: 12px 14px; }
      .label {
        display: block;
        margin-bottom: 5px;
        color: #aaa1bc;
        font-size: 12px;
        font-weight: 700;
      }
      .context-value {
        display: block;
        overflow: hidden;
        color: #f6f2ff;
        font-size: 14px;
        font-weight: 700;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tabs {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        margin-bottom: 18px;
        padding: 5px;
        border: 1px solid rgba(255, 255, 255, .09);
        border-radius: 15px;
        background: rgba(7, 6, 12, .38);
      }
      .tab {
        min-height: 42px;
        padding: 0 8px;
        border: 0;
        border-radius: 11px;
        color: #9f97b1;
        background: transparent;
        font-size: 13px;
        font-weight: 800;
      }
      .tab.active {
        color: #f7f3ff;
        background: rgba(140, 104, 255, .2);
        box-shadow: inset 0 0 0 1px rgba(180, 158, 255, .15);
      }
      .phase-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 14px;
      }
      .phase-badge, .mode-badge {
        display: inline-flex;
        align-items: center;
        gap: 7px;
        padding: 6px 10px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 800;
      }
      .phase-badge { color: #d9ceff; background: rgba(140, 104, 255, .14); }
      .mode-badge { color: #b9e9ed; background: rgba(80, 206, 216, .11); }
      .dot {
        width: 7px;
        height: 7px;
        border-radius: 50%;
        background: #9c7cff;
        box-shadow: 0 0 0 4px rgba(156, 124, 255, .12);
      }
      .running .dot { animation: pulse 1.15s ease-in-out infinite; }
      @keyframes pulse { 50% { opacity: .35; transform: scale(.72); } }
      .message-card { margin-bottom: 18px; padding: 14px 16px; }
      code {
        color: #d8ccff;
        font-family: "SFMono-Regular", Consolas, monospace;
        font-size: 14px;
      }
      .message-card code {
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .field { margin-bottom: 16px; }
      .field-row {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 10px;
      }
      .field label {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin-bottom: 8px;
        font-weight: 800;
      }
      .hint { color: #938aa6; font-size: 12px; font-weight: 500; }
      input[type="number"], textarea, select {
        width: 100%;
        border: 1px solid rgba(255, 255, 255, .13);
        border-radius: 14px;
        outline: none;
        color: #fff;
        background: rgba(7, 6, 12, .5);
      }
      input[type="number"], select { height: 48px; padding: 0 14px; }
      select option { background: #181426; color: #f6f2ff; }
      input:disabled, textarea:disabled, select:disabled {
        opacity: .56;
        cursor: not-allowed;
      }
      textarea {
        min-height: 104px;
        padding: 13px 15px;
        line-height: 1.5;
        resize: vertical;
      }
      #autopilot-instructions { min-height: 150px; }
      #autopilot-sequence-text { min-height: 160px; }
      #autopilot-fixed-overrides, #autopilot-generated-ooc-overrides { min-height: 92px; }
      input[type="number"]:focus, textarea:focus, select:focus {
        border-color: #9d7cff;
        box-shadow: 0 0 0 3px rgba(157, 124, 255, .14);
      }
      .token-bar {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 6px;
        margin-top: 8px;
      }
      .token-bar-label {
        color: #938aa6;
        font-size: 11px;
        font-weight: 700;
      }
      .token-chip {
        padding: 4px 8px;
        border: 1px solid rgba(157, 124, 255, .28);
        border-radius: 8px;
        color: #d8ccff;
        background: rgba(140, 104, 255, .12);
        font-family: "SFMono-Regular", Consolas, monospace;
        font-size: 12px;
        font-weight: 700;
      }
      .token-chip:hover {
        border-color: rgba(180, 158, 255, .5);
        background: rgba(140, 104, 255, .24);
      }
      .turn-summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        margin: -6px 0 16px;
        padding: 10px 13px;
        border: 1px solid rgba(157, 124, 255, .16);
        border-radius: 13px;
        color: #d7cef0;
        background: rgba(140, 104, 255, .07);
        font-size: 12px;
        line-height: 1.45;
      }
      .mini-button {
        flex: 0 0 auto;
        padding: 5px 10px;
        border: 1px solid rgba(255, 255, 255, .14);
        border-radius: 9px;
        color: #efe9ff;
        background: rgba(255, 255, 255, .07);
        font-size: 12px;
        font-weight: 750;
      }
      .mini-button:hover { background: rgba(255, 255, 255, .13); }
      .preview-box {
        margin: 0 0 16px;
        padding: 12px 14px;
        border: 1px solid rgba(255, 255, 255, .09);
        border-radius: 15px;
        background: rgba(255, 255, 255, .035);
        font-size: 12px;
        line-height: 1.5;
      }
      .preview-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        margin-bottom: 8px;
        color: #bfb5d6;
        font-weight: 800;
      }
      .preview-list { display: grid; gap: 6px; }
      .preview-item {
        display: grid;
        gap: 2px;
        padding: 7px 10px;
        border-radius: 10px;
        background: rgba(7, 6, 12, .42);
      }
      .preview-turn {
        color: #b7a2ff;
        font-size: 11px;
        font-weight: 800;
      }
      .preview-body {
        color: #ece6fb;
        font-family: "SFMono-Regular", Consolas, monospace;
        font-size: 12px;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      }
      .preview-warn {
        margin-top: 8px;
        padding: 8px 10px;
        border: 1px solid rgba(255, 190, 88, .26);
        border-radius: 10px;
        color: #ffe7bd;
        background: rgba(132, 84, 22, .18);
      }
      .ooc-fields.inactive { opacity: .52; }
      .resume-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin: 0 0 16px;
        padding: 12px 14px;
        border: 1px solid rgba(80, 206, 216, .24);
        border-radius: 15px;
        color: #d6f7f9;
        background: rgba(30, 112, 119, .16);
        font-size: 13px;
        line-height: 1.45;
      }
      .settings-fold {
        margin: 0 0 16px;
        overflow: hidden;
        border: 1px solid rgba(255, 255, 255, .1);
        border-radius: 16px;
        background: rgba(255, 255, 255, .035);
      }
      .settings-fold summary {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        min-height: 62px;
        padding: 12px 14px;
        color: #f2edff;
        cursor: pointer;
        list-style: none;
        user-select: none;
      }
      .settings-fold summary::-webkit-details-marker { display: none; }
      .settings-fold summary:hover { background: rgba(157, 124, 255, .07); }
      .settings-fold summary:focus-visible {
        outline: 2px solid #9d7cff;
        outline-offset: -2px;
      }
      .settings-fold[open] summary {
        border-bottom: 1px solid rgba(255, 255, 255, .08);
        background: rgba(157, 124, 255, .055);
      }
      .settings-fold-copy { display: grid; gap: 3px; min-width: 0; }
      .settings-fold-title { font-size: 14px; font-weight: 850; }
      .settings-fold-description {
        overflow: hidden;
        color: #9f97b1;
        font-size: 12px;
        font-weight: 500;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .settings-fold-chevron {
        flex: 0 0 auto;
        color: #bdaaff;
        font-size: 20px;
        line-height: 1;
        transition: transform .18s ease;
      }
      .settings-fold[open] .settings-fold-chevron { transform: rotate(180deg); }
      .settings-fold-body { padding: 16px 14px 0; }
      .option-card {
        display: flex;
        align-items: flex-start;
        gap: 11px;
        margin: 0 0 16px;
        padding: 13px 14px;
        border: 1px solid rgba(255, 255, 255, .1);
        border-radius: 15px;
        background: rgba(255, 255, 255, .035);
        cursor: pointer;
      }
      .option-card input {
        flex: 0 0 auto;
        width: 18px;
        height: 18px;
        margin: 2px 0 0;
        accent-color: #8f6cff;
      }
      .option-copy { display: grid; gap: 3px; }
      .option-title { color: #f2edff; font-size: 14px; font-weight: 800; }
      .option-description { color: #9f97b1; font-size: 12px; font-weight: 500; line-height: 1.45; }
      .availability {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        margin-bottom: 16px;
        padding: 12px 14px;
        color: #c9c2d7;
        font-size: 13px;
        line-height: 1.5;
      }
      .availability.good {
        border-color: rgba(80, 206, 216, .2);
        color: #d2f6f8;
        background: rgba(30, 112, 119, .14);
      }
      .availability.blocked {
        border-color: rgba(255, 190, 88, .22);
        color: #ffe7bd;
        background: rgba(132, 84, 22, .17);
      }
      .availability-icon { flex: 0 0 auto; font-weight: 900; }
      .notice {
        margin: 0 0 18px;
        color: #aaa1bc;
        font-size: 13px;
        line-height: 1.55;
      }
      .status-card { margin-bottom: 18px; padding: 16px; }
      .status-line {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 16px;
        margin-bottom: 12px;
      }
      .status-text { color: #ddd6eb; font-size: 14px; line-height: 1.45; }
      .counter { color: #cdbfff; font-size: 14px; font-weight: 900; white-space: nowrap; }
      .progress {
        width: 100%;
        height: 9px;
        border-radius: 999px;
        overflow: hidden;
        background: rgba(255, 255, 255, .08);
      }
      .progress > span {
        display: block;
        width: var(--progress);
        height: 100%;
        border-radius: inherit;
        background: linear-gradient(90deg, #8c68ff, #50ced8);
        transition: width .25s ease;
      }
      .error-box {
        margin: 0 0 18px;
        padding: 13px 14px;
        border: 1px solid rgba(255, 102, 129, .28);
        border-radius: 14px;
        color: #ffd6dd;
        background: rgba(147, 35, 60, .18);
        font-size: 13px;
        line-height: 1.5;
        white-space: pre-wrap;
      }
      .actions { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
      .button {
        min-height: 48px;
        padding: 0 16px;
        border: 0;
        border-radius: 14px;
        font-weight: 850;
      }
      .button.primary {
        color: #fff;
        background: linear-gradient(135deg, #8f6cff, #6651d8);
        box-shadow: 0 9px 25px rgba(104, 77, 216, .28);
      }
      .button.secondary {
        border: 1px solid rgba(255, 255, 255, .11);
        color: #ddd6eb;
        background: rgba(255, 255, 255, .055);
      }
      .button.danger {
        border: 1px solid rgba(255, 104, 132, .25);
        color: #ffdce2;
        background: rgba(146, 39, 61, .24);
      }
      .button:disabled { cursor: not-allowed; opacity: .48; }
      @media (max-width: 520px) {
        .app { padding: 0; place-items: stretch; }
        .panel {
          position: relative;
          top: auto;
          left: auto;
          max-height: none;
          min-height: 100vh;
          padding-bottom: 0;
          border-radius: 0;
          transform: none;
        }
        .header { padding: 20px 18px 14px; cursor: default; }
        .content { margin-right: 0; padding: 8px 18px 24px; overflow-y: visible; }
        .context, .field-row { grid-template-columns: 1fr; }
        .resume-banner, .turn-summary { flex-direction: column; align-items: flex-start; }
      }
    `;
    document.head.appendChild(style);
  }

  function phaseLabel() {
    switch (state.phase) {
      case 'permission': return '권한 확인 중';
      case 'generating': return '사용자 응답 생성 중';
      case 'sending': return '응답 및 후처리 대기 중';
      case 'retrying': return '오류 재시도 대기 중';
      case 'cooldown': return '다음 턴 준비 중';
      case 'stopping': return '중지 대기 중';
      case 'completed': return '완료';
      case 'stopped': return '중지됨';
      case 'error': return '오류로 중단됨';
      default: return '준비';
    }
  }

  function clampPanelPosition(panel, left, top) {
    const margin = 8;
    const maxLeft = Math.max(margin, window.innerWidth - panel.offsetWidth - margin);
    const maxTop = Math.max(margin, window.innerHeight - panel.offsetHeight - margin);
    return {
      left: Math.min(maxLeft, Math.max(margin, left)),
      top: Math.min(maxTop, Math.max(margin, top)),
    };
  }

  function applyPanelPosition() {
    if (!state.panelPosition || window.innerWidth <= 520) return;
    const panel = document.querySelector('.panel');
    if (!panel) return;
    const position = clampPanelPosition(
      panel,
      state.panelPosition.left,
      state.panelPosition.top,
    );
    state.panelPosition = position;
    panel.style.left = `${position.left}px`;
    panel.style.top = `${position.top}px`;
    panel.style.transform = 'none';
  }

  function startPanelDrag(event) {
    if (event.button !== 0 || window.innerWidth <= 520) return;
    const header = event.target.closest('.header');
    if (!header || event.target.closest('button, input, textarea, a')) return;
    const panel = header.closest('.panel');
    if (!panel) return;

    const rect = panel.getBoundingClientRect();
    state.panelPosition = { left: rect.left, top: rect.top };
    dragSession = {
      pointerId: event.pointerId,
      offsetX: event.clientX - rect.left,
      offsetY: event.clientY - rect.top,
    };
    panel.classList.add('dragging');
    try { header.setPointerCapture(event.pointerId); } catch (error) {}
    event.preventDefault();
  }

  function movePanel(event) {
    if (!dragSession || event.pointerId !== dragSession.pointerId) return;
    const panel = document.querySelector('.panel');
    if (!panel) return;
    state.panelPosition = clampPanelPosition(
      panel,
      event.clientX - dragSession.offsetX,
      event.clientY - dragSession.offsetY,
    );
    applyPanelPosition();
  }

  function stopPanelDrag(event) {
    if (!dragSession || event.pointerId !== dragSession.pointerId) return;
    dragSession = null;
    document.querySelector('.panel')?.classList.remove('dragging');
  }

  function truncatePreview(text, maxLength = 160) {
    const value = String(text ?? '');
    if (value.length <= maxLength) return value;
    return `${value.slice(0, maxLength)}…`;
  }

  function renderTokenBar(targetId) {
    return `
      <div class="token-bar">
        <span class="token-bar-label">치환 변수:</span>
        <button class="token-chip" type="button" data-action="insert-token" data-target="${targetId}" data-token="{turn}">{turn}</button>
        <button class="token-chip" type="button" data-action="insert-token" data-target="${targetId}" data-token="{total}">{total}</button>
        <button class="token-chip" type="button" data-action="insert-token" data-target="${targetId}" data-token="{left}">{left}</button>
        <span class="hint">CBS({{...}})는 그대로 유지</span>
      </div>
    `;
  }

  function buildSampleSteps(targetTurns) {
    if (targetTurns <= 0) return [];
    if (targetTurns === 1) return [0];
    if (targetTurns === 2) return [0, 1];
    return [0, 1, targetTurns - 1];
  }

  function buildTurnSummaryHTML(plan) {
    const startTurn = plan.startTurn;
    const resetButton = startTurn > DEFAULT_START_TURN
      ? '<button class="mini-button" type="button" data-action="reset-start-turn">1턴으로 초기화</button>'
      : '';
    if (plan.targetTurns <= 0) {
      return `
        <span>실행할 턴이 없습니다. 순차 메시지 또는 시작 턴 번호를 확인해 주세요.</span>
        ${resetButton}
      `;
    }
    const endTurn = plan.totalTurn;
    const rangeCopy = startTurn === endTurn
      ? `진행 범위: ${startTurn}턴 (총 1턴 실행 · {turn}=${startTurn}, {total}=${endTurn})`
      : `진행 범위: ${startTurn}~${endTurn}턴 (총 ${plan.targetTurns}턴 실행 · {turn}=${startTurn}..${endTurn}, {total}=${endTurn})`;
    return `
      <span>${escapeHTML(rangeCopy)}</span>
      ${resetButton}
    `;
  }

  function buildFixedPreviewHTML(plan) {
    const parsedOverrides = parseTurnOverrides(state.fixedOverrides);
    const steps = buildSampleSteps(plan.targetTurns);
    const itemsHTML = steps.map((stepIndex) => {
      const ctx = buildTurnContext(stepIndex, plan.startTurn, plan.targetTurns);
      const resolved = resolveTextWithOverrides(state.message, state.fixedOverrides, ctx);
      return `
        <div class="preview-item">
          <span class="preview-turn">${ctx.turn}/${ctx.total}턴${ctx.left === 0 ? ' (마지막)' : ''}</span>
          <span class="preview-body">${escapeHTML(truncatePreview(resolved || '(비어 있음)'))}</span>
        </div>
      `;
    }).join('');
    const warnings = [];
    if (parsedOverrides.invalidLines.length > 0) {
      const first = parsedOverrides.invalidLines[0];
      warnings.push(`별도 지시 ${first.lineNumber}번째 줄 형식 오류: "${first.text}"`);
    }
    return `
      <div class="preview-head">
        <span>전송 미리보기</span>
        <span class="hint">별도 지시 ${parsedOverrides.rules.length}개</span>
      </div>
      <div class="preview-list">${itemsHTML}</div>
      ${warnings.length ? `<div class="preview-warn">${escapeHTML(warnings.join('\n'))}</div>` : ''}
    `;
  }

  function buildSequencePreviewHTML(plan) {
    const count = plan.sequenceItems.length;
    const steps = buildSampleSteps(plan.targetTurns);
    const itemsHTML = steps.map((stepIndex) => {
      const ctx = buildTurnContext(stepIndex, plan.startTurn, plan.targetTurns);
      const resolved = resolveOutgoingForNonGenerated(ctx, plan.sequenceItems);
      return `
        <div class="preview-item">
          <span class="preview-turn">${ctx.turn}/${ctx.total}턴${ctx.left === 0 ? ' (마지막)' : ''}</span>
          <span class="preview-body">${escapeHTML(truncatePreview(resolved || '(비어 있음)'))}</span>
        </div>
      `;
    }).join('');
    const warnings = [];
    if (count === 0) {
      warnings.push('인식된 순차 메시지가 없습니다. 턴별 메시지를 입력해 주세요.');
    } else if (plan.startOutOfRange) {
      warnings.push(`시작 턴 번호(${plan.startTurn})가 등록된 메시지 수(${count}개)보다 큽니다.`);
    } else if (plan.truncatedByMaxTurns) {
      warnings.push(`1회 실행은 최대 ${MAX_TURNS}턴까지 지원됩니다. 이후에는 시작 턴 번호를 ${plan.startTurn + MAX_TURNS}로 이어서 실행할 수 있습니다.`);
    }
    return `
      <div class="preview-head">
        <span>순차 메시지 미리보기</span>
        <span class="hint">인식된 메시지 ${count}개</span>
      </div>
      ${itemsHTML ? `<div class="preview-list">${itemsHTML}</div>` : ''}
      ${warnings.length ? `<div class="preview-warn">${escapeHTML(warnings.join('\n'))}</div>` : ''}
    `;
  }

  function buildOocPreviewHTML(plan) {
    const parsedOverrides = parseTurnOverrides(state.generatedOocOverrides);
    const warnings = [];
    if (parsedOverrides.invalidLines.length > 0) {
      const first = parsedOverrides.invalidLines[0];
      warnings.push(`별도 OOC ${first.lineNumber}번째 줄 형식 오류: "${first.text}"`);
    }
    if (!state.generatedOocEnabled) {
      return `
        <div class="preview-head">
          <span>턴별 OOC 미리보기</span>
          <span class="hint">비활성화됨</span>
        </div>
        <span class="hint">체크박스를 켜면 보조모델이 만든 메시지 ${state.generatedOocPosition === OOC_POSITION_PREFIX ? '앞' : '뒤'}에 자동으로 붙습니다.</span>
      `;
    }
    const steps = buildSampleSteps(plan.targetTurns);
    const itemsHTML = steps.map((stepIndex) => {
      const ctx = buildTurnContext(stepIndex, plan.startTurn, plan.targetTurns);
      const oocText = resolveTextWithOverrides(
        state.generatedOocTemplate,
        state.generatedOocOverrides,
        ctx,
      );
      return `
        <div class="preview-item">
          <span class="preview-turn">${ctx.turn}/${ctx.total}턴 (${state.generatedOocPosition === OOC_POSITION_PREFIX ? '앞에 부착' : '뒤에 부착'})</span>
          <span class="preview-body">${escapeHTML(truncatePreview(oocText || '(부착 없음 · 생성 메시지만 전송)'))}</span>
        </div>
      `;
    }).join('');
    return `
      <div class="preview-head">
        <span>턴별 OOC 미리보기</span>
        <span class="hint">별도 규칙 ${parsedOverrides.rules.length}개</span>
      </div>
      <div class="preview-list">${itemsHTML}</div>
      ${warnings.length ? `<div class="preview-warn">${escapeHTML(warnings.join('\n'))}</div>` : ''}
    `;
  }

  function updateLivePreviews() {
    if (state.running) return;
    syncFormStateFromDOM();
    const plan = getEffectiveTurnPlan();

    const turnInput = document.getElementById('autopilot-turns');
    const turnHint = document.getElementById('autopilot-turns-hint');
    if (turnInput) {
      const syncSequenceTurns = state.mode === MODE_SEQUENCE
        && state.sequenceOverflow === SEQ_OVERFLOW_SYNC;
      turnInput.disabled = syncSequenceTurns;
      if (syncSequenceTurns) {
        turnInput.value = String(plan.targetTurns);
      } else if (document.activeElement !== turnInput) {
        turnInput.value = String(state.targetTurns);
      }
      if (turnHint) {
        turnHint.textContent = syncSequenceTurns
          ? '순차 메시지 수에 자동 맞춤'
          : `${MIN_TURNS}–${MAX_TURNS}턴`;
      }
    }

    const turnSummary = document.getElementById('autopilot-turn-summary');
    if (turnSummary) turnSummary.innerHTML = buildTurnSummaryHTML(plan);

    const fixedPreview = document.getElementById('autopilot-fixed-preview');
    if (fixedPreview) fixedPreview.innerHTML = buildFixedPreviewHTML(plan);

    const sequencePreview = document.getElementById('autopilot-sequence-preview');
    if (sequencePreview) sequencePreview.innerHTML = buildSequencePreviewHTML(plan);

    const oocPreview = document.getElementById('autopilot-ooc-preview');
    if (oocPreview) oocPreview.innerHTML = buildOocPreviewHTML(plan);

    const oocFields = document.getElementById('autopilot-ooc-fields');
    if (oocFields) {
      oocFields.classList.toggle('inactive', !state.generatedOocEnabled);
    }
  }

  function renderProgress(progress) {
    const activeTarget = Math.max(1, state.runTargetTurns || state.targetTurns);
    const endTurn = state.runStartTurn - 1 + activeTarget;
    const counterText = state.runStartTurn > 1
      ? `${state.completedTurns} / ${activeTarget} (${state.runStartTurn}~${endTurn}턴)`
      : `${state.completedTurns} / ${activeTarget}`;
    return `
      <div class="status-card">
        <div class="status-line">
          <span class="status-text">${escapeHTML(state.status)}</span>
          <span class="counter">${escapeHTML(counterText)}</span>
        </div>
        <div class="progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress}">
          <span style="--progress: ${progress}%"></span>
        </div>
      </div>
    `;
  }

  function renderIdleSettings(progress) {
    const fixedMode = state.mode === MODE_FIXED;
    const sequenceMode = state.mode === MODE_SEQUENCE;
    const generatedMode = state.mode === MODE_GENERATED;
    const generatedDisabled = generatedMode && !state.generatedReady;
    const plan = getEffectiveTurnPlan();
    const syncSequenceTurns = sequenceMode && state.sequenceOverflow === SEQ_OVERFLOW_SYNC;
    const resumeInfo = getResumeInfo();
    const showStatusCard = state.phase === 'completed'
      || state.phase === 'stopped'
      || (state.phase === 'error' && state.completedTurns > 0);

    return `
      <div class="tabs" role="tablist" aria-label="자동 진행 모드">
        <button class="tab${fixedMode ? ' active' : ''}" type="button" role="tab"
          aria-selected="${fixedMode ? 'true' : 'false'}" data-action="select-mode" data-mode="${MODE_FIXED}">
          고정 메시지
        </button>
        <button class="tab${sequenceMode ? ' active' : ''}" type="button" role="tab"
          aria-selected="${sequenceMode ? 'true' : 'false'}" data-action="select-mode" data-mode="${MODE_SEQUENCE}">
          순차 메시지
        </button>
        <button class="tab${generatedMode ? ' active' : ''}" type="button" role="tab"
          aria-selected="${generatedMode ? 'true' : 'false'}" data-action="select-mode" data-mode="${MODE_GENERATED}">
          AI 자동 응답
        </button>
      </div>

      ${fixedMode ? `
        <div class="field">
          <label for="autopilot-message">
            전송 메시지 (템플릿)
            <span class="hint">{turn}/{total}/{left} 치환 지원</span>
          </label>
          <textarea id="autopilot-message" spellcheck="true" placeholder="예: (OOC: {total}턴이 되면 엔딩. 지금은 {turn}/{total}턴이다.)">${escapeHTML(state.message)}</textarea>
          ${renderTokenBar('autopilot-message')}
        </div>

        <details class="settings-fold" ${state.fixedOverrides.trim() ? 'open' : ''}>
          <summary>
            <span class="settings-fold-copy">
              <span class="settings-fold-title">특정 턴 별도 지시 (선택)</span>
              <span class="settings-fold-description">예: 10: 추가 문구 · 20=: 교체 문구 · 15-19: 구간 · last: 마지막 턴</span>
            </span>
            <span class="settings-fold-chevron" aria-hidden="true">⌄</span>
          </summary>
          <div class="settings-fold-body">
            <div class="field">
              <label for="autopilot-fixed-overrides">
                턴별 추가·교체 규칙
                <span class="hint">: 추가 / =: 교체</span>
              </label>
              <textarea id="autopilot-fixed-overrides" spellcheck="true" placeholder="10: (OOC: 여기서 큰 사건을 발생시켜라.)&#10;15-19: (OOC: 클라이맥스를 향해 전개하라.)&#10;last=: (OOC: 마지막 {turn}/{total}턴이다. 엔딩으로 마무리하라.)">${escapeHTML(state.fixedOverrides)}</textarea>
              ${renderTokenBar('autopilot-fixed-overrides')}
            </div>
          </div>
        </details>

        <div id="autopilot-fixed-preview" class="preview-box">${buildFixedPreviewHTML(plan)}</div>
      ` : sequenceMode ? `
        <div class="field-row">
          <div class="field">
            <label for="autopilot-sequence-delimiter">
              구분 방식
            </label>
            <select id="autopilot-sequence-delimiter">
              <option value="${SEQ_DELIMITER_DIVIDER}" ${state.sequenceDelimiter === SEQ_DELIMITER_DIVIDER ? 'selected' : ''}>--- 구분선 (여러 줄 지원)</option>
              <option value="${SEQ_DELIMITER_LINE}" ${state.sequenceDelimiter === SEQ_DELIMITER_LINE ? 'selected' : ''}>줄바꿈 (1줄 = 1턴)</option>
            </select>
          </div>
          <div class="field">
            <label for="autopilot-sequence-overflow">
              턴 수 초과·동기화
            </label>
            <select id="autopilot-sequence-overflow">
              <option value="${SEQ_OVERFLOW_SYNC}" ${state.sequenceOverflow === SEQ_OVERFLOW_SYNC ? 'selected' : ''}>메시지 수에 자동 맞춤</option>
              <option value="${SEQ_OVERFLOW_REPEAT}" ${state.sequenceOverflow === SEQ_OVERFLOW_REPEAT ? 'selected' : ''}>마지막 메시지 반복</option>
              <option value="${SEQ_OVERFLOW_LOOP}" ${state.sequenceOverflow === SEQ_OVERFLOW_LOOP ? 'selected' : ''}>처음부터 순환 (루프)</option>
            </select>
          </div>
        </div>

        <div class="field">
          <label for="autopilot-sequence-text">
            턴별 순차 메시지 목록
            <span class="hint">각 항목도 {turn}/{total}/{left} 지원</span>
          </label>
          <textarea id="autopilot-sequence-text" spellcheck="true" placeholder="1턴에 보낼 내용&#10;---&#10;2턴에 보낼 내용&#10;---&#10;3턴에 보낼 내용">${escapeHTML(state.sequenceText)}</textarea>
          ${renderTokenBar('autopilot-sequence-text')}
        </div>

        <div id="autopilot-sequence-preview" class="preview-box">${buildSequencePreviewHTML(plan)}</div>
      ` : `
        <details class="settings-fold">
          <summary>
            <span class="settings-fold-copy">
              <span class="settings-fold-title">응답 생성 설정</span>
              <span class="settings-fold-description">작성 지침({turn}/{total} 지원) · 대화 컨텍스트 · 사용자 페르소나</span>
            </span>
            <span class="settings-fold-chevron" aria-hidden="true">⌄</span>
          </summary>
          <div class="settings-fold-body">
            <div class="field">
              <label for="autopilot-instructions">
                작성 지침 프롬프트
                <span class="hint">보조모델에 매 턴 적용 · {turn}/{total}/{left} 지원</span>
              </label>
              <textarea id="autopilot-instructions" spellcheck="true">${escapeHTML(state.instructions)}</textarea>
              ${renderTokenBar('autopilot-instructions')}
            </div>
            <div class="field">
              <label for="autopilot-context-messages">
                전달할 최근 메시지 수
                <span class="hint">${MIN_CONTEXT_MESSAGES}–${MAX_CONTEXT_MESSAGES}개 · 기본 ${DEFAULT_CONTEXT_MESSAGES}개</span>
              </label>
              <input id="autopilot-context-messages" type="number" min="${MIN_CONTEXT_MESSAGES}" max="${MAX_CONTEXT_MESSAGES}" step="1" value="${state.contextMessageLimit}">
            </div>
            <label class="option-card" for="autopilot-include-persona">
              <input id="autopilot-include-persona" type="checkbox" ${state.includePersona ? 'checked' : ''}>
              <span class="option-copy">
                <span class="option-title">페르소나 정보 포함</span>
                <span class="option-description">채팅에 바인드되거나 현재 선택된 페르소나 정보를 보조모델에 전달합니다.</span>
              </span>
            </label>
          </div>
        </details>

        <details class="settings-fold" ${state.generatedOocEnabled ? 'open' : ''}>
          <summary>
            <span class="settings-fold-copy">
              <span class="settings-fold-title">턴별 OOC 자동 부착 (선택)</span>
              <span class="settings-fold-description">생성된 유저 메시지 앞·뒤에 {turn}/{total} OOC 및 특정 턴 지시 부착</span>
            </span>
            <span class="settings-fold-chevron" aria-hidden="true">⌄</span>
          </summary>
          <div class="settings-fold-body">
            <label class="option-card" for="autopilot-generated-ooc-enabled">
              <input id="autopilot-generated-ooc-enabled" type="checkbox" ${state.generatedOocEnabled ? 'checked' : ''}>
              <span class="option-copy">
                <span class="option-title">생성된 메시지에 턴별 OOC 자동 부착</span>
                <span class="option-description">보조모델 응답에 아래 OOC 템플릿과 특정 턴 규칙을 자동으로 붙여 전송합니다.</span>
              </span>
            </label>
            <div id="autopilot-ooc-fields" class="ooc-fields${state.generatedOocEnabled ? '' : ' inactive'}">
              <div class="field">
                <label for="autopilot-generated-ooc-position">
                  부착 위치
                </label>
                <select id="autopilot-generated-ooc-position">
                  <option value="${OOC_POSITION_SUFFIX}" ${state.generatedOocPosition === OOC_POSITION_SUFFIX ? 'selected' : ''}>생성 메시지 뒤에 붙이기 (기본)</option>
                  <option value="${OOC_POSITION_PREFIX}" ${state.generatedOocPosition === OOC_POSITION_PREFIX ? 'selected' : ''}>생성 메시지 앞에 붙이기</option>
                </select>
              </div>
              <div class="field">
                <label for="autopilot-generated-ooc-template">
                  기본 OOC 템플릿
                  <span class="hint">비워두면 특정 턴 규칙만 동작</span>
                </label>
                <textarea id="autopilot-generated-ooc-template" spellcheck="true" placeholder="예: (OOC: {total}턴이 되면 엔딩. 지금은 {turn}/{total}턴이다.)">${escapeHTML(state.generatedOocTemplate)}</textarea>
                ${renderTokenBar('autopilot-generated-ooc-template')}
              </div>
              <div class="field">
                <label for="autopilot-generated-ooc-overrides">
                  특정 턴 별도 OOC (선택)
                  <span class="hint">: 추가 / =: 교체</span>
                </label>
                <textarea id="autopilot-generated-ooc-overrides" spellcheck="true" placeholder="10: (OOC: 중반부 전환점을 만들어라.)&#10;last=: (OOC: 마지막 {turn}/{total}턴! 엔딩으로 마무리하라.)">${escapeHTML(state.generatedOocOverrides)}</textarea>
                ${renderTokenBar('autopilot-generated-ooc-overrides')}
              </div>
              <div id="autopilot-ooc-preview" class="preview-box">${buildOocPreviewHTML(plan)}</div>
            </div>
          </div>
        </details>

        <div class="availability ${state.generatedReady ? 'good' : 'blocked'}">
          <span class="availability-icon">${state.generatedReady ? '✓' : '!'}</span>
          <span>${escapeHTML(state.generatedReady
            ? '마지막 실제 메시지가 캐릭터 응답입니다. AI 자동 응답을 시작할 수 있습니다.'
            : state.generatedBlockReason)}</span>
        </div>
      `}

      <div class="field-row">
        <div class="field">
          <label for="autopilot-turns">
            자동 진행 턴 수
            <span id="autopilot-turns-hint" class="hint">${syncSequenceTurns ? '순차 메시지 수에 자동 맞춤' : `${MIN_TURNS}–${MAX_TURNS}턴`}</span>
          </label>
          <input id="autopilot-turns" type="number" min="${MIN_TURNS}" max="${MAX_TURNS}" step="1"
            value="${syncSequenceTurns ? plan.targetTurns : state.targetTurns}" ${syncSequenceTurns ? 'disabled' : ''}>
        </div>

        <div class="field">
          <label for="autopilot-start-turn">
            시작 턴 번호
            <span class="hint">${MIN_START_TURN}–${MAX_START_TURN} · 이어하기용</span>
          </label>
          <input id="autopilot-start-turn" type="number" min="${MIN_START_TURN}" max="${MAX_START_TURN}" step="1" value="${state.startTurn}">
        </div>
      </div>

      <div id="autopilot-turn-summary" class="turn-summary">${buildTurnSummaryHTML(plan)}</div>

      <div class="field">
        <label for="autopilot-retries">
          오류 시 재시도 횟수
          <span class="hint">0–${MAX_RETRIES}회 · 0회는 사용 안 함</span>
        </label>
        <input id="autopilot-retries" type="number" min="0" max="${MAX_RETRIES}" step="1" value="${state.retryCount}">
        <p class="hint">모델 생성·전송 실패 시 2초 후 재시도합니다. 각 단계의 최초 요청에 추가되는 횟수입니다.</p>
      </div>

      <p class="notice">${generatedMode
        ? '각 턴마다 RisuAI의 보조모델이 최근 실제 대화와 마지막 캐릭터 응답을 바탕으로 사용자 메시지를 작성합니다. 첫 메시지만 있는 새 채팅에서는 시작할 수 없습니다.'
        : sequenceMode
          ? '등록한 순차 메시지를 시작 턴 번호에 맞춰 턴마다 차례대로 전송합니다. 각 항목 안에서도 {turn}, {total}, {left} 치환 변수를 사용할 수 있습니다.'
          : '1턴은 메시지 1회 전송과 AI 응답의 전체 후처리 완료까지입니다. 오류 응답이나 응답 누락 시 설정한 횟수만큼 재시도한 뒤 중단됩니다.'}</p>
      ${state.error ? `<div class="error-box" role="alert">${escapeHTML(state.error)}</div>` : ''}
      ${resumeInfo ? `
        <div class="resume-banner">
          <span>중단된 지점(<strong>${resumeInfo.nextStartTurn}~${resumeInfo.totalTurn}턴</strong>, 남은 ${resumeInfo.remainingTurns}턴)부터 이어서 설정할 수 있습니다.</span>
          <button class="mini-button" type="button" data-action="apply-resume">이어하기 채우기</button>
        </div>
      ` : ''}
      <p class="notice">메인 모델은 RisuAI 내장 모델로 설정하세요. 메인 모델에 프로바이더 플러그인을 사용하면 RisuAI의 자동 전송 제한으로 진행되지 않을 수 있습니다.</p>
      ${generatedMode ? '<p class="notice">사용자 메시지를 작성하는 기타 보조모델(otherAx)은 RisuAI 표준 프로바이더 플러그인을 지원합니다.</p>' : ''}
      ${showStatusCard ? renderProgress(progress) : ''}
      <div class="actions">
        <button class="button primary" type="button" data-action="start" ${generatedDisabled ? 'disabled' : ''}>
          ${generatedMode ? 'AI 자동 응답 시작' : sequenceMode ? '순차 진행 시작' : '자동 진행 시작'}
        </button>
        <button class="button secondary" type="button" data-action="close">취소</button>
      </div>
    `;
  }

  function renderGuide() {
    return `
      <div class="guide" id="autopilot-guide" role="region" aria-label="Autopilot 사용 가이드">
        <p class="guide-intro">Autopilot의 3가지 모드와 턴별 치환·별도 지시·이어하기 기능을 한눈에 볼 수 있는 간단 가이드입니다.</p>

        <section class="guide-card">
          <h2>1. 자동 진행 모드 선택</h2>
          <ul class="guide-list">
            <li><strong>고정 메시지</strong>: 기본 템플릿을 매 턴 보냅니다. <code>{turn}</code> 치환과 특정 턴 별도 지시를 함께 쓸 수 있습니다.</li>
            <li><strong>순차 메시지</strong>: 1턴·2턴·3턴에 각기 다른 내용을 미리 적어 차례대로 보냅니다.</li>
            <li><strong>AI 자동 응답</strong>: 보조모델이 대화를 보고 유저 메시지를 작성합니다. 작성 지침 치환과 <strong>턴별 OOC 자동 부착</strong>을 지원합니다.</li>
          </ul>
        </section>

        <section class="guide-card">
          <h2>2. 치환 변수 (모든 모드 공용)</h2>
          <ul class="guide-list">
            <li><code>{turn}</code> 현재 턴 번호 · <code>{total}</code> 전체 턴 · <code>{left}</code> 남은 턴</li>
            <li><code>{step}</code> / <code>{steps}</code> 이번 실행 내 몇 번째 단계인지 / 실행 턴 수</li>
          </ul>
          <pre class="guide-example">(OOC: {total}턴이 되면 엔딩. 지금은 {turn}/{total}턴이다.)
→ 1턴: (OOC: 20턴이 되면 엔딩. 지금은 1/20턴이다.)
→ 2턴: (OOC: 20턴이 되면 엔딩. 지금은 2/20턴이다.)</pre>
          <p class="guide-tip">RisuAI CBS 매크로(<code>{{user}}</code>, <code>{{char}}</code>, <code>{{turn}}</code> 등)는 건드리지 않고 그대로 유지됩니다.</p>
        </section>

        <section class="guide-card">
          <h2>3. 특정 턴 별도 지시 문법</h2>
          <ul class="guide-list">
            <li><strong>추가 (<code>:</code>)</strong>: 기본 문구 아래에 줄바꿈으로 덧붙입니다.</li>
            <li><strong>교체 (<code>=:</code> 또는 <code>=&gt;</code>)</strong>: 해당 턴의 기본 문구를 완전히 바꿉니다.</li>
            <li>단일(<code>10:</code>), 범위(<code>15-19:</code> / <code>15~19:</code>), 복수(<code>5, 10:</code>), 마지막 턴(<code>last:</code> / <code>마지막:</code>)을 지원합니다.</li>
          </ul>
          <pre class="guide-example">10: (OOC: 중반부 큰 사건을 발생시켜라.)
15-19: (OOC: 클라이맥스를 향해 전개하라.)
last=: (OOC: 마지막 {turn}/{total}턴! 엔딩으로 마무리하라.)</pre>
          <p class="guide-tip">AI 자동 응답의 턴별 OOC에서도 기본 OOC를 비워 두고 <code>20: ...</code>만 적으면 해당 턴에만 OOC가 붙습니다.</p>
        </section>

        <section class="guide-card">
          <h2>4. 순차 메시지 구분 &amp; 턴 수 처리</h2>
          <ul class="guide-list">
            <li><strong>--- 구분선</strong>: 단독 <code>---</code> 줄로 턴을 나눕니다. 한 턴에 여러 줄을 쓸 수 있습니다.</li>
            <li><strong>줄바꿈</strong>: 1줄을 1턴으로 인식하며 빈 줄은 자동으로 건너뜁니다.</li>
            <li><strong>자동 맞춤</strong>은 등록된 메시지 수에 턴 수를 맞추고, <strong>마지막 반복 / 순환</strong>은 지정한 턴 수만큼 이어서 보냅니다.</li>
          </ul>
          <pre class="guide-example">1턴에 보낼 내용
---
2턴에 보낼 내용 ({turn}/{total})
---
3턴 엔딩 지시</pre>
        </section>

        <section class="guide-card">
          <h2>5. 시작 턴 번호 &amp; 중단 이어하기</h2>
          <ul class="guide-list">
            <li>20턴 중 7턴에서 멈췄다면 <strong>시작 턴 번호 = 8</strong>, <strong>자동 진행 턴 수 = 13</strong>으로 두면 <code>8/20</code>~<code>20/20</code>으로 이어집니다.</li>
            <li>순차 모드에서도 시작 턴 번호에 해당하는 항목(8번째 메시지)부터 이어서 전송합니다.</li>
            <li>중단·오류 시 나타나는 <strong>이어하기 채우기</strong> 버튼을 누르면 남은 턴 값이 자동으로 채워집니다.</li>
          </ul>
        </section>
      </div>
    `;
  }

  function render() {
    installStyle();
    const activeTarget = state.running || state.phase === 'completed' || state.phase === 'stopped' || state.phase === 'error'
      ? Math.max(1, state.runTargetTurns || state.targetTurns)
      : Math.max(1, getEffectiveTurnPlan().targetTurns);
    const progress = activeTarget > 0
      ? Math.min(100, Math.round((state.completedTurns / activeTarget) * 100))
      : 0;
    const runningClass = state.running ? ' running' : '';
    const characterName = state.activeCharacterName || '현재 캐릭터';
    const chatName = state.activeChatName || '현재 채팅';
    const generatedMode = state.mode === MODE_GENERATED;
    const turnCtx = state.currentTurnContext;
    const displayedMessage = state.currentOutgoingMessage
      || (generatedMode ? state.generatedMessage : '');
    const messageCardLabel = turnCtx
      ? `${generatedMode ? '생성된 전송 메시지' : '현재 턴 전송 메시지'} (${turnCtx.turn}/${turnCtx.total}턴)`
      : (generatedMode ? '최근 생성된 전송 메시지' : '전송 메시지');

    document.body.innerHTML = `
      <main class="app${runningClass}">
        <section class="panel" aria-label="Autopilot 설정">
          <header class="header">
            <div>
              <p class="eyebrow">RisuAI Plugin</p>
              <h1>${state.showGuide ? 'Autopilot 가이드' : 'Autopilot'}</h1>
            </div>
            <div class="header-actions">
              <button class="icon-button${state.showGuide ? ' active' : ''}" type="button"
                data-action="toggle-guide"
                aria-label="${state.showGuide ? '가이드 닫기' : '사용 가이드 열기'}"
                aria-pressed="${state.showGuide ? 'true' : 'false'}"
                title="${state.showGuide ? '이전 화면으로 돌아가기' : '사용 가이드'}">?</button>
              <button class="icon-button" type="button" data-action="close" aria-label="화면 닫기" title="닫기">✕</button>
            </div>
          </header>
          <div class="content">
            ${state.showGuide ? renderGuide() : `
              <div class="phase-row">
                <div class="phase-badge"><span class="dot"></span>${escapeHTML(phaseLabel())}</div>
                ${state.running ? `<div class="mode-badge">${escapeHTML(modeLabel(state.mode))}</div>` : ''}
              </div>

              <div class="context">
                <div class="context-card">
                  <span class="label">캐릭터</span>
                  <span class="context-value">${escapeHTML(characterName)}</span>
                </div>
                <div class="context-card">
                  <span class="label">채팅</span>
                  <span class="context-value">${escapeHTML(chatName)}</span>
                </div>
              </div>

              ${state.running ? `
                <div class="message-card">
                  <span class="label">${escapeHTML(messageCardLabel)}</span>
                  <code>${escapeHTML(displayedMessage || (generatedMode ? '보조모델 응답을 생성하는 중입니다.' : '전송 메시지를 준비하는 중입니다.'))}</code>
                </div>
                ${renderProgress(progress)}
                <p class="notice">중지를 눌러도 진행 중인 보조모델 또는 메인모델 호출은 강제로 취소하지 않습니다. 현재 호출이 끝난 뒤 다음 전송을 막습니다.</p>
                <div class="actions">
                  <button class="button danger" type="button" data-action="stop" ${state.stopRequested ? 'disabled' : ''}>
                    ${state.stopRequested ? '중지 대기 중' : '자동 진행 중지'}
                  </button>
                  <button class="button secondary" type="button" data-action="close">채팅 보기</button>
                </div>
              ` : renderIdleSettings(progress)}
            `}
          </div>
        </section>
      </main>
    `;
    applyPanelPosition();
  }

  async function refreshContext() {
    try {
      const [characterIndex, chatIndex, character] = await Promise.all([
        api.getCurrentCharacterIndex(),
        api.getCurrentChatIndex(),
        api.getCharacter(),
      ]);
      state.activeCharacterIndex = characterIndex;
      state.activeChatIndex = chatIndex;
      state.activeCharacterName = String(character?.name || '이름 없는 캐릭터');
      const chat = await api.getChatFromIndex(characterIndex, chatIndex);
      state.activeChatName = String(chat?.name || `채팅 ${Number(chatIndex) + 1}`);
      updateGeneratedEligibility(chat);
      return chat;
    } catch (error) {
      state.activeCharacterName = '캐릭터 확인 실패';
      state.activeChatName = '채팅 확인 실패';
      state.generatedReady = false;
      state.generatedBlockReason = '현재 채팅 정보를 읽지 못했습니다.';
      console.warn('[Autopilot] 현재 채팅 정보를 읽지 못했습니다.', error);
      return null;
    }
  }

  async function requestSendChatPermissionBeforeUI() {
    if (typeof api.sendChat !== 'function') {
      try {
        await api.alertError(
          '현재 RisuAI 버전에는 플러그인 sendChat API가 없습니다.\n\nRisuAI를 v2026.3.330 이상으로 업데이트해 주세요.',
        );
      } catch (error) {
        console.error('[Autopilot] 버전 오류 알림을 표시하지 못했습니다.', error);
      }
      return false;
    }

    try {
      const permission = await api.requestPluginPermission('sendChat');
      if (permission === true) return true;
      await api.alertError('채팅 자동 전송 권한이 허용되지 않아 설정 화면을 열지 않았습니다.');
    } catch (error) {
      console.error('[Autopilot] sendChat 권한 요청에 실패했습니다.', error);
      try {
        await api.alertError(`채팅 자동 전송 권한을 확인하지 못했습니다.\n\n${errorMessage(error)}`);
      } catch (alertError) {
        console.error('[Autopilot] 권한 오류 알림을 표시하지 못했습니다.', alertError);
      }
    }
    return false;
  }

  async function openUI() {
    const permissionGranted = await requestSendChatPermissionBeforeUI();
    if (!permissionGranted) return;
    if (!state.running) await refreshContext();
    state.showGuide = false;
    state.panelPosition = null;
    dragSession = null;
    render();
    await api.showContainer('fullscreen');
  }

  async function sameActiveChat() {
    const [characterIndex, chatIndex] = await Promise.all([
      api.getCurrentCharacterIndex(),
      api.getCurrentChatIndex(),
    ]);
    return characterIndex === state.activeCharacterIndex
      && chatIndex === state.activeChatIndex;
  }

  async function waitForCooldown(token) {
    const endAt = Date.now() + COOLDOWN_MS;
    while (Date.now() < endAt) {
      if (state.stopRequested || token !== state.sessionToken) return false;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return true;
  }

  async function stopWithError(reason, details = '') {
    state.running = false;
    state.stopRequested = false;
    state.phase = 'error';
    state.status = '오류가 감지되어 다음 전송을 중단했습니다.';
    state.error = details ? `${reason}\n${details}` : reason;
    render();
    console.error(`[${PLUGIN_NAME}] ${state.error}`);
    try {
      await api.alertError(`Autopilot 중단\n\n${state.error}`);
    } catch (error) {
      console.error('[Autopilot] 오류 알림을 표시하지 못했습니다.', error);
    }
  }

  function finishStopped() {
    state.running = false;
    state.stopRequested = false;
    state.phase = 'stopped';
    state.status = `${state.completedTurns}턴 완료 후 사용자가 중지했습니다.`;
    render();
  }

  function finishCompleted() {
    state.running = false;
    state.stopRequested = false;
    state.phase = 'completed';
    const endTurn = state.runStartTurn - 1 + state.runTargetTurns;
    state.status = state.runStartTurn > 1
      ? `${state.runStartTurn}~${endTurn}턴(${state.runTargetTurns}턴) 자동 진행을 완료했습니다.`
      : `${state.runTargetTurns}턴 자동 진행을 완료했습니다.`;
    render();
  }

  async function resolvePersonaContext(chat) {
    if (!state.includePersona) return null;
    if (typeof api.getDatabase !== 'function') {
      throw new Error('현재 RisuAI 버전에는 플러그인 getDatabase API가 없습니다.');
    }

    const permission = await api.requestPluginPermission('db');
    if (permission !== true) {
      throw new Error('페르소나 정보를 읽기 위한 DB 권한이 허용되지 않았습니다.');
    }

    const database = await api.getDatabase(['personas', 'selectedPersona']);
    if (!database) {
      throw new Error('RisuAI 데이터베이스에서 페르소나 정보를 읽지 못했습니다.');
    }

    const personas = Array.isArray(database.personas) ? database.personas : [];
    let persona = null;
    const bindedPersonaId = String(chat?.bindedPersona || '');

    if (bindedPersonaId) {
      persona = personas.find((item) => String(item?.id || '') === bindedPersonaId) || null;
    }

    if (!persona) {
      const selectedIndex = Number.parseInt(String(database.selectedPersona), 10);
      if (Number.isInteger(selectedIndex) && selectedIndex >= 0) {
        persona = personas[selectedIndex] || null;
      }
    }

    if (!persona) {
      throw new Error('채팅에 바인드되었거나 현재 선택된 페르소나를 찾지 못했습니다.');
    }

    return {
      personaPrompt: String(persona?.personaPrompt || ''),
    };
  }

  function buildGenerationMessages(chat, source, turnCtx) {
    const recentMessages = messagesOf(chat)
      .map((message, index) => ({ message, index }))
      .filter(({ message, index }) => index <= source.index && isRelevantConversationMessage(message))
      .slice(-clampContextMessageCount(state.contextMessageLimit))
      .map(({ message }) => ({
        role: message.role === 'char' ? 'character' : 'user',
        speaker: String(message?.name || (
          message.role === 'char' ? state.activeCharacterName || '캐릭터' : '사용자'
        )),
        content: String(message?.data || ''),
      }));

    const rawInstructions = state.instructions.trim() || DEFAULT_INSTRUCTIONS;
    const instructions = turnCtx
      ? resolveTurnTemplate(rawInstructions, turnCtx)
      : rawInstructions;
    const personaInformation = state.includePersona && state.personaContext
      ? [
        'The <persona_json> below is the user\'s persona.',
        'Refer to it when adopting the user\'s identity, personality, and tone in the current chat.',
        'If the persona information conflicts with other output rules, prioritize the output rules.',
        '<persona_json>',
        JSON.stringify(state.personaContext, null, 2),
        '</persona_json>',
      ].join('\n')
      : '';
    return [
      {
        role: 'system',
        content: [
          'You are an assistant writer who writes the user\'s next message in an AI roleplay chat.',
          'The output must be solely a single user message body to be sent directly to the actual chat.',
          'Do not output explanations, analyses, prefaces, candidate lists, or code fences.',
          'Respond in the primary language used in the current chat.',
          personaInformation,
          `Writing Instructions:\n${instructions}`,
        ].filter(Boolean).join('\n\n'),
      },
      {
        role: 'user',
        content: [
          'Write a user message that naturally follows the last character message in the following conversation.',
          '<conversation_json>',
          JSON.stringify(recentMessages, null, 2),
          '</conversation_json>',
        ].join('\n'),
      },
    ];
  }

  async function generatedTextFromResult(result) {
    if (result?.type === 'fail' || result?.success === false) {
      throw new Error(String(result.result || result.content || '보조모델 요청이 실패했습니다.'));
    }
    if (result?.type && !['success', 'streaming', 'multiline'].includes(result.type)) {
      throw new Error(`지원하지 않는 보조모델 응답 형식입니다: ${String(result.type)}`);
    }

    const payload = result?.type ? result.result : result?.success === true ? result.content : result;
    let text = '';
    if (payload && typeof payload.getReader === 'function') {
      const reader = payload.getReader();
      const decoder = new TextDecoder();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (typeof value === 'string') {
            text += decoder.decode() + value;
          } else if (value instanceof Uint8Array || value instanceof ArrayBuffer) {
            text += decoder.decode(value, { stream: true });
          } else if (value && typeof value['0'] === 'string') {
            // RisuAI sends cumulative text snapshots for the first response.
            decoder.decode();
            text = value['0'];
          } else {
            throw new Error('지원하지 않는 보조모델 스트리밍 응답 형식입니다.');
          }
        }
        text += decoder.decode();
      } catch (error) {
        try { await reader.cancel(); } catch {}
        throw error;
      } finally {
        reader.releaseLock();
      }
    } else if (result?.type === 'streaming') {
      throw new Error('보조모델 스트림을 읽을 수 없습니다. 프로바이더의 스트리밍을 끄거나 RisuAI를 업데이트하세요.');
    } else if (result?.type === 'multiline' && Array.isArray(payload)) {
      text = payload.map(line => Array.isArray(line) ? String(line[1] ?? '') : '').join('\n');
    } else if (typeof payload === 'string') {
      text = payload;
    } else if (typeof result?.result === 'string') {
      text = result.result;
    }

    text = text
      .replace(/<Thoughts?>[\s\S]*?<\/Thoughts?>/gi, '')
      .trim();

    if (!text) throw new Error('보조모델이 빈 메시지를 반환했습니다.');
    if (/```risuerror(?:\s|$)/i.test(text)) {
      throw new Error(`보조모델이 RisuAI 오류 응답을 반환했습니다.\n${text}`);
    }
    return text;
  }

  async function generateNextUserMessage(chat, source, turnCtx) {
    const result = await api.runLLMModel({
      messages: buildGenerationMessages(chat, source, turnCtx),
      mode: 'otherAx',
      allowPlugins: true,
    });
    return generatedTextFromResult(result);
  }

  function checkRetrySession(token) {
    if (token !== state.sessionToken || state.stopRequested) throw new Error('자동 진행이 중지되었습니다.');
  }

  async function withRetries(token, label, operation, prepareRetry) {
    for (let attempt = 0; ; attempt += 1) {
      checkRetrySession(token);
      try {
        return await operation();
      } catch (error) {
        checkRetrySession(token);
        if (error.noRetry || attempt >= state.retryCount) throw error;
        state.phase = 'retrying';
        state.status = label + ' 재시도 ' + (attempt + 1) + '/' + state.retryCount + ' · 2초 대기';
        state.error = errorMessage(error);
        render();
        const deadline = Date.now() + RETRY_DELAY_MS;
        while (Date.now() < deadline) {
          checkRetrySession(token);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        checkRetrySession(token);
        if (!await sameActiveChat()) throw new Error('재시도 전 캐릭터 또는 채팅이 변경되었습니다.');
        await prepareRetry();
        checkRetrySession(token);
        state.phase = label === '보조모델' ? 'generating' : 'sending';
        state.status = label + ' 재시도 ' + (attempt + 1) + '/' + state.retryCount;
        state.error = '';
        render();
      }
    }
  }

  async function prepareChatRetry(beforeChat, outgoingMessage) {
    const chat = await api.getChatFromIndex(state.activeCharacterIndex, state.activeChatIndex);
    if (!chat || !Array.isArray(chat.message) || chat.isStreaming) {
      throw new Error('채팅 상태를 확인할 수 없거나 스트리밍 중이므로 재시도를 중단했습니다.');
    }
    const original = messagesOf(beforeChat);
    const prefix = { ...chat, message: chat.message.slice(0, original.length) };
    if (conversationSignature(prefix) !== conversationSignature(beforeChat)) {
      throw new Error('기존 대화가 변경되어 재시도를 중단했습니다.');
    }
    const added = chat.message.slice(original.length);
    // Remove only the failed attempt's own user message and empty/error responses.
    const safe = added.length === 0 || (
      added[0]?.role === 'user' && String(added[0].data || '') === outgoingMessage
      && added.slice(1).every((message) => isCharacterMessage(message)
        && (containsRisuError(message) || !String(message.data || '').trim()))
    );
    if (!safe) throw new Error('새 메시지가 남아 있어 중복 전송 방지를 위해 재시도를 중단했습니다.');
    if (added.length) {
      if (typeof api.setChatToIndex !== 'function') throw new Error('실패한 전송을 정리할 API가 없습니다.');
      await api.setChatToIndex(state.activeCharacterIndex, state.activeChatIndex, { ...chat, message: chat.message.slice(0, original.length) });
      const verified = await api.getChatFromIndex(state.activeCharacterIndex, state.activeChatIndex);
      if (!verified || conversationSignature(verified) !== conversationSignature(beforeChat)) {
        throw new Error('실패한 전송 정리를 확인하지 못했습니다.');
      }
    }
  }

  async function runAutopilot(token, sequenceItems = []) {
    while (state.completedTurns < state.runTargetTurns) {
      if (token !== state.sessionToken) return;
      if (state.stopRequested) {
        finishStopped();
        return;
      }

      const turnCtx = buildTurnContext(
        state.completedTurns,
        state.runStartTurn,
        state.runTargetTurns,
      );
      state.currentTurnContext = turnCtx;
      const turnLabel = state.runStartTurn > 1
        ? `${turnCtx.turn}/${turnCtx.total}턴 (${turnCtx.step}/${turnCtx.steps}단계)`
        : `${turnCtx.turn}/${turnCtx.total}턴`;

      let activeChatMatches;
      try {
        activeChatMatches = await sameActiveChat();
      } catch (error) {
        await stopWithError('현재 채팅을 확인하지 못했습니다.', errorMessage(error));
        return;
      }
      if (!activeChatMatches) {
        await stopWithError('실행 중 캐릭터 또는 채팅이 변경되었습니다.');
        return;
      }

      let beforeChat;
      try {
        beforeChat = await api.getChatFromIndex(
          state.activeCharacterIndex,
          state.activeChatIndex,
        );
      } catch (error) {
        await stopWithError('전송 전 채팅 상태를 읽지 못했습니다.', errorMessage(error));
        return;
      }
      if (!beforeChat || !Array.isArray(beforeChat.message)) {
        await stopWithError('활성 채팅의 메시지 목록을 찾을 수 없습니다.');
        return;
      }

      let outgoingMessage = '';
      if (state.mode === MODE_GENERATED) {
        const source = updateGeneratedEligibility(beforeChat);
        if (!source.ok) {
          await stopWithError('AI 자동 응답 모드를 계속할 수 없습니다.', source.reason);
          return;
        }

        const signatureBeforeGeneration = conversationSignature(beforeChat);
        state.phase = 'generating';
        state.status = `${turnLabel} 사용자 메시지를 보조모델로 생성하는 중입니다.`;
        state.error = '';
        render();

        try {
          outgoingMessage = await withRetries(token, '보조모델',
            () => generateNextUserMessage(beforeChat, source, turnCtx),
            async () => {
              const current = await api.getChatFromIndex(state.activeCharacterIndex, state.activeChatIndex);
              if (!current || conversationSignature(current) !== signatureBeforeGeneration) {
                throw new Error('보조모델 재시도 전 채팅 내용이 변경되었습니다.');
              }
            });
        } catch (error) {
          if (token !== state.sessionToken) return;
          if (state.stopRequested) { finishStopped(); return; }
          await stopWithError('보조모델이 사용자 메시지를 생성하지 못했습니다.', errorMessage(error));
          return;
        }

        if (token !== state.sessionToken) return;
        if (state.stopRequested) {
          finishStopped();
          return;
        }

        try {
          activeChatMatches = await sameActiveChat();
        } catch (error) {
          await stopWithError('보조모델 생성 후 현재 채팅을 확인하지 못했습니다.', errorMessage(error));
          return;
        }
        if (!activeChatMatches) {
          await stopWithError('보조모델 생성 중 캐릭터 또는 채팅이 변경되었습니다.');
          return;
        }

        let latestChat;
        try {
          latestChat = await api.getChatFromIndex(
            state.activeCharacterIndex,
            state.activeChatIndex,
          );
        } catch (error) {
          await stopWithError('보조모델 생성 후 채팅 상태를 읽지 못했습니다.', errorMessage(error));
          return;
        }
        if (!latestChat || !Array.isArray(latestChat.message)) {
          await stopWithError('보조모델 생성 후 메시지 목록을 찾을 수 없습니다.');
          return;
        }
        if (conversationSignature(latestChat) !== signatureBeforeGeneration) {
          await stopWithError(
            '보조모델 생성 중 채팅 내용이 변경되었습니다.',
            '생성된 메시지는 전송하지 않았습니다.',
          );
          return;
        }

        const latestSource = updateGeneratedEligibility(latestChat);
        if (!latestSource.ok || latestSource.identity !== source.identity) {
          await stopWithError(
            '메시지 생성의 기준이 된 캐릭터 응답이 변경되었습니다.',
            '생성된 메시지는 전송하지 않았습니다.',
          );
          return;
        }

        beforeChat = latestChat;
        outgoingMessage = attachGeneratedOoc(outgoingMessage, turnCtx);
        state.generatedMessage = outgoingMessage;
      } else {
        outgoingMessage = resolveOutgoingForNonGenerated(turnCtx, sequenceItems);
      }

      if (!String(outgoingMessage || '').trim()) {
        await stopWithError(`${turnCtx.turn}턴에 전송할 사용자 메시지가 비어 있습니다.`);
        return;
      }

      state.currentOutgoingMessage = outgoingMessage;

      let afterChat;
      try {
        afterChat = await withRetries(token, '채팅 전송', async () => {
          const before = snapshotChat(beforeChat);
          const startedAt = Date.now();
          state.phase = 'sending';
          state.status = `${turnLabel} 메시지를 전송하고 전체 후처리를 기다리는 중입니다.`;
          render();
          let sendResult;
          try {
            sendResult = await api.sendChat(outgoingMessage);
          } catch (error) {
            if (/sending chat with plugin-based model is currently blocked/i.test(errorMessage(error))) {
              throw Object.assign(new Error('현재 RisuAI는 프로바이더 플러그인 메인모델의 자동 전송을 차단합니다. 메인모델을 RisuAI 내장 모델로 변경하세요. 기타 보조모델에는 프로바이더를 사용할 수 있습니다.'), { noRetry: true });
            }
            throw error;
          }
          checkRetrySession(token);
          if (!await sameActiveChat()) {
            throw Object.assign(new Error('응답 처리 중 캐릭터 또는 채팅이 변경되었습니다.'), { noRetry: true });
          }
          const chat = await api.getChatFromIndex(state.activeCharacterIndex, state.activeChatIndex);
          if (!chat || !Array.isArray(chat.message)) throw new Error('응답 후 메시지 목록을 찾을 수 없습니다.');
          if (chat.isStreaming) throw Object.assign(new Error('응답 스트리밍이 종료되지 않았습니다.'), { noRetry: true });
          if (sendResult === false) throw new Error('RisuAI가 채팅 전송을 완료하지 못했습니다.');
          const risuError = findNewRisuError(before, chat);
          if (risuError) throw new Error('RisuAI 오류 응답이 생성되었습니다.\n' + String(risuError.data || ''));
          const responses = findNewCharacterMessages(before, chat, startedAt);
          if (!responses.length) throw new Error('새 AI 응답이 추가되지 않았습니다.');
          if (!String(responses.at(-1)?.data || '').trim()) throw new Error('AI 응답이 비어 있습니다.');
          return chat;
        }, () => prepareChatRetry(beforeChat, outgoingMessage));
      } catch (error) {
        if (token !== state.sessionToken) return;
        if (state.stopRequested) { finishStopped(); return; }
        await stopWithError('채팅 전송을 완료하지 못했습니다.', errorMessage(error));
        return;
      }

      updateGeneratedEligibility(afterChat);
      state.completedTurns += 1;
      if (state.stopRequested) {
        finishStopped();
        return;
      }
      if (state.completedTurns >= state.runTargetTurns) {
        finishCompleted();
        return;
      }

      state.phase = 'cooldown';
      state.status = `${turnLabel} 완료. 다음 전송을 준비하는 중입니다.`;
      render();
      const shouldContinue = await waitForCooldown(token);
      if (!shouldContinue) {
        if (token === state.sessionToken) finishStopped();
        return;
      }
    }
  }

  function showIdleError(status, details) {
    state.phase = 'error';
    state.status = status;
    state.error = details;
    render();
  }

  async function startAutopilot() {
    if (state.running) return;
    syncFormStateFromDOM();

    if (typeof api.sendChat !== 'function') {
      showIdleError(
        '현재 RisuAI 버전에서는 시작할 수 없습니다.',
        '플러그인 sendChat API가 없습니다. RisuAI를 v2026.3.330 이상으로 업데이트해 주세요.',
      );
      return;
    }
    if (state.mode === MODE_GENERATED && typeof api.runLLMModel !== 'function') {
      showIdleError(
        'AI 자동 응답 모드를 시작할 수 없습니다.',
        '현재 RisuAI 버전에는 플러그인 runLLMModel API가 없습니다.',
      );
      return;
    }

    state.targetTurns = clampTurnCount(state.targetTurns);
    state.startTurn = clampStartTurn(state.startTurn);
    const plan = getEffectiveTurnPlan();

    if (state.mode === MODE_FIXED) {
      const parsedOverrides = parseTurnOverrides(state.fixedOverrides);
      if (parsedOverrides.invalidLines.length > 0) {
        const first = parsedOverrides.invalidLines[0];
        showIdleError(
          '특정 턴 별도 지시 형식을 확인해 주세요.',
          `${first.lineNumber}번째 줄을 해석할 수 없습니다: "${first.text}"\n형식 예시: 10: 추가 문구 / 20=: 교체 문구 / last: 마지막 턴 문구`,
        );
        return;
      }
      for (let stepIndex = 0; stepIndex < plan.targetTurns; stepIndex += 1) {
        const ctx = buildTurnContext(stepIndex, plan.startTurn, plan.targetTurns);
        if (!resolveOutgoingForNonGenerated(ctx, []).trim()) {
          showIdleError(
            '전송 메시지를 입력해 주세요.',
            `${ctx.turn}턴의 전송 메시지가 비어 있습니다. 기본 메시지 또는 해당 턴 지시를 채워 주세요.`,
          );
          return;
        }
      }
    } else if (state.mode === MODE_SEQUENCE) {
      if (plan.sequenceItems.length === 0) {
        showIdleError(
          '순차 메시지를 입력해 주세요.',
          '전송할 순차 메시지가 1개도 없습니다. 구분 방식에 맞게 턴별 메시지를 입력해 주세요.',
        );
        return;
      }
      if (plan.startOutOfRange || plan.targetTurns <= 0) {
        showIdleError(
          '시작 턴 번호를 확인해 주세요.',
          `시작 턴 번호(${plan.startTurn})가 등록된 순차 메시지 수(${plan.sequenceItems.length}개)보다 큽니다.`,
        );
        return;
      }
      for (let stepIndex = 0; stepIndex < plan.targetTurns; stepIndex += 1) {
        const ctx = buildTurnContext(stepIndex, plan.startTurn, plan.targetTurns);
        if (!resolveOutgoingForNonGenerated(ctx, plan.sequenceItems).trim()) {
          showIdleError(
            '순차 메시지를 확인해 주세요.',
            `${ctx.turn}턴의 전송 메시지가 비어 있습니다.`,
          );
          return;
        }
      }
    } else if (state.mode === MODE_GENERATED && state.generatedOocEnabled) {
      const parsedOocOverrides = parseTurnOverrides(state.generatedOocOverrides);
      if (parsedOocOverrides.invalidLines.length > 0) {
        const first = parsedOocOverrides.invalidLines[0];
        showIdleError(
          '턴별 별도 OOC 형식을 확인해 주세요.',
          `${first.lineNumber}번째 줄을 해석할 수 없습니다: "${first.text}"\n형식 예시: 10: 추가 OOC / last=: 마지막 턴 교체 OOC`,
        );
        return;
      }
    }

    state.runStartTurn = plan.startTurn;
    state.runTargetTurns = plan.targetTurns;
    state.completedTurns = 0;
    state.generatedMessage = '';
    state.currentOutgoingMessage = '';
    state.currentTurnContext = buildTurnContext(0, plan.startTurn, plan.targetTurns);
    state.personaContext = null;
    state.error = '';
    state.sessionToken += 1;
    const token = state.sessionToken;
    state.running = true;
    state.stopRequested = false;
    state.phase = 'permission';
    state.status = '채팅 자동 전송 권한을 확인하는 중입니다.';
    render();
    await saveSettings();

    let permission;
    try {
      permission = await api.requestPluginPermission('sendChat');
    } catch (error) {
      await stopWithError('채팅 전송 권한을 요청하지 못했습니다.', errorMessage(error));
      return;
    }
    if (permission !== true) {
      await stopWithError('채팅 자동 전송 권한이 허용되지 않았습니다.');
      return;
    }
    if (state.stopRequested || token !== state.sessionToken) {
      if (token === state.sessionToken) finishStopped();
      return;
    }

    let chat;
    try {
      chat = await refreshContext();
      if (!chat || !Array.isArray(chat.message)) {
        await stopWithError('자동 진행을 시작할 활성 채팅이 없습니다.');
        return;
      }
    } catch (error) {
      await stopWithError('현재 채팅을 확인하지 못했습니다.', errorMessage(error));
      return;
    }

    if (state.mode === MODE_GENERATED) {
      const source = updateGeneratedEligibility(chat);
      if (!source.ok) {
        await stopWithError('AI 자동 응답 모드를 시작할 수 없습니다.', source.reason);
        return;
      }

      if (state.includePersona) {
        state.phase = 'permission';
        state.status = '현재 페르소나 정보를 확인하는 중입니다.';
        render();
        try {
          state.personaContext = await resolvePersonaContext(chat);
        } catch (error) {
          await stopWithError('페르소나 정보를 보조모델에 포함하지 못했습니다.', errorMessage(error));
          return;
        }
      }
    }

    if (state.stopRequested || token !== state.sessionToken) {
      if (token === state.sessionToken) finishStopped();
      return;
    }
    state.phase = state.mode === MODE_GENERATED ? 'generating' : 'sending';
    state.status = state.mode === MODE_GENERATED
      ? '첫 사용자 메시지를 보조모델로 생성합니다.'
      : '자동 진행을 시작합니다.';
    render();
    void runAutopilot(token, plan.sequenceItems).catch(async (error) => {
      if (token !== state.sessionToken) return;
      await stopWithError('예상하지 못한 오류로 자동 진행이 중단되었습니다.', errorMessage(error));
    });
  }

  function requestStop() {
    if (!state.running || state.stopRequested) return;
    state.stopRequested = true;
    state.phase = 'stopping';
    state.status = '현재 진행 중인 모델 호출이 끝나면 중단합니다.';
    render();
  }

  function selectMode(mode) {
    if (state.running) return;
    syncFormStateFromDOM();
    state.mode = normalizeMode(mode);
    state.phase = 'idle';
    state.status = '자동 진행 모드와 턴 수를 설정해 주세요.';
    state.error = '';
    render();
    scheduleSettingsSave(false);
  }

  function applyResume() {
    if (state.running) return;
    const resume = getResumeInfo();
    if (!resume) return;
    syncFormStateFromDOM();
    state.startTurn = resume.nextStartTurn;
    if (!(state.mode === MODE_SEQUENCE && state.sequenceOverflow === SEQ_OVERFLOW_SYNC)) {
      state.targetTurns = clampTurnCount(resume.remainingTurns);
    }
    state.phase = 'idle';
    state.error = '';
    state.status = `${resume.nextStartTurn}턴부터 남은 ${resume.remainingTurns}턴을 이어서 진행하도록 채웠습니다.`;
    render();
    scheduleSettingsSave(false);
  }

  function resetStartTurn() {
    if (state.running) return;
    syncFormStateFromDOM();
    state.startTurn = DEFAULT_START_TURN;
    const startTurnInput = document.getElementById('autopilot-start-turn');
    if (startTurnInput) startTurnInput.value = String(DEFAULT_START_TURN);
    updateLivePreviews();
    scheduleSettingsSave(false);
  }

  function insertTokenIntoField(targetId, token) {
    if (state.running || !targetId || !token) return;
    const field = document.getElementById(targetId);
    if (!field || typeof field.value !== 'string') return;
    const value = field.value;
    const start = typeof field.selectionStart === 'number' ? field.selectionStart : value.length;
    const end = typeof field.selectionEnd === 'number' ? field.selectionEnd : value.length;
    field.value = `${value.slice(0, start)}${token}${value.slice(end)}`;
    const caret = start + token.length;
    field.focus();
    try { field.setSelectionRange(caret, caret); } catch (error) {}
    scheduleSettingsSave();
    updateLivePreviews();
  }

  const FORM_FIELD_IDS = new Set([
    'autopilot-turns',
    'autopilot-start-turn',
    'autopilot-retries',
    'autopilot-message',
    'autopilot-fixed-overrides',
    'autopilot-sequence-text',
    'autopilot-sequence-delimiter',
    'autopilot-sequence-overflow',
    'autopilot-instructions',
    'autopilot-context-messages',
    'autopilot-include-persona',
    'autopilot-generated-ooc-enabled',
    'autopilot-generated-ooc-position',
    'autopilot-generated-ooc-template',
    'autopilot-generated-ooc-overrides',
  ]);

  function toggleGuide() {
    if (!state.running && !state.showGuide) {
      syncFormStateFromDOM();
      scheduleSettingsSave(false);
    }
    state.showGuide = !state.showGuide;
    render();
  }

  function bindEvents() {
    if (state.eventsBound) return;
    state.eventsBound = true;

    document.body.addEventListener('click', async (event) => {
      const target = event.target.closest('[data-action]');
      if (!target) return;
      const action = target.dataset.action;
      if (action === 'close') await closeUI();
      else if (action === 'toggle-guide') toggleGuide();
      else if (action === 'start') await startAutopilot();
      else if (action === 'stop') requestStop();
      else if (action === 'select-mode') selectMode(target.dataset.mode);
      else if (action === 'apply-resume') applyResume();
      else if (action === 'reset-start-turn') resetStartTurn();
      else if (action === 'insert-token') {
        insertTokenIntoField(target.dataset.target, target.dataset.token);
      }
    });

    document.body.addEventListener('pointerdown', startPanelDrag);
    document.addEventListener('pointermove', movePanel);
    document.addEventListener('pointerup', stopPanelDrag);
    document.addEventListener('pointercancel', stopPanelDrag);
    window.addEventListener('resize', applyPanelPosition);

    document.body.addEventListener('input', (event) => {
      if (!FORM_FIELD_IDS.has(event.target.id)) return;
      scheduleSettingsSave();
      updateLivePreviews();
    });

    document.body.addEventListener('change', (event) => {
      if (event.target.id === 'autopilot-turns' && !event.target.disabled) {
        event.target.value = String(clampTurnCount(event.target.value));
      } else if (event.target.id === 'autopilot-start-turn') {
        event.target.value = String(clampStartTurn(event.target.value));
      } else if (event.target.id === 'autopilot-retries') {
        event.target.value = String(clampRetryCount(event.target.value));
      } else if (event.target.id === 'autopilot-context-messages') {
        event.target.value = String(clampContextMessageCount(event.target.value));
      }
      if (FORM_FIELD_IDS.has(event.target.id)) {
        scheduleSettingsSave();
        updateLivePreviews();
      }
    });

    document.addEventListener('keydown', async (event) => {
      if (event.key === 'Escape') {
        if (state.showGuide) toggleGuide();
        else await closeUI();
      }
      if (event.key === 'Enter' && !state.running && !state.showGuide
        && ['autopilot-turns', 'autopilot-start-turn', 'autopilot-context-messages', 'autopilot-retries'].includes(event.target.id)) {
        event.preventDefault();
        await startAutopilot();
      }
    });
  }

  try {
    await loadSettings();
    bindEvents();

    state.chatButtonPart = await api.registerButton({
      name: PLUGIN_NAME,
      icon: '⏩',
      iconType: 'html',
      location: 'chat',
      id: CHAT_BUTTON_ID,
    }, () => openUI());

    await api.onUnload(async () => {
      state.stopRequested = true;
      state.sessionToken += 1;
      await flushSettingsSave();
      window.removeEventListener('resize', applyPanelPosition);
      const chatButtonId = state.chatButtonPart?.id || state.chatButtonPart || CHAT_BUTTON_ID;
      if (chatButtonId) await api.unregisterUIPart(chatButtonId);
    });

    console.log('[Autopilot] v1.7.2 loaded');
  } catch (error) {
    console.error('[Autopilot] 초기화에 실패했습니다.', error);
  }
})();
