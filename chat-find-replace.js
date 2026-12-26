//@name chat_find_replace
//@display-name 채팅 찾기/바꾸기
//@api 3.0
//@version 1.3.1
//@update-url https://raw.githubusercontent.com/sae-chi/RisuAIPlugin/refs/heads/main/chat-find-replace.js

(async () => {
  const api = globalThis.Risuai || globalThis.risuai;
  if (!api) {
    console.log("Risuai API was not found.");
    return;
  }

  const state = {
    chat: null,
    charIndex: -1,
    chatIndex: -1,
    messagePath: [],
    messages: [],
    matches: [],
    currentMatch: 0,
    theme: "light",
    scope: "current",
    showAllPreview: false,
    editingKey: null,
    editingMatch: null,
    viewingMatch: null,
    globalStats: { characterCount: 0, chatCount: 0 },
    translationStates: new Map(),
    translationTargets: new Map(),
    translationCacheEntries: null,
    openSessionId: 0,
    searchRunId: 0,
  };

  const foldLimit = 900;
  const searchDebounceMs = 300;
  const maxRenderedSearchResults = 80;
  let searchTimer = null;
  // Undo backup exists only for the lifetime of this plugin instance.
  let lastBackup = null;
  const textKeys = ["data", "content", "message", "text", "value"];
  const arrayKeys = ["message", "messages", "chat", "chats", "data", "history", "items"];

  const escapeHtml = (value) =>
    String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");

  const clone = (value) => JSON.parse(JSON.stringify(value));

  function stripHtmlAndMarkdownForMatch(text, stripThoughts = true) {
    let s = String(text ?? "");
    s = s.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ");
    s = s.replace(/<risu-style\b[^>]*>[\s\S]*?<\/risu-style>/gi, " ");
    s = s.replace(/<style-data\b[^>]*>(?:<\/style-data>)?/gi, " ");
    if (stripThoughts) {
      s = s.replace(/<Thoughts>[\s\S]*?<\/Thoughts>/gi, " ");
      s = s.replace(/<Thought>[\s\S]*?<\/Thought>/gi, " ");
      s = s.replace(/<details>\s*<summary>[^<]*<\/summary>[\s\S]*?<\/details>/gi, " ");
    }
    s = s.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, " ");
    s = s.replace(/<[^>]+>/g, " ");
    s = s
      .replace(/&amp;/gi, "&")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&quot;/gi, '"')
      .replace(/&#0*39;|&apos;|&#x0*27;/gi, "'")
      .replace(/&nbsp;/gi, " ");
    s = s.replace(/[*_~`#>|\\]+/g, " ");
    return s.replace(/\s+/g, " ").trim().toLowerCase();
  }

  function extractPlainTextRuns(text, maxRunLength = 0) {
    const stripped = String(text ?? "")
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "\n")
      .replace(/<Thoughts>[\s\S]*?<\/Thoughts>/gi, "\n")
      .replace(/<Thought>[\s\S]*?<\/Thought>/gi, "\n")
      .replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "\n")
      .replace(/\{\{[\s\S]*?\}\}/g, "\n")
      .replace(/<[^>]+>/g, "\n");

    const collectRuns = (source, splitRe) =>
      source
        .split(splitRe)
        .map((part) => part.trim())
        .filter(Boolean);

    const strictRuns = collectRuns(stripped, /[\r\n*_~`#[\]>\\|&<>"'“”‘’]+/);
    let runs = strictRuns;
    if (!runs.some((run) => run.length >= 12)) {
      const looseRuns = collectRuns(stripped, /[\r\n*_~`#[\]>\\|&<>]+/);
      runs = [...strictRuns, ...looseRuns];
    }
    if (!runs.length) {
      runs = collectRuns(String(text ?? "").replace(/<[^>]+>/g, "\n"), /[\r\n*_~`#[\]>\\|&<>"'“”‘’]+/);
    }

    const unique = [];
    const seen = new Set();
    for (const run of runs) {
      const clipped = maxRunLength > 0 && run.length > maxRunLength ? run.slice(0, maxRunLength).trim() : run;
      if (!clipped || seen.has(clipped)) continue;
      seen.add(clipped);
      unique.push(clipped);
    }
    return unique;
  }

  function extractCacheSearchAnchors(text, maxCount = 3, maxRunLength = 64) {
    const unique = extractPlainTextRuns(text, maxRunLength);
    const preferred = unique.filter((r) => r.length >= 16).sort((a, b) => b.length - a.length);
    const medium = unique.filter((r) => r.length >= 8 && r.length < 16).sort((a, b) => b.length - a.length);
    const tiny = unique.filter((r) => r.length >= 4 && r.length < 8).sort((a, b) => b.length - a.length);
    const ordered = [...preferred, ...medium, ...tiny];

    const picked = [];
    for (const candidate of ordered) {
      if (picked.some((existing) => existing.includes(candidate) || candidate.includes(existing))) continue;
      picked.push(candidate);
      if (picked.length >= maxCount) break;
    }
    if (!picked.length && unique.length) {
      picked.push(unique.slice().sort((a, b) => b.length - a.length)[0]);
    }
    return picked;
  }

  function scoreTranslationCacheCandidate(baseText, candidateKey) {
    if (typeof candidateKey !== "string" || !candidateKey) return 0;
    const msgFull = stripHtmlAndMarkdownForMatch(baseText, false);
    const keyFull = stripHtmlAndMarkdownForMatch(candidateKey, false);
    if (msgFull && msgFull === keyFull) return 1000;

    const msgBody = stripHtmlAndMarkdownForMatch(baseText, true);
    const keyBody = stripHtmlAndMarkdownForMatch(candidateKey, true);
    if (msgBody && msgBody === keyBody) return 950;

    const a = msgBody || msgFull;
    const b = keyBody || keyFull;
    if (!a || !b) return 0;

    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    if (b.includes(a) && (a.length >= 12 || ratio >= 0.65) && ratio >= 0.35) {
      return 700 + Math.round(ratio * 200);
    }
    if (a.includes(b) && (b.length >= 20 || ratio >= 0.65) && ratio >= 0.2) {
      return 650 + Math.round(ratio * 200);
    }

    const runs = extractCacheSearchAnchors(baseText, 12, 0)
      .map((r) => r.replace(/\s+/g, " ").trim().toLowerCase())
      .filter((r) => r.length >= 8);
    if (!runs.length) return 0;

    let totalChars = 0;
    let matchedChars = 0;
    for (const run of runs) {
      totalChars += run.length;
      if (b.includes(run)) matchedChars += run.length;
    }
    const msgCoverage = totalChars > 0 ? matchedChars / totalChars : 0;
    const keyCoverage = Math.min(1, matchedChars / b.length);

    if ((matchedChars >= 24 || matchedChars === totalChars) && msgCoverage >= 0.65 && keyCoverage >= 0.35 && b.length <= Math.max(a.length * 2.5 + 200, 260)) {
      return 400 + Math.round(msgCoverage * 200) + Math.round(ratio * 100);
    }
    if (matchedChars >= 32 && keyCoverage >= 0.55 && a.length >= b.length * 0.5) {
      return 400 + Math.round(keyCoverage * 200) + Math.round(ratio * 100);
    }
    return 0;
  }

  async function lookupMessageTranslationCache(text, options = {}) {
    const rawText = String(text ?? "");
    if (!rawText.trim()) return { found: false, text: null };

    const exactCandidates = [];
    const addCandidate = (value) => {
      if (typeof value !== "string" || !value) return;
      if (!exactCandidates.includes(value)) exactCandidates.push(value);
    };

    let baseText = rawText;
    if (options.allowCbsParse && baseText.includes("{{") && typeof api.parseRisuChat === "function") {
      try {
        const chatRole = options.rawRole || (options.role === "assistant" ? "char" : options.role);
        const parsed = await api.parseRisuChat(baseText, {
          messageIndex: options.messageIndex,
          role: chatRole,
          cbsConditions: { firstmsg: false, chatRole },
          runVar: false,
          rmVar: true,
          processRegex: false,
        });
        if (typeof parsed === "string" && parsed) {
          baseText = parsed;
          addCandidate(parsed);
        }
      } catch (error) {
        console.warn("[Chat Find & Replace] 메시지 CBS 해석 건너뜀:", error);
      }
    }

    addCandidate(rawText);
    addCandidate(baseText.trim());
    addCandidate(rawText.trim());

    const hasGet = typeof api.getTranslationCache === "function";
    const hasSearch = typeof api.searchTranslationCache === "function";
    if (!hasGet && !hasSearch) {
      throw new Error("번역 캐시 API를 지원하지 않는 RisuAI 버전입니다.");
    }

    let apiWorked = false;
    let lastError = null;

    if (hasGet) {
      for (const key of exactCandidates) {
        try {
          const cached = await api.getTranslationCache(key);
          apiWorked = true;
          if (typeof cached === "string" && cached.trim().length > 0) {
            return { found: true, text: cached };
          }
        } catch (error) {
          console.warn("[Chat Find & Replace] getTranslationCache 오류:", error);
          lastError = error;
          break;
        }
      }
    }

    if (hasSearch) {
      const anchors = extractCacheSearchAnchors(baseText, 3);
      const baseLen = stripHtmlAndMarkdownForMatch(baseText, true).length || baseText.length;
      for (const anchor of anchors) {
        let results;
        try {
          results = await api.searchTranslationCache(anchor);
          apiWorked = true;
        } catch (error) {
          console.warn("[Chat Find & Replace] searchTranslationCache 오류:", error);
          lastError = error;
          break;
        }
        if (!Array.isArray(results) || !results.length) continue;
        let best = null;
        for (const item of results) {
          if (!item || typeof item.value !== "string" || !item.value.trim()) continue;
          const score = scoreTranslationCacheCandidate(baseText, item.key);
          if (score <= 0) continue;
          const diff = Math.abs((stripHtmlAndMarkdownForMatch(item.key, true).length || item.key.length) - baseLen);
          if (!best || score > best.score || (score === best.score && diff < best.diff)) {
            best = { value: item.value, score, diff };
          }
        }
        if (best) return { found: true, text: best.value };
      }
    }

    if (!apiWorked && lastError) {
      throw new Error(`번역 캐시 조회 실패: ${lastError?.message || String(lastError)}`);
    }
    return { found: false, text: null };
  }

  function getMessageTransKey(info) {
    if (state.scope === "global" || info.characterIndex != null) {
      return `global:${info.characterIndex}:${info.chatIndex}:${info.messageIndex}`;
    }
    return `current:${state.charIndex}:${state.chatIndex}:${info.messageIndex}`;
  }

  function getTranslationState(transKey, sourceText) {
    const existing = state.translationStates.get(transKey);
    if (existing && existing.sourceText === sourceText) return existing;
    const fresh = { status: "idle", text: null, showingTranslated: false, sourceText };
    state.translationStates.set(transKey, fresh);
    return fresh;
  }

  function describeTransButton(transState, isModal = false) {
    if (!transState || transState.status === "loading") {
      return {
        label: isModal ? "캐시 조회 중..." : "조회 중",
        disabled: true,
        active: false,
        busy: true,
        title: "번역 캐시를 조회하는 중입니다.",
      };
    }
    if (transState.status === "missing") {
      return {
        label: "캐시 없음",
        disabled: true,
        active: false,
        busy: false,
        title: "이 메시지의 저장된 번역 캐시가 없습니다.",
      };
    }
    if (transState.showingTranslated) {
      return {
        label: isModal ? "원문 보기" : "원문",
        disabled: false,
        active: true,
        busy: false,
        title: "원문으로 전환",
      };
    }
    return {
      label: isModal ? "번역 보기" : "번역",
      disabled: false,
      active: false,
      busy: false,
      title: "번역 캐시로 전환",
    };
  }

  function applyTransButtonEl(button, transState, isModal = false) {
    if (!button) return;
    const desc = describeTransButton(transState, isModal);
    button.textContent = desc.label;
    button.disabled = desc.disabled;
    button.classList.toggle("active", desc.active);
    button.setAttribute("aria-pressed", String(desc.active));
    if (desc.busy) button.setAttribute("aria-busy", "true");
    else button.removeAttribute("aria-busy");
    button.title = desc.title;
  }

  function getByPath(root, path) {
    return path.reduce((target, key) => (target == null ? undefined : target[key]), root);
  }

  function scoreMessageArray(value) {
    if (!Array.isArray(value) || value.length === 0) return 0;
    let score = 0;

    for (const item of value.slice(0, 30)) {
      if (typeof item === "string") {
        score += item.length > 0 ? 1 : 0;
        continue;
      }

      if (!item || typeof item !== "object") continue;
      if ("role" in item) score += 2;
      if ("time" in item || "sendTime" in item || "date" in item) score += 1;

      for (const key of textKeys) {
        if (typeof item[key] === "string") score += 4;
      }
    }

    return score;
  }

  function findMessageArray(root) {
    if (Array.isArray(root)) return { path: [], messages: root };
    // RisuAI's message array is authoritative, including when it is empty.
    if (Array.isArray(root?.message)) return { path: ["message"], messages: root.message };

    const queue = [{ value: root, path: [], depth: 0 }];
    let best = null;

    while (queue.length) {
      const item = queue.shift();
      if (!item || !item.value || typeof item.value !== "object" || item.depth > 4) continue;

      const keys = Object.keys(item.value);
      const orderedKeys = [
        ...arrayKeys.filter((key) => keys.includes(key)),
        ...keys.filter((key) => !arrayKeys.includes(key)),
      ];

      for (const key of orderedKeys) {
        // Memory summaries are metadata, never chat message candidates.
        if (/^(?:hypaV\d+Data|supaMemoryData|lastMemory)$/i.test(key)) continue;
        const child = item.value[key];
        const path = [...item.path, key];
        const score = scoreMessageArray(child);

        if (score > 0 && (!best || score > best.score)) {
          best = { path, messages: child, score };
        }

        if (child && typeof child === "object" && !Array.isArray(child)) {
          queue.push({ value: child, path, depth: item.depth + 1 });
        }
      }
    }

    return best ? { path: best.path, messages: best.messages } : null;
  }

  function getMessageTextRef(message) {
    if (typeof message === "string") return { key: null, value: message };
    if (!message || typeof message !== "object") return null;

    for (const key of textKeys) {
      if (typeof message[key] === "string") return { key, value: message[key] };
    }

    return null;
  }

  function getRole(message) {
    if (!message || typeof message !== "object") return "unknown";
    const raw = String(message.role || message.type || "").toLowerCase();
    if (raw.includes("user")) return "user";
    if (raw.includes("char") || raw.includes("assistant") || raw.includes("bot")) return "assistant";
    if (raw.includes("system")) return "system";
    return "unknown";
  }

  function roleLabel(role) {
    if (role === "user") return "사용자";
    if (role === "assistant") return "캐릭터";
    return "";
  }

  function buildMatcher(findText, options) {
    if (!findText) return null;

    const escaped = findText.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = options.useRegex ? findText : escaped;
    const flags = (options.caseSensitive ? "g" : "gi") +
      (options.useRegex && options.multiline ? "m" : "") +
      (options.useRegex && options.dotAll ? "s" : "");
    try {
      return new RegExp(pattern, flags);
    } catch (error) {
      throw new Error(`정규식이 올바르지 않습니다: ${error.message}`);
    }
  }

  function roleAllowed(role, options) {
    if (role === "user") return options.includeUser;
    if (role === "assistant") return options.includeAssistant;
    return false;
  }

  function collectMatches(findText, options) {
    const matcher = buildMatcher(findText, options);
    if (!matcher) return [];
    const range = readRange();
    if (range.error) throw new Error(range.error);
    if (range.empty) return [];

    const matches = [];
    state.messages.slice(range.startIndex, range.endIndex).forEach((message, offset) => {
      const messageIndex = range.startIndex + offset;
      const role = getRole(message);
      if (!roleAllowed(role, options)) return;

      const textRef = getMessageTextRef(message);
      if (!textRef) return;

      let match;
      const ranges = [];
      matcher.lastIndex = 0;
      while ((match = matcher.exec(textRef.value)) !== null) {
        ranges.push({
          start: match.index,
          end: match.index + match[0].length,
        });

        if (match[0].length === 0) matcher.lastIndex += 1;
      }

      if (ranges.length) {
        const textRef = getMessageTextRef(message);
        matches.push({
          messageIndex,
          role,
          rawRole: message?.role,
          ranges,
          count: ranges.length,
          text: textRef ? textRef.value : "",
          label: `#${messageIndex + 1} - ${roleLabel(role)}`,
          fullKey: `current:${messageIndex}`,
        });
      }
    });

    return matches;
  }

  function collectMatchesFromMessages(messages, findText, options, meta) {
    const matcher = buildMatcher(findText, options);
    if (!matcher) return [];

    const matches = [];
    messages.forEach((message, messageIndex) => {
      const role = getRole(message);
      if (!roleAllowed(role, options)) return;

      const textRef = getMessageTextRef(message);
      if (!textRef) return;

      let match;
      const ranges = [];
      matcher.lastIndex = 0;
      while ((match = matcher.exec(textRef.value)) !== null) {
        ranges.push({
          start: match.index,
          end: match.index + match[0].length,
        });

        if (match[0].length === 0) matcher.lastIndex += 1;
      }

      if (ranges.length) {
        matches.push({
          ...meta,
          messageIndex,
          role,
          rawRole: message?.role,
          ranges,
          count: ranges.length,
          text: textRef.value,
          label: `${meta.characterName || "이름 없음"} · 채팅 #${(meta.chatIndex ?? 0) + 1} · 메시지 #${messageIndex + 1} - ${roleLabel(role)}`,
          fullKey: `global:${meta.characterIndex}:${meta.chatIndex}:${messageIndex}`,
        });
      }
    });

    return matches;
  }

  function getCharacterName(character, index) {
    return (
      character?.name ||
      character?.charName ||
      character?.nickname ||
      character?.data?.name ||
      `캐릭터 #${index + 1}`
    );
  }

  function findChatList(character) {
    if (!character || typeof character !== "object") return [];

    const preferredKeys = ["chats", "chat", "chatList", "chatHistory", "histories"];
    for (const key of preferredKeys) {
      const value = character[key];
      if (Array.isArray(value) && value.some((item) => findMessageArray(item))) {
        return value;
      }
    }

    const queue = [{ value: character, depth: 0 }];
    while (queue.length) {
      const item = queue.shift();
      if (!item.value || typeof item.value !== "object" || item.depth > 3) continue;

      for (const value of Object.values(item.value)) {
        if (Array.isArray(value) && value.some((entry) => findMessageArray(entry))) {
          return value;
        }
        if (value && typeof value === "object" && !Array.isArray(value)) {
          queue.push({ value, depth: item.depth + 1 });
        }
      }
    }

    return [];
  }

  async function loadChatsForCharacter(character, characterIndex) {
    const fromDatabase = findChatList(character);
    if (fromDatabase.length) return fromDatabase;

    const chats = [];
    let misses = 0;
    for (let chatIndex = 0; chatIndex < 100 && misses < 5; chatIndex += 1) {
      let chat = null;
      try {
        chat = await api.getChatFromIndex(characterIndex, chatIndex);
      } catch {
        chat = null;
      }
      if (chat && findMessageArray(chat)) {
        chats.push(chat);
        misses = 0;
      } else {
        misses += 1;
      }
    }

    return chats;
  }

  async function collectGlobalMatches(findText, options) {
    if (!buildMatcher(findText, options)) return [];
    const db = await api.getDatabase(["characters"]);
    const characters = Array.isArray(db?.characters) ? db.characters : [];
    const matches = [];
    let searchedChats = 0;

    for (let characterIndex = 0; characterIndex < characters.length; characterIndex += 1) {
      const character = characters[characterIndex];
      const characterName = getCharacterName(character, characterIndex);
      const chats = await loadChatsForCharacter(character, characterIndex);

      for (let chatIndex = 0; chatIndex < chats.length; chatIndex += 1) {
        const chat = chats[chatIndex];
        const found = findMessageArray(chat);
        if (!found) continue;

        searchedChats += 1;
        matches.push(
          ...collectMatchesFromMessages(found.messages, findText, options, {
            characterIndex,
            characterName,
            chatIndex,
          })
        );
      }
    }

    state.globalStats = {
      characterCount: characters.length,
      chatCount: searchedChats,
    };

    return matches;
  }

  function findRangesInText(text, matcher) {
    const ranges = [];
    let match;
    matcher.lastIndex = 0;
    while ((match = matcher.exec(text)) !== null) {
      ranges.push({
        start: match.index,
        end: match.index + match[0].length,
      });
      if (match[0].length === 0) matcher.lastIndex += 1;
    }
    return ranges;
  }

  function extractIndexTokens(normText) {
    const tokens = new Set();
    if (!normText) return tokens;
    const parts = normText.split(/[^a-z0-9가-힣\u3040-\u30ff\u4e00-\u9fff]+/i).filter(Boolean);
    for (const part of parts) {
      if (part.length >= 4 && part.length <= 24) {
        tokens.add(part);
      } else if (part.length > 12) {
        for (let i = 0; i + 4 <= part.length && tokens.size < 24; i += 8) {
          tokens.add(part.slice(i, i + 4));
        }
      }
      if (tokens.size >= 24) break;
    }
    return tokens;
  }

  async function getAllTranslationCacheEntries() {
    if (Array.isArray(state.translationCacheEntries)) {
      return state.translationCacheEntries;
    }
    if (typeof api.searchTranslationCache !== "function") {
      throw new Error("번역 캐시 검색 API를 지원하지 않는 RisuAI 버전입니다.");
    }
    let raw;
    try {
      raw = await api.searchTranslationCache("");
    } catch (error) {
      throw new Error(`번역 캐시를 불러오지 못했습니다: ${error?.message || String(error)}`);
    }
    const entries = Array.isArray(raw)
      ? raw.filter((item) => item && typeof item.key === "string" && item.key.length > 0 && typeof item.value === "string" && item.value.trim().length > 0)
      : [];
    state.translationCacheEntries = entries;
    return entries;
  }

  function buildMatchingCacheIndex(allEntries, findText, options) {
    const matcher = buildMatcher(findText, options);
    if (!matcher) return null;

    const list = [];
    const byExactKey = new Map();
    const byNormFull = new Map();
    const byNormBody = new Map();
    const tokenBuckets = new Map();

    const pushBucket = (map, key, entry) => {
      if (!key) return;
      let arr = map.get(key);
      if (!arr) {
        arr = [];
        map.set(key, arr);
      }
      arr.push(entry);
    };

    for (const raw of allEntries) {
      const ranges = findRangesInText(raw.value, matcher);
      if (!ranges.length) continue;

      const normFull = stripHtmlAndMarkdownForMatch(raw.key, false);
      const normBody = stripHtmlAndMarkdownForMatch(raw.key, true);
      const entry = {
        key: raw.key,
        value: raw.value,
        ranges,
        normFull,
        normBody,
        len: (normBody || normFull || raw.key).length,
      };
      list.push(entry);

      if (!byExactKey.has(raw.key)) byExactKey.set(raw.key, entry);
      const trimmedKey = raw.key.trim();
      if (trimmedKey && !byExactKey.has(trimmedKey)) byExactKey.set(trimmedKey, entry);

      pushBucket(byNormFull, normFull, entry);
      pushBucket(byNormBody, normBody, entry);

      for (const token of extractIndexTokens(normBody || normFull)) {
        let set = tokenBuckets.get(token);
        if (!set) {
          set = new Set();
          tokenBuckets.set(token, set);
        }
        set.add(entry);
      }
    }

    if (!list.length) return null;
    return { list, byExactKey, byNormFull, byNormBody, tokenBuckets };
  }

  async function matchMessageAgainstCacheIndex(cacheIndex, text, options = {}) {
    const rawText = String(text ?? "");
    if (!rawText.trim() || !cacheIndex) return null;

    let baseText = rawText;
    if (options.allowCbsParse && baseText.includes("{{") && typeof api.parseRisuChat === "function") {
      try {
        const chatRole = options.rawRole || (options.role === "assistant" ? "char" : options.role);
        const parsed = await api.parseRisuChat(baseText, {
          messageIndex: options.messageIndex,
          role: chatRole,
          cbsConditions: { firstmsg: false, chatRole },
          runVar: false,
          rmVar: true,
          processRegex: false,
        });
        if (typeof parsed === "string" && parsed) baseText = parsed;
      } catch (error) {
        console.warn("[Chat Find & Replace] 메시지 CBS 해석 건너뜀:", error);
      }
    }

    for (const exact of [baseText, rawText, baseText.trim(), rawText.trim()]) {
      if (exact && cacheIndex.byExactKey.has(exact)) {
        return cacheIndex.byExactKey.get(exact);
      }
    }

    const msgFull = stripHtmlAndMarkdownForMatch(baseText, false);
    if (msgFull && cacheIndex.byNormFull.has(msgFull)) {
      return cacheIndex.byNormFull.get(msgFull)[0];
    }

    const msgBody = stripHtmlAndMarkdownForMatch(baseText, true);
    if (msgBody && cacheIndex.byNormBody.has(msgBody)) {
      return cacheIndex.byNormBody.get(msgBody)[0];
    }

    let candidates;
    if (cacheIndex.list.length <= 40) {
      candidates = cacheIndex.list;
    } else {
      const seen = new Set();
      for (const token of extractIndexTokens(msgBody || msgFull)) {
        const bucket = cacheIndex.tokenBuckets.get(token);
        if (!bucket) continue;
        for (const entry of bucket) seen.add(entry);
      }
      candidates = seen;
    }

    const baseLen = (msgBody || msgFull || baseText).length;
    let best = null;
    for (const entry of candidates) {
      const score = scoreTranslationCacheCandidate(baseText, entry.key);
      if (score <= 0) continue;
      const diff = Math.abs(entry.len - baseLen);
      if (!best || score > best.score || (score === best.score && diff < best.diff)) {
        best = { entry, score, diff };
      }
    }
    return best ? best.entry : null;
  }

  async function collectTranslationMatchesFromMessages(messages, cacheIndex, options, meta = null, startOffset = 0) {
    if (!cacheIndex) return [];
    const matches = [];
    for (let offset = 0; offset < messages.length; offset += 1) {
      const messageIndex = startOffset + offset;
      const message = messages[offset];
      const role = getRole(message);
      if (!roleAllowed(role, options)) continue;

      const textRef = getMessageTextRef(message);
      if (!textRef || !textRef.value.trim()) continue;

      const hit = await matchMessageAgainstCacheIndex(cacheIndex, textRef.value, {
        allowCbsParse: !meta,
        messageIndex,
        role,
        rawRole: message?.role,
      });
      if (!hit) continue;

      const matchObj = {
        ...(meta || {}),
        messageIndex,
        role,
        rawRole: message?.role,
        ranges: [],
        count: hit.ranges.length,
        text: textRef.value,
        matchedInTranslation: true,
        translationText: hit.value,
        translationRanges: hit.ranges,
        label: meta
          ? `${meta.characterName || "이름 없음"} · 채팅 #${(meta.chatIndex ?? 0) + 1} · 메시지 #${messageIndex + 1} - ${roleLabel(role)}`
          : `#${messageIndex + 1} - ${roleLabel(role)}`,
        fullKey: meta
          ? `global:${meta.characterIndex}:${meta.chatIndex}:${messageIndex}`
          : `current:${messageIndex}`,
      };
      const transKey = getMessageTransKey(matchObj);
      state.translationStates.set(transKey, {
        status: "found",
        text: hit.value,
        showingTranslated: true,
        sourceText: textRef.value,
      });
      matches.push(matchObj);
    }
    return matches;
  }

  async function collectCurrentTranslationMatches(findText, options) {
    if (!buildMatcher(findText, options)) return [];
    const range = readRange();
    if (range.error) throw new Error(range.error);
    if (range.empty) return [];

    const allEntries = await getAllTranslationCacheEntries();
    const cacheIndex = buildMatchingCacheIndex(allEntries, findText, options);
    if (!cacheIndex) return [];

    return collectTranslationMatchesFromMessages(
      state.messages.slice(range.startIndex, range.endIndex),
      cacheIndex,
      options,
      null,
      range.startIndex
    );
  }

  async function collectGlobalTranslationMatches(findText, options) {
    if (!buildMatcher(findText, options)) return [];
    const allEntries = await getAllTranslationCacheEntries();
    const cacheIndex = buildMatchingCacheIndex(allEntries, findText, options);

    const db = await api.getDatabase(["characters"]);
    const characters = Array.isArray(db?.characters) ? db.characters : [];
    const matches = [];
    let searchedChats = 0;

    for (let characterIndex = 0; characterIndex < characters.length; characterIndex += 1) {
      const character = characters[characterIndex];
      const characterName = getCharacterName(character, characterIndex);
      const chats = await loadChatsForCharacter(character, characterIndex);

      for (let chatIndex = 0; chatIndex < chats.length; chatIndex += 1) {
        const chat = chats[chatIndex];
        const found = findMessageArray(chat);
        if (!found) continue;

        searchedChats += 1;
        if (!cacheIndex) continue;
        matches.push(
          ...(await collectTranslationMatchesFromMessages(found.messages, cacheIndex, options, {
            characterIndex,
            characterName,
            chatIndex,
          }))
        );
      }
    }

    state.globalStats = {
      characterCount: characters.length,
      chatCount: searchedChats,
    };

    return matches;
  }

  function highlightRanges(text, ranges) {
    let html = "";
    let cursor = 0;

    for (const range of ranges) {
      html += escapeHtml(text.slice(cursor, range.start));
      html += range.start === range.end
        ? '<mark class="zeroWidthMatch" title="빈 문자열 일치" aria-label="빈 문자열 일치"></mark>'
        : `<mark>${escapeHtml(text.slice(range.start, range.end))}</mark>`;
      cursor = range.end;
    }

    html += escapeHtml(text.slice(cursor));
    return html;
  }

  function buildSearchExcerpt(text, ranges, contextSize = 80) {
    if (!ranges.length) return escapeHtml(text);

    const windows = ranges
      .map((range) => ({
        start: Math.max(0, range.start - contextSize),
        end: Math.min(text.length, range.end + contextSize),
      }))
      .sort((a, b) => a.start - b.start);

    const merged = [];
    for (const window of windows) {
      const prev = merged[merged.length - 1];
      if (prev && window.start <= prev.end + 12) {
        prev.end = Math.max(prev.end, window.end);
      } else {
        merged.push({ ...window });
      }
    }

    return merged
      .map((window) => {
        const visibleRanges = ranges
          .filter((range) => range.start === range.end
            ? range.start >= window.start && range.start <= window.end
            : range.end > window.start && range.start < window.end)
          .map((range) => ({
            start: Math.max(range.start, window.start) - window.start,
            end: Math.min(range.end, window.end) - window.start,
          }));
        const prefix = window.start > 0 ? "... " : "";
        const suffix = window.end < text.length ? " ..." : "";
        return prefix + highlightRanges(text.slice(window.start, window.end), visibleRanges) + suffix;
      })
      .join("\n\n");
  }

  function renderSnippet(html, plainText, showButton = true) {
    const shouldFold = String(plainText).length > foldLimit;
    const foldedClass = shouldFold ? " folded" : "";
    const button = showButton ? '<button class="foldToggle" type="button">더 보기</button>' : "";
    return `<span class="snippet${foldedClass}">${html}</span>${button}`;
  }

  function bindFoldToggles(root) {
    root.querySelectorAll(".foldToggle").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const card = button.closest("[data-chat-message]");
        if (!card) return;
        const messageIndex = Number(card.dataset.chatMessage);
        const message = state.messages[messageIndex];
        openFullTextModal({
          messageIndex,
          role: getRole(message),
          rawRole: message?.role,
          text: getMessageTextRef(message)?.value ?? "",
          ranges: [],
        });
      });
    });
  }

  function syncCardTranslationView(transKey) {
    const target = state.translationTargets.get(transKey);
    if (!target) return;
    const transState = getTranslationState(transKey, target.text);
    const list = document.getElementById("matchList");
    if (!list) return;
    const cards = Array.from(list.querySelectorAll(".match")).filter((el) => el.dataset.transKey === transKey);
    for (const card of cards) {
      card.classList.toggle("translated", transState.showingTranslated);
      const metaEl = card.querySelector(".meta");
      if (metaEl && metaEl.dataset.baseMeta != null) {
        metaEl.textContent = metaEl.dataset.baseMeta + (transState.showingTranslated ? " · 번역본" : "");
      }
      const snippet = card.querySelector(".snippet");
      if (snippet) {
        if (transState.showingTranslated && typeof transState.text === "string") {
          if (target.mode === "search" && target.matchedInTranslation) {
            const resultHtml = buildSearchExcerpt(transState.text, target.translationRanges || []);
            const resultText = resultHtml.replace(/<[^>]+>/g, "");
            snippet.innerHTML = resultHtml;
            snippet.classList.toggle("folded", resultText.length > foldLimit);
          } else {
            snippet.textContent = transState.text;
            snippet.classList.toggle("folded", transState.text.length > foldLimit);
          }
        } else if (target.mode === "search" && !target.matchedInTranslation) {
          const resultHtml = buildSearchExcerpt(target.text, target.ranges || []);
          const resultText = resultHtml.replace(/<[^>]+>/g, "");
          snippet.innerHTML = resultHtml;
          snippet.classList.toggle("folded", resultText.length > foldLimit);
        } else {
          const plain = target.text || "(empty)";
          snippet.textContent = plain;
          snippet.classList.toggle("folded", plain.length > foldLimit);
        }
      }
      applyTransButtonEl(card.querySelector(".transToggle"), transState, false);
    }
  }

  function syncFullTextModal(resetScroll = false) {
    const match = state.viewingMatch;
    const modal = document.getElementById("fullTextModal");
    if (!match || !modal || !modal.open) return;
    const transKey = getMessageTransKey(match);
    const origText = match.text ?? "";
    const transState = getTranslationState(transKey, origText);
    const baseLabel = match.label || `#${match.messageIndex + 1} - ${roleLabel(match.role)}`;
    document.getElementById("fullTextModalTitle").textContent =
      `전체 보기 · ${baseLabel}${transState.showingTranslated ? " · 번역본" : ""}`;
    const content = document.getElementById("fullTextModalContent");
    if (transState.showingTranslated && typeof transState.text === "string") {
      if (match.matchedInTranslation) {
        content.innerHTML = highlightRanges(transState.text, match.translationRanges || []);
      } else {
        content.textContent = transState.text;
      }
    } else if (!match.matchedInTranslation) {
      content.innerHTML = highlightRanges(origText, match.ranges || []);
    } else {
      content.textContent = origText;
    }
    applyTransButtonEl(document.getElementById("fullTextTransBtn"), transState, true);
    const editBtn = document.getElementById("fullTextEditBtn");
    if (editBtn) editBtn.textContent = transState.showingTranslated ? "원문 직접 수정" : "직접 수정";
    if (resetScroll) content.scrollTop = 0;
  }

  async function toggleTranslationByKey(transKey) {
    const target = state.translationTargets.get(transKey);
    if (!target) return;
    const transState = getTranslationState(transKey, target.text);
    if (transState.status === "loading" || transState.status === "missing") return;

    if (transState.status === "found") {
      transState.showingTranslated = !transState.showingTranslated;
      syncCardTranslationView(transKey);
      syncFullTextModal(false);
      return;
    }

    const sessionId = state.openSessionId;
    transState.status = "loading";
    syncCardTranslationView(transKey);
    syncFullTextModal(false);

    try {
      const result = await lookupMessageTranslationCache(target.text, {
        allowCbsParse: target.allowCbsParse,
        messageIndex: target.messageIndex,
        role: target.role,
        rawRole: target.rawRole,
      });
      if (sessionId !== state.openSessionId) return;
      if (state.translationStates.get(transKey) !== transState) return;
      if (result.found) {
        transState.status = "found";
        transState.text = result.text;
        transState.showingTranslated = true;
      } else {
        transState.status = "missing";
        transState.text = null;
        transState.showingTranslated = false;
      }
    } catch (error) {
      console.error("[Chat Find & Replace] 번역 캐시 조회 실패:", error);
      if (sessionId !== state.openSessionId) return;
      if (state.translationStates.get(transKey) !== transState) return;
      transState.status = "error";
      transState.showingTranslated = false;
      renderStatus(error?.message || "번역 캐시 조회에 실패했습니다.", "error");
    }

    syncCardTranslationView(transKey);
    syncFullTextModal(false);
  }

  function bindTranslationToggles(root) {
    root.querySelectorAll(".transToggle[data-trans-key]").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const transKey = button.dataset.transKey;
        if (transKey) toggleTranslationByKey(transKey);
      });
    });
  }

  function openFullTextModal(match) {
    state.viewingMatch = match;
    const transKey = getMessageTransKey(match);
    if (!state.translationTargets.has(transKey)) {
      state.translationTargets.set(transKey, {
        transKey,
        mode: match.ranges?.length || match.matchedInTranslation ? "search" : "preview",
        text: match.text ?? "",
        ranges: match.ranges || [],
        matchedInTranslation: !!match.matchedInTranslation,
        translationRanges: match.translationRanges || [],
        role: match.role,
        rawRole: match.rawRole,
        messageIndex: match.messageIndex,
        allowCbsParse: state.scope === "current" && match.characterIndex == null,
      });
    }
    const modal = document.getElementById("fullTextModal");
    document.body.classList.add("viewingFullText");
    modal.showModal();
    syncFullTextModal(true);
  }

  function closeFullTextModal() {
    document.getElementById("fullTextModal").close();
    state.viewingMatch = null;
  }

  function editFullTextMessage() {
    const match = state.viewingMatch;
    if (!match) return;
    closeFullTextModal();
    openEditModal(match);
  }

  function scrollFullText(toBottom) {
    const content = document.getElementById("fullTextModalContent");
    content.scrollTo({ top: toBottom ? content.scrollHeight : 0, behavior: "smooth" });
  }

  function openEditModal(match) {
    state.editingMatch = match;
    state.editingKey = match.fullKey || `${match.messageIndex}`;

    const modal = document.getElementById("editModal");
    const title = document.getElementById("editModalTitle");
    const area = document.getElementById("editModalText");

    title.textContent = match.label || `#${match.messageIndex + 1} - ${roleLabel(match.role)}`;
    area.value = match.text || "";
    document.body.classList.add("editingMessage");
    modal.classList.add("open");
    area.focus({ preventScroll: true });
  }

  function closeEditModal() {
    state.editingMatch = null;
    state.editingKey = null;
    document.getElementById("editModal").classList.remove("open");
    document.body.classList.remove("editingMessage");
  }

  async function saveEditModal() {
    const match = state.editingMatch;
    if (!match) {
      renderStatus("수정할 메시지를 찾지 못했습니다.", "error");
      return;
    }

    try {
      await saveEditedMatch(match, document.getElementById("editModalText").value);
      closeEditModal();
      if (state.scope === "current") await refreshChat();
      await runSearch();
      renderStatus("메시지를 직접 수정했습니다.", "success");
    } catch (error) {
      renderStatus(`수정 실패: ${error.message}`, "error");
    }
  }

  function scrollResults(toBottom) {
    const results = document.querySelector(".results");
    const page = document.scrollingElement || document.documentElement;
    const target =
      results && results.scrollHeight > results.clientHeight + 2
        ? results
        : page;

    target.scrollTo({
      top: toBottom ? target.scrollHeight : 0,
      behavior: "smooth",
    });
  }

  function countOccurrences(text, findText, options) {
    const matcher = buildMatcher(findText, options);
    if (!matcher) return 0;

    let count = 0;
    let match;
    matcher.lastIndex = 0;
    while ((match = matcher.exec(text)) !== null) {
      count += 1;
      if (match[0].length === 0) matcher.lastIndex += 1;
    }

    return count;
  }

  async function refreshChat() {
    state.charIndex = await api.getCurrentCharacterIndex();
    state.chatIndex = await api.getCurrentChatIndex();
    state.chat = await api.getChatFromIndex(state.charIndex, state.chatIndex);

    const found = findMessageArray(state.chat);
    if (!found) throw new Error("현재 채팅에서 메시지 목록을 찾지 못했습니다.");

    state.messagePath = found.path;
    state.messages = found.messages;
    return state.messages.length;
  }

  async function saveChat(nextChat, summary) {
    const backup = {
      savedAt: new Date().toISOString(),
      charIndex: state.charIndex,
      chatIndex: state.chatIndex,
      chat: clone(state.chat),
      summary,
    };

    await api.setChatToIndex(backup.charIndex, backup.chatIndex, nextChat);
    lastBackup = backup;
    state.chat = nextChat;
    state.messages = getByPath(nextChat, state.messagePath);
  }

  async function saveEditedMatch(match, nextText) {
    if (state.scope === "global") {
      const chat = await api.getChatFromIndex(match.characterIndex, match.chatIndex);
      const found = findMessageArray(chat);
      if (!found) throw new Error("수정할 채팅 메시지를 찾지 못했습니다.");

      const nextChat = clone(chat);
      const nextMessages = getByPath(nextChat, found.path);
      const target = nextMessages[match.messageIndex];
      const textRef = getMessageTextRef(target);
      if (!textRef) throw new Error("수정할 메시지 텍스트를 찾지 못했습니다.");

      if (textRef.key === null) nextMessages[match.messageIndex] = nextText;
      else target[textRef.key] = nextText;

      await api.setChatToIndex(match.characterIndex, match.chatIndex, nextChat);
      return;
    }

    const nextChat = clone(state.chat);
    const nextMessages = getByPath(nextChat, state.messagePath);
    const target = nextMessages[match.messageIndex];
    const textRef = getMessageTextRef(target);
    if (!textRef) throw new Error("수정할 메시지 텍스트를 찾지 못했습니다.");

    if (textRef.key === null) nextMessages[match.messageIndex] = nextText;
    else target[textRef.key] = nextText;

    await saveChat(nextChat, "direct edit");
  }

  function readOptions() {
    return {
      searchTranslation: document.getElementById("searchTranslation")?.checked || false,
      useRegex: document.getElementById("useRegex").checked,
      multiline: document.getElementById("multiline").checked,
      dotAll: document.getElementById("dotAll").checked,
      caseSensitive: document.getElementById("caseSensitive").checked,
      includeUser: document.getElementById("includeUser").checked,
      includeAssistant: document.getElementById("includeAssistant").checked,
      autoCorrectParticles: document.getElementById("autoCorrectParticles")?.checked || false,
      isNameMode: document.getElementById("isNameMode")?.checked || false,
    };
  }

  function readRange() {
    const startRaw = document.getElementById("rangeStart").value.trim();
    const endRaw = document.getElementById("rangeEnd").value.trim();

    if (!startRaw && !endRaw) {
      return {
        active: false,
        start: 1,
        end: state.messages.length,
        startIndex: 0,
        endIndex: state.messages.length,
      };
    }

    let start = Number.parseInt(startRaw || "1", 10);
    let end = Number.parseInt(endRaw || startRaw, 10);

    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      return { active: true, error: "범위는 숫자로 입력하세요." };
    }

    if (start > end) [start, end] = [end, start];

    const clampedStart = Math.max(1, start);
    const clampedEnd = Math.min(state.messages.length, end);

    if (!state.messages.length || clampedStart > state.messages.length || clampedEnd < 1) {
      return {
        active: true,
        empty: true,
        start: clampedStart,
        end: clampedEnd,
        startIndex: 0,
        endIndex: 0,
      };
    }

    return {
      active: true,
      start: clampedStart,
      end: clampedEnd,
      startIndex: clampedStart - 1,
      endIndex: clampedEnd,
    };
  }

  function renderStatus(message, kind = "info") {
    const status = document.getElementById("status");
    status.className = `status ${kind}`;
    status.textContent = message;
  }

  function applyTheme() {
    document.body.dataset.theme = state.theme;
    document.body.dataset.scope = state.scope;
    const themeBtn = document.getElementById("themeBtn");
    if (themeBtn) {
      themeBtn.textContent = state.theme === "dark" ? "☀️" : "🌙";
      themeBtn.title = state.theme === "dark" ? "라이트 모드로 변경" : "다크 모드로 변경";
    }
  }

  async function toggleTheme() {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme();
    await api.pluginStorage.setItem("theme", state.theme);
  }

  function renderMatches() {
    const list = document.getElementById("matchList");
    const count = document.getElementById("matchCount");
    const title = document.getElementById("resultTitle");
    const findText = document.getElementById("findText").value;

    if (state.scope === "global" && !findText) {
      const searchTrans = readOptions().searchTranslation;
      title.textContent = searchTrans ? "전체 번역 캐시 검색" : "전체 채팅 검색";
      count.textContent = "";
      list.innerHTML = searchTrans
        ? '<div class="empty">찾을 단어를 입력하면 모든 캐릭터의 모든 채팅의 번역 캐시에서 검색합니다.</div>'
        : '<div class="empty">찾을 단어를 입력하면 모든 캐릭터의 모든 채팅에서 검색합니다.</div>';
      return;
    }

    if (!findText) {
      const range = readRange();
      title.textContent = range.active ? "범위 보기" : state.showAllPreview ? "전체 채팅" : "최근 채팅";

      if (range.error) {
        count.textContent = `전체 ${state.messages.length}개`;
        list.innerHTML = `<div class="empty">${escapeHtml(range.error)}</div>`;
        return;
      }

      if (!state.messages.length) {
        count.textContent = "0개 메시지";
        list.innerHTML = '<div class="empty">현재 채팅에 메시지가 없습니다.</div>';
        return;
      }

      if (range.empty) {
        count.textContent = `전체 ${state.messages.length}개`;
        list.innerHTML = '<div class="empty">해당 범위에 메시지가 없습니다.</div>';
        return;
      }

      const options = readOptions();
      const allRoleMessages = state.messages
        .map((message, messageIndex) => ({ message, messageIndex, role: getRole(message) }))
        .filter((item) => roleAllowed(item.role, options));

      const rangeMessages = range.active
        ? state.messages
            .slice(range.startIndex, range.endIndex)
            .map((message, messageIndex) => ({ message, messageIndex, role: getRole(message) }))
            .map((item) => ({ ...item, messageIndex: item.messageIndex + range.startIndex }))
            .filter((item) => roleAllowed(item.role, options))
        : state.showAllPreview
          ? allRoleMessages
          : allRoleMessages.slice(-20);

      count.textContent = range.active
        ? `${range.start}-${range.end}번 / 전체 ${state.messages.length}개`
        : state.showAllPreview
          ? `전체 ${rangeMessages.length}개 / 원본 ${state.messages.length}개`
          : `최근 ${rangeMessages.length}개 / 선택 역할 ${allRoleMessages.length}개`;
      if (!rangeMessages.length) {
        list.innerHTML = '<div class="empty">해당 범위에 표시할 사용자/캐릭터 메시지가 없습니다.</div>';
        return;
      }

      state.translationTargets.clear();
      list.innerHTML = rangeMessages
        .map(({ message, messageIndex, role }) => {
          const textRef = getMessageTextRef(message);
          const text = textRef ? textRef.value : "";
          const transKey = getMessageTransKey({ messageIndex });
          const transState = getTranslationState(transKey, text);
          const btn = describeTransButton(transState, false);
          const baseMeta = `#${messageIndex + 1} - ${roleLabel(role)}`;
          const shownText = transState.showingTranslated && typeof transState.text === "string"
            ? transState.text
            : (text || "(empty)");
          state.translationTargets.set(transKey, {
            transKey,
            mode: "preview",
            text,
            ranges: [],
            role,
            rawRole: message?.role,
            messageIndex,
            allowCbsParse: true,
          });
          return `
            <div class="match${transState.showingTranslated ? " translated" : ""}" data-chat-message="${messageIndex}" data-trans-key="${escapeHtml(transKey)}">
              <div class="matchHead">
                <span class="meta" data-base-meta="${escapeHtml(baseMeta)}">${escapeHtml(baseMeta + (transState.showingTranslated ? " · 번역본" : ""))}</span>
                <button class="transToggle${btn.active ? " active" : ""}" type="button" data-trans-key="${escapeHtml(transKey)}" aria-pressed="${btn.active}" title="${escapeHtml(btn.title)}"${btn.disabled ? " disabled" : ""}>${escapeHtml(btn.label)}</button>
              </div>
              ${renderSnippet(escapeHtml(shownText), shownText)}
            </div>
          `;
        })
        .join("");
      bindFoldToggles(list);
      bindTranslationToggles(list);
      return;
    }

    title.textContent = readOptions().searchTranslation ? "번역 캐시 검색 결과" : "검색 결과";
    const totalHits = state.matches.reduce((sum, match) => sum + match.count, 0);
    count.textContent =
      state.scope === "global"
        ? `${state.matches.length}개 메시지 / ${totalHits}개 일치 · ${state.globalStats.characterCount}개 캐릭터 / ${state.globalStats.chatCount}개 채팅`
        : `${state.matches.length}개 메시지 / ${totalHits}개 일치`;

    if (!state.matches.length) {
      list.innerHTML = '<div class="empty">검색 결과가 없습니다.</div>';
      return;
    }

    state.translationTargets.clear();
    const visibleMatches = state.matches.slice(0, maxRenderedSearchResults);
    list.innerHTML = visibleMatches
      .map((match, visibleIndex) => {
        const text = match.text ?? "";
        const active = visibleIndex === state.currentMatch ? " active" : "";
        const countLabel = match.count > 1 ? ` · ${match.count}개 일치` : "";
        const fullKey = match.fullKey || `${match.messageIndex}`;
        const transKey = getMessageTransKey(match);
        const transState = getTranslationState(transKey, text);
        const btn = describeTransButton(transState, false);
        const baseMeta = `${match.label || `#${match.messageIndex + 1} - ${roleLabel(match.role)}`}${countLabel}`;
        const showingTrans = transState.showingTranslated && typeof transState.text === "string";
        let snippetHtml;
        let snippetPlain;
        if (showingTrans) {
          if (match.matchedInTranslation) {
            snippetHtml = buildSearchExcerpt(transState.text, match.translationRanges || []);
            snippetPlain = snippetHtml.replace(/<[^>]+>/g, "");
          } else {
            snippetHtml = escapeHtml(transState.text);
            snippetPlain = transState.text;
          }
        } else if (match.matchedInTranslation) {
          snippetPlain = text || "(empty)";
          snippetHtml = escapeHtml(snippetPlain);
        } else {
          snippetHtml = buildSearchExcerpt(text, match.ranges);
          snippetPlain = snippetHtml.replace(/<[^>]+>/g, "");
        }

        state.translationTargets.set(transKey, {
          transKey,
          mode: "search",
          text,
          ranges: match.ranges || [],
          matchedInTranslation: !!match.matchedInTranslation,
          translationRanges: match.translationRanges || [],
          role: match.role,
          rawRole: match.rawRole,
          messageIndex: match.messageIndex,
          allowCbsParse: state.scope === "current" && match.characterIndex == null,
        });

        return `
          <div class="match${active}${showingTrans ? " translated" : ""}" data-match="${visibleIndex}" data-trans-key="${escapeHtml(transKey)}">
            <div class="matchHead">
              <span class="meta" data-base-meta="${escapeHtml(baseMeta)}">${escapeHtml(baseMeta + (showingTrans ? " · 번역본" : ""))}</span>
              <button class="transToggle${btn.active ? " active" : ""}" type="button" data-trans-key="${escapeHtml(transKey)}" aria-pressed="${btn.active}" title="${escapeHtml(btn.title)}"${btn.disabled ? " disabled" : ""}>${escapeHtml(btn.label)}</button>
            </div>
            ${renderSnippet(snippetHtml, snippetPlain, false)}
            <button class="fullTextToggle" type="button" data-full-match="${escapeHtml(fullKey)}">더 보기</button>
          </div>
        `;
      })
      .join("");

    if (state.matches.length > visibleMatches.length) {
      list.innerHTML += `<div class="empty">모바일 성능을 위해 ${visibleMatches.length}개까지만 먼저 표시했습니다. 범위를 좁히면 나머지도 더 빨리 찾을 수 있습니다.</div>`;
    }

    list.querySelectorAll("[data-match]").forEach((button) => {
      button.addEventListener("click", (event) => {
        if (event.target?.closest?.(".transToggle, .fullTextToggle")) return;
        state.currentMatch = Number(button.dataset.match);
        renderMatches();
      });
    });

    list.querySelectorAll(".fullTextToggle").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.stopPropagation();
        const messageKey = button.dataset.fullMatch;
        const match = state.matches.find((item) => (item.fullKey || `${item.messageIndex}`) === messageKey);
        if (match) openFullTextModal(match);
      });
    });

    bindFoldToggles(list);
    bindTranslationToggles(list);
  }

  async function runSearch() {
    if (searchTimer) {
      clearTimeout(searchTimer);
      searchTimer = null;
    }

    const runId = ++state.searchRunId;
    const sessionId = state.openSessionId;
    const findText = document.getElementById("findText").value;
    const options = readOptions();
    if (findText) state.showAllPreview = false;

    if (!findText) {
      state.matches = [];
      renderMatches();
      renderStatus(
        options.searchTranslation
          ? "번역 캐시 검색 모드입니다. 찾을 번역 내용을 입력하세요. (조회 전용)"
          : "찾을 단어를 입력하거나 채팅 범위를 입력하세요."
      );
      return;
    }

    try {
      if (options.searchTranslation && !Array.isArray(state.translationCacheEntries)) {
        renderStatus("번역 캐시를 불러와 검색하는 중입니다...");
      }
      const nextMatches = options.searchTranslation
        ? (state.scope === "global"
            ? await collectGlobalTranslationMatches(findText, options)
            : await collectCurrentTranslationMatches(findText, options))
        : (state.scope === "global"
            ? await collectGlobalMatches(findText, options)
            : collectMatches(findText, options));
      if (runId !== state.searchRunId || sessionId !== state.openSessionId) return;
      state.matches = nextMatches;
      state.currentMatch = Math.min(state.currentMatch, Math.max(0, state.matches.length - 1));
      renderMatches();
      renderStatus(
        options.searchTranslation
          ? (state.scope === "global"
              ? `전체 번역 캐시 검색 완료: ${state.globalStats.characterCount}개 캐릭터, ${state.globalStats.chatCount}개 채팅을 확인했습니다.`
              : `현재 채팅의 메시지 ${state.messages.length}개를 번역 캐시 기준으로 검색했습니다.`)
          : (state.scope === "global"
              ? `전체 검색 완료: ${state.globalStats.characterCount}개 캐릭터, ${state.globalStats.chatCount}개 채팅을 확인했습니다.`
              : `현재 채팅의 메시지 ${state.messages.length}개를 검색했습니다.`)
      );
    } catch (error) {
      if (runId !== state.searchRunId || sessionId !== state.openSessionId) return;
      state.matches = [];
      renderMatches();
      renderStatus(`검색 오류: ${error.message}`, "error");
    }
  }

  function scheduleSearch() {
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      searchTimer = null;
      runSearch();
    }, searchDebounceMs);
  }

  /**
   * 찾아 바꾸기 실행 후, 한국어 조사 및 서술격/인명 접미사를 알맞게 교정하는 함수
   * @param {string} text - 찾아 바꾸기가 1차로 완료된 전체 텍스트
   * @param {string} replacedWord - 새롭게 치환된 단어
   * @param {object} options - 옵션 객체 (isNameMode 포함)
   * @returns {string} 조사가 알맞게 교정된 텍스트
   */
  function postProcessKoreanParticles(text, replacedWord, options) {
    if (!replacedWord || typeof replacedWord !== "string" || replacedWord.length === 0) return text;

    const isNameMode = options?.isNameMode !== false; // 기본값 true

    const lastChar = replacedWord.charCodeAt(replacedWord.length - 1);
    
    // 바뀐 단어의 마지막 글자가 한글(가~힣)이 아니면(예: 영어, 숫자) 종성을 판별할 수 없으므로 건너뜁니다.
    if (lastChar < 0xac00 || lastChar > 0xd7a3) {
      return text;
    }

    const jongseong = (lastChar - 0xac00) % 28;
    const hasJongseong = jongseong > 0;
    const isRieul = jongseong === 8;

    // 🚨 중요: 긴 조사가 먼저 매칭되도록 글자 수(length) 내림차순 정렬
    // 누락되었던 조사(이야, 이니, 이란, 이라고, 이와 등) 모두 추가됨
    const particles = [
      "이라지만", "이더냐", "이든지", "이시여", "이든가", "이나마", "이라도",
      "이라고", "이에요", "이라서", "이한테", "이에게", "이어서",
      "이다", "이고", "이면", "이네", "이며", "이랑", "이나", "이가", "이는", "이를", "이었", "이던", "이야", "이니", "이란", "이와", "이셔",
      "라지만", "더냐", "든지", "시여", "든가", "나마", "라도",
      "예요", "라서", "으로", "한테", "에게", "여서", "라고",
      "은", "는", "이", "가", "을", "를", "과", "와", "로", "아", "야", "였", "던", "셔",
      "다", "고", "면", "네", "며", "랑", "나", "니", "란"
    ].sort((a, b) => b.length - a.length);

    // 사용자가 입력한 단어에 정규식 특수문자가 있을 경우를 대비한 이스케이프 처리
    const escapedWord = replacedWord.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    
    // 닫는 따옴표/괄호(" ' ] ) } 등)가 단어와 조사 사이에 끼어있는 경우를 캡처하기 위한 그룹 ([...]) 추가
    const regex = new RegExp(escapedWord + "([\"'”’\\]\\)\\}]*)(" + particles.join("|") + ")", "g");

    return text.replace(regex, (match, punc, particle) => {
      let correctParticle = particle;

      if (hasJongseong) {
        // [A] 받침이 있는 단어로 바뀌었을 때 (예: 코트 -> 경기장, 철수 -> 지민)
        switch (particle) {
          case "는": correctParticle = "은"; break;
          case "가": correctParticle = "이"; break;
          case "를": correctParticle = "을"; break;
          case "와": correctParticle = "과"; break;
          case "야": correctParticle = isNameMode ? "아" : "이야"; break; // 인명: 호격(아), 사물: 서술격(이야)
          case "예요": correctParticle = "이에요"; break;
          case "였": correctParticle = "이었"; break;
          case "여서": correctParticle = "이어서"; break;
          case "던": correctParticle = "이던"; break;
          case "다": correctParticle = "이다"; break;
          case "고": correctParticle = "이고"; break;
          case "면": correctParticle = "이면"; break;
          case "라서": correctParticle = "이라서"; break;
          case "네": correctParticle = "이네"; break;
          case "며": correctParticle = "이며"; break;
          case "랑": correctParticle = "이랑"; break;
          case "나": correctParticle = "이나"; break;
          case "니": correctParticle = "이니"; break;
          case "란": correctParticle = "이란"; break;
          case "라고": correctParticle = "이라고"; break;
          
          case "라지만": correctParticle = "이라지만"; break;
          case "더냐": correctParticle = "이더냐"; break;
          case "든지": correctParticle = "이든지"; break;
          case "시여": correctParticle = "이시여"; break;
          case "든가": correctParticle = "이든가"; break;
          case "나마": correctParticle = "이나마"; break;
          case "라도": correctParticle = "이라도"; break;
          case "셔": correctParticle = "이셔"; break;

          case "으로":
          case "로":
            correctParticle = isRieul ? "로" : "으로";
            break;
        }
      } else {
        // [B] 받침이 없는 단어로 바뀌었을 때 (예: 경기장 -> 코트, 지민 -> 철수)
        switch (particle) {
          case "은": correctParticle = "는"; break;
          case "을": correctParticle = "를"; break;
          case "과": correctParticle = "와"; break;
          case "아": correctParticle = "야"; break; // 서술격 '야'로 변환 (코트야)
          case "이에요": correctParticle = "예요"; break;
          case "으로": correctParticle = "로"; break;
          case "이었": correctParticle = "였"; break;
          case "이어서": correctParticle = "여서"; break;
          case "이던": correctParticle = "던"; break;
          case "이다": correctParticle = "다"; break;
          case "이고": correctParticle = "고"; break;
          case "이면": correctParticle = "면"; break;
          case "이라서": correctParticle = "라서"; break;
          case "이네": correctParticle = "네"; break;
          case "이며": correctParticle = "며"; break;
          case "이랑": correctParticle = "랑"; break;
          case "이나": correctParticle = "나"; break;
          
          case "이라지만": correctParticle = "라지만"; break;
          case "이더냐": correctParticle = "더냐"; break;
          case "이든지": correctParticle = "든지"; break;
          case "이시여": correctParticle = "시여"; break;
          case "이든가": correctParticle = "든가"; break;
          case "이나마": correctParticle = "나마"; break;
          case "이라도": correctParticle = "라도"; break;
          case "이셔": correctParticle = "셔"; break;
          
          // 인명 접미사 파생형 (인명 모드일 때만 탈락시킴)
          case "이가": correctParticle = isNameMode ? "가" : "이가"; break;
          case "이는": correctParticle = isNameMode ? "는" : "이는"; break;
          case "이를": correctParticle = isNameMode ? "를" : "이를"; break;
          case "이한테": correctParticle = isNameMode ? "한테" : "이한테"; break;
          case "이에게": correctParticle = isNameMode ? "에게" : "이에게"; break;
          case "이와": correctParticle = isNameMode ? "와" : "이와"; break;
          
          // 서술격 조사 파생형 (사물에도 쓰이므로 항상 축약)
          case "이야": correctParticle = "야"; break;
          case "이니": correctParticle = "니"; break;
          case "이란": correctParticle = "란"; break;
          case "이라고": correctParticle = "라고"; break;
          
          case "이": correctParticle = "가"; break;
        }
      }

      // 단어 + 따옴표/괄호 등 + 교정된 조사 형태로 반환
      return replacedWord + punc + correctParticle;
    });
  }

  // Match native replacement tokens while retaining each expanded word for particle correction.
  function expandRegexReplacement(replacement, match, captures, offset, text, groups) {
    return replacement.replace(/\$([$&`']|[0-9]{1,2}|<[^>]*>)/g, (token, key) => {
      if (key === "$") return "$";
      if (key === "&") return match;
      if (key === "`") return text.slice(0, offset);
      if (key === "'") return text.slice(offset + match.length);
      if (key.startsWith("<")) {
        return groups === undefined ? token : (groups[key.slice(1, -1)] ?? "");
      }
      const index = Number(key);
      if (index > 0 && index <= captures.length) return captures[index - 1] ?? "";
      const firstIndex = Number(key[0]);
      if (key.length === 2 && firstIndex > 0 && firstIndex <= captures.length) {
        return (captures[firstIndex - 1] ?? "") + key[1];
      }
      return token;
    });
  }

  function replaceWithKoreanParticles(text, matcher, replacement, options) {
    if (!options.autoCorrectParticles) {
      return text.replace(matcher, options.useRegex ? replacement : () => replacement);
    }

    const replacedWords = new Set();
    let nextText = text.replace(matcher, (...args) => {
      let replacedWord = replacement;
      if (options.useRegex) {
        const groups = typeof args[args.length - 1] === "object" ? args.pop() : undefined;
        const input = args.pop();
        const offset = args.pop();
        const match = args.shift();
        replacedWord = expandRegexReplacement(replacement, match, args, offset, input, groups);
      }
      replacedWords.add(replacedWord);
      return replacedWord;
    });

    // Preserve the personal edition's whole-message postprocessing for each actual replacement.
    for (const replacedWord of replacedWords) {
      nextText = postProcessKoreanParticles(nextText, replacedWord, options);
    }
    return nextText;
  }

  async function replaceCurrent() {
    try {
      if (state.scope !== "current") return;
      const findText = document.getElementById("findText").value;
      const replaceText = document.getElementById("replaceText").value;
      const options = readOptions();
      if (options.searchTranslation) {
        renderStatus("번역 캐시 검색 모드에서는 바꾸기를 사용할 수 없습니다.", "error");
        return;
      }
      const selected = state.matches[state.currentMatch];
      // Recompute before writing: a debounced search may still show an older pattern.
      const matches = collectMatches(findText, options);
      const match = selected
        ? matches.find((item) => item.messageIndex === selected.messageIndex)
        : matches[0];

      if (!match) {
        renderStatus("바꿀 검색 결과가 선택되지 않았습니다.", "error");
        return;
      }

      const nextChat = clone(state.chat);
      const nextMessages = getByPath(nextChat, state.messagePath);
      const nextMessage = nextMessages[match.messageIndex];
      const textRef = getMessageTextRef(nextMessage);

      if (!textRef) {
        renderStatus("선택한 메시지의 텍스트를 읽지 못했습니다.", "error");
        return;
      }

      const firstRange = match.ranges && match.ranges[0];
      if (!firstRange) {
        renderStatus("선택한 메시지에 바꿀 항목이 없습니다.", "error");
        return;
      }

      const matcher = buildMatcher(findText, options);
      // Keep the full input so lookarounds and replacement context tokens work.
      const firstMatcher = new RegExp(matcher.source, matcher.flags.replace("g", ""));
      const nextText = replaceWithKoreanParticles(textRef.value, firstMatcher, replaceText, options);
      if (textRef.key === null) nextMessages[match.messageIndex] = nextText;
      else nextMessage[textRef.key] = nextText;

      await saveChat(nextChat, "replace current");
      await refreshChat();
      await runSearch();
      renderStatus("선택한 항목 1개를 바꿨습니다.", "success");
    } catch (error) {
      renderStatus(`바꾸기 실패: ${error.message}`, "error");
    }
  }

  async function replaceAll() {
    try {
      if (state.scope !== "current") return;
      const findText = document.getElementById("findText").value;
      const replaceText = document.getElementById("replaceText").value;
      const options = readOptions();
      if (options.searchTranslation) {
        renderStatus("번역 캐시 검색 모드에서는 바꾸기를 사용할 수 없습니다.", "error");
        return;
      }

      if (!findText) {
        renderStatus("찾을 단어를 먼저 입력하세요.", "error");
        return;
      }

      const range = readRange();
      if (range.error) {
        renderStatus(range.error, "error");
        return;
      }
      if (range.empty) {
        renderStatus("해당 범위에 바꿀 항목이 없습니다.", "error");
        return;
      }

      const matcher = buildMatcher(findText, options);
      const nextChat = clone(state.chat);
      const nextMessages = getByPath(nextChat, state.messagePath);
      let replacements = 0;
      let changedMessages = 0;

      nextMessages.slice(range.startIndex, range.endIndex).forEach((message, offset) => {
        const messageIndex = range.startIndex + offset;
        const role = getRole(message);
        if (!roleAllowed(role, options)) return;

        const textRef = getMessageTextRef(message);
        if (!textRef) return;

        const foundCount = countOccurrences(textRef.value, findText, options);
        if (!foundCount) return;

        replacements += foundCount;
        changedMessages += 1;
        matcher.lastIndex = 0;

        const nextText = replaceWithKoreanParticles(textRef.value, matcher, replaceText, options);
        if (textRef.key === null) nextMessages[messageIndex] = nextText;
        else message[textRef.key] = nextText;
      });

      if (!replacements) {
        renderStatus("바꿀 항목이 없습니다.", "error");
        return;
      }

      await saveChat(nextChat, `replace all: ${replacements}`);
      await refreshChat();
      await runSearch();
      renderStatus(`${changedMessages}개 메시지에서 ${replacements}개 항목을 바꿨습니다.`, "success");
    } catch (error) {
      renderStatus(`바꾸기 실패: ${error.message}`, "error");
    }
  }

  async function undoLast() {
    const backup = lastBackup;
    if (!backup || !backup.chat) {
      renderStatus("되돌릴 백업이 없습니다.", "error");
      return;
    }

    const sameChat = backup.charIndex === state.charIndex && backup.chatIndex === state.chatIndex;
    if (!sameChat) {
      renderStatus("마지막 백업이 현재 채팅의 백업이 아닙니다.", "error");
      return;
    }

    await api.setChatToIndex(state.charIndex, state.chatIndex, backup.chat);
    lastBackup = null;
    await refreshChat();
    await runSearch();
    renderStatus("마지막 바꾸기를 되돌렸습니다.", "success");
  }

  function showFullPreview() {
    state.showAllPreview = true;
    state.matches = [];
    document.getElementById("findText").value = "";
    document.getElementById("rangeStart").value = "";
    document.getElementById("rangeEnd").value = "";
    renderMatches();
    renderStatus("전체 채팅을 표시했습니다.");
  }

  function showRecentPreview() {
    state.showAllPreview = false;
    state.matches = [];
    document.getElementById("findText").value = "";
    document.getElementById("rangeStart").value = "";
    document.getElementById("rangeEnd").value = "";
    renderMatches();
    renderStatus("최근 20개 채팅을 표시했습니다.");
  }

  function updateRegexOptions() {
    const enabled = document.getElementById("useRegex").checked;
    document.getElementById("regexOptions").hidden = !enabled;
  }

  function updateSearchTranslationMode() {
    const enabled = !!document.getElementById("searchTranslation")?.checked;
    document.body.dataset.searchTranslation = enabled ? "true" : "false";
    const disabledTitle = "번역 캐시 검색 모드에서는 바꾸기를 사용할 수 없습니다. (RisuAI API v3는 번역 캐시 쓰기 미지원)";
    for (const id of ["replaceText", "replaceCurrentBtn", "replaceAllBtn"]) {
      const el = document.getElementById(id);
      if (!el) continue;
      el.disabled = enabled;
      if (enabled) el.title = disabledTitle;
      else el.removeAttribute("title");
    }
  }

  function renderUI() {
    document.body.innerHTML = `
      <style>
        :root {
          color-scheme: light;
          font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;

          --bg: #f4f4f0;
          --bg-panel: #faf9f5;
          --surface: #ffffff;
          --border: #e3e3db;
          --border-strong: #cbcbc0;
          --text: #1f2023;
          --text-muted: #6b6b63;
          --text-faint: #8d8d84;
          --accent: #2f6f8a;
          --accent-hover: #285d74;
          --accent-soft: rgba(47, 111, 138, 0.1);
          --accent-contrast: #ffffff;
          --danger: #b1493c;
          --danger-soft: rgba(177, 73, 60, 0.08);
          --success: #3f7d34;
          --success-soft: rgba(63, 125, 52, 0.08);
          --mark-bg: #ffdd7a;
          --mark-text: #3a2c00;
          --shadow-sm: 0 1px 2px rgba(20, 20, 15, 0.05);
          --shadow-md: 0 6px 20px rgba(20, 20, 15, 0.08);
          --shadow-pop: 0 20px 48px rgba(20, 20, 15, 0.22);
          --radius-sm: 8px;
          --radius-md: 12px;
          --radius-lg: 16px;
        }

        body[data-theme="dark"] {
          color-scheme: dark;
          --bg: #17181a;
          --bg-panel: #1b1c1f;
          --surface: #212327;
          --border: #34363b;
          --border-strong: #45474d;
          --text: #f1f1ec;
          --text-muted: #a8a8a0;
          --text-faint: #85857c;
          --accent: #5aa0c0;
          --accent-hover: #74b2ce;
          --accent-soft: rgba(90, 160, 192, 0.16);
          --accent-contrast: #0c1418;
          --danger: #e2897a;
          --danger-soft: rgba(226, 137, 122, 0.14);
          --success: #8fcf7c;
          --success-soft: rgba(143, 207, 124, 0.14);
          --mark-bg: #6b5420;
          --mark-text: #ffe9ad;
          --shadow-sm: 0 1px 2px rgba(0, 0, 0, 0.3);
          --shadow-md: 0 6px 20px rgba(0, 0, 0, 0.35);
          --shadow-pop: 0 24px 56px rgba(0, 0, 0, 0.55);
        }

        * { box-sizing: border-box; }
        body {
          margin: 0; min-height: 100vh; background: var(--bg); color: var(--text);
          -webkit-font-smoothing: antialiased; transition: background 0.2s ease, color 0.2s ease;
        }
        .app { min-height: 100vh; display: grid; grid-template-rows: auto 1fr; }

        header {
          display: flex; align-items: center; justify-content: space-between; gap: 16px;
          padding: 14px 22px; border-bottom: 1px solid var(--border); background: var(--surface);
          position: sticky; top: 0; z-index: 10; box-shadow: var(--shadow-sm);
        }
        h1 { margin: 0; font-size: 17px; font-weight: 700; letter-spacing: -0.01em; }
        .headerActions { display: flex; align-items: center; gap: 8px; }
        .themeToggle, .close {
          width: 36px; height: 36px; border: 1px solid var(--border-strong); background: var(--surface);
          color: var(--text); border-radius: var(--radius-sm); font-size: 16px; line-height: 1; padding: 0;
          cursor: pointer; display: grid; place-items: center;
          transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.1s ease;
        }
        .themeToggle:hover { border-color: var(--accent); color: var(--accent); }
        .close:hover { border-color: var(--danger); color: var(--danger); }
        .themeToggle:active, .close:active { transform: scale(0.93); }

        main { display: grid; grid-template-columns: minmax(300px, 380px) 1fr; min-height: 0; }
        .panel { padding: 18px; border-right: 1px solid var(--border); background: var(--bg-panel); overflow: auto; }
        .results { padding: 20px 22px; overflow: auto; }
        .panel::-webkit-scrollbar, .results::-webkit-scrollbar, .fullTextContent::-webkit-scrollbar { width: 8px; }
        .panel::-webkit-scrollbar-thumb, .results::-webkit-scrollbar-thumb, .fullTextContent::-webkit-scrollbar-thumb {
          background: var(--border-strong); border-radius: 999px;
        }
        .panel::-webkit-scrollbar-track, .results::-webkit-scrollbar-track, .fullTextContent::-webkit-scrollbar-track { background: transparent; }

        .scrollWidget { position: fixed; right: 18px; bottom: 18px; z-index: 5000; display: grid; gap: 8px; }
        .scrollWidget button {
          width: 40px; height: 40px; min-height: 40px; padding: 0; border-radius: 50%;
          background: var(--surface); border: 1px solid var(--border-strong); box-shadow: var(--shadow-md);
          font-size: 16px; color: var(--text-muted); transition: transform 0.12s ease, color 0.15s ease, border-color 0.15s ease;
        }
        .scrollWidget button:hover { color: var(--accent); border-color: var(--accent); transform: translateY(-1px); }

        label { display: block; margin: 0 0 6px; font-size: 12.5px; font-weight: 650; color: var(--text-muted); letter-spacing: 0.01em; }
        input[type="text"] {
          width: 100%; height: 38px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
          padding: 0 12px; background: var(--surface); color: var(--text); font-size: 14px;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        input[type="text"]:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }

        .field { margin-bottom: 16px; }
        .regexHelp { margin: 0 0 16px; color: var(--text-muted); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
        .regexHelp p { margin: 6px 0; }
        .regexHelp .check { margin-right: 8px; }
        .zeroWidthMatch { padding: 0; border-left: 2px solid var(--mark-text); border-radius: 0; }
        .rangeField { margin-top: 0; }
        .rangeInputs { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
        .panelSection { padding-top: 18px; margin-top: 2px; border-top: 1px solid var(--border); }

        .checks {
          display: grid; grid-template-columns: repeat(2, max-content); align-items: center; gap: 8px 16px;
          margin: 0 0 16px; padding: 10px 12px; background: var(--surface);
          border: 1px solid var(--border); border-radius: var(--radius-sm);
        }
        .check { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; font-weight: 600; white-space: nowrap; color: var(--text-muted); cursor: pointer; }
        .check input { accent-color: var(--accent); width: 15px; height: 15px; cursor: pointer; }

        .actions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 10px; }
        .actions .wide { grid-column: 1 / -1; }
        .viewActions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-bottom: 16px; }
        body[data-scope="global"] .currentOnly { display: none; }

        button {
          min-height: 37px; border: 1px solid var(--border-strong); border-radius: var(--radius-sm);
          background: var(--surface); color: var(--text); font: inherit; font-weight: 650; font-size: 13px;
          cursor: pointer; transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease, transform 0.05s ease;
        }
        button:hover { border-color: var(--accent); color: var(--accent); }
        button:active { transform: scale(0.98); }
        button.primary { border-color: var(--accent); background: var(--accent); color: var(--accent-contrast); }
        button.primary:hover { background: var(--accent-hover); border-color: var(--accent-hover); color: var(--accent-contrast); }
        button.danger { border-color: var(--danger); color: var(--danger); background: var(--danger-soft); }
        button.danger:hover { background: var(--danger); color: #fff; }
        button:disabled, input:disabled { opacity: 0.45; cursor: not-allowed; }
        button:disabled:hover { border-color: var(--border-strong); color: var(--text); }
        button.primary:disabled:hover { background: var(--accent); border-color: var(--accent); color: var(--accent-contrast); }

        .status {
          margin-top: 14px; min-height: 34px; padding: 10px 12px; border: 1px solid var(--border);
          border-radius: var(--radius-sm); background: var(--surface); color: var(--text-muted); font-size: 12.5px; line-height: 1.45;
        }
        .status.error { border-color: var(--danger); color: var(--danger); background: var(--danger-soft); }
        .status.success { border-color: var(--success); color: var(--success); background: var(--success-soft); }

        .resultHead {
          display: flex; align-items: baseline; justify-content: space-between; gap: 12px;
          margin-bottom: 14px; padding-bottom: 12px; border-bottom: 1px solid var(--border);
        }
        .resultHead h2 { margin: 0; font-size: 15px; font-weight: 700; }
        #matchCount { color: var(--text-faint); font-size: 12.5px; font-weight: 600; }

        #matchList { display: grid; gap: 10px; }
        .match {
          width: 100%; min-height: 64px; padding: 12px 14px; text-align: left;
          background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-md);
          cursor: text; user-select: text; box-shadow: var(--shadow-sm);
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .match.active { border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }
        .matchHead { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 7px; }
        .meta { display: inline-block; margin-bottom: 7px; color: var(--accent); font-size: 11.5px; font-weight: 750; letter-spacing: 0.01em; }
        .matchHead .meta { margin-bottom: 0; min-width: 0; overflow-wrap: anywhere; }
        .editDialogHeadActions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
        .transToggle {
          min-height: 26px; padding: 0 10px; border: 1px solid var(--border-strong); border-radius: 999px;
          background: transparent; color: var(--text-muted); font-size: 11.5px; font-weight: 700; flex-shrink: 0;
        }
        .transToggle:hover:not(:disabled) { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
        .transToggle.active { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
        .transToggle:disabled { opacity: 0.45; cursor: not-allowed; }
        .snippet {
          display: block; overflow-wrap: anywhere; white-space: pre-wrap; font-size: 13.5px;
          line-height: 1.55; font-weight: 450; color: var(--text); cursor: text; user-select: text;
        }
        .snippet.folded { max-height: 180px; overflow: hidden; border-bottom: 1px solid var(--border); padding-bottom: 8px; }

        .foldToggle, .fullTextToggle {
          margin-top: 9px; min-height: 28px; padding: 0 11px; border: 1px solid var(--border);
          background: transparent; color: var(--accent); font-size: 11.5px; font-weight: 700; border-radius: 999px;
        }
        .foldToggle:hover, .fullTextToggle:hover { background: var(--accent-soft); border-color: var(--accent); }

        .editArea {
          width: 100%; min-height: 220px; resize: vertical; border: 1px solid var(--border-strong);
          border-radius: var(--radius-sm); padding: 12px; background: var(--surface); color: var(--text);
          font: inherit; font-size: 13.5px; line-height: 1.55; white-space: pre-wrap;
          transition: border-color 0.15s ease, box-shadow 0.15s ease;
        }
        .editArea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px var(--accent-soft); }

        .editModal {
          position: fixed; inset: 0; display: none; place-items: center; padding: 16px;
          background: rgba(10, 10, 8, 0.5); backdrop-filter: blur(2px); z-index: 9999;
        }
        .editModal.open { display: grid; }
        .editDialog {
          width: min(860px, calc(100vw - 32px)); max-width: none;
          height: min(760px, 90vh); height: min(760px, 90dvh); max-height: none;
          display: grid; grid-template-rows: auto minmax(0, 1fr) auto;
          background: var(--surface); color: var(--text); border: 1px solid var(--border);
          border-radius: var(--radius-lg); overflow: hidden; box-shadow: var(--shadow-pop);
        }
        .editDialogHead { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 14px 18px; border-bottom: 1px solid var(--border); }
        .editDialogHead h2 { margin: 0; font-size: 15px; font-weight: 700; line-height: 1.3; }
        .editDialogClose { width: 32px; height: 32px; min-height: 32px; padding: 0; border-radius: 50%; font-size: 15px; display: grid; place-items: center; }
        .editDialogBody { padding: 16px 18px; min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr); }
        .editDialogBody .editArea { height: 100%; min-height: 0; resize: none; }
        .editDialogActions { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; padding: 14px 18px; border-top: 1px solid var(--border); }

        body.viewingFullText, body.editingMessage { overflow: hidden; }
        .fullTextDialog {
          padding: 0; margin: auto;
          border: 1px solid var(--border); border-radius: var(--radius-lg); box-shadow: var(--shadow-pop);
          background: var(--surface); color: var(--text);
        }
        .fullTextDialog:not([open]) { display: none; }
        .fullTextDialog[open] { display: grid; grid-template-rows: auto minmax(0, 1fr) auto; }
        .fullTextActions { grid-template-columns: 1fr; }
        .fullTextBody { position: relative; min-height: 0; display: grid; grid-template-rows: minmax(0, 1fr); }
        .fullTextBody .scrollWidget { position: absolute; z-index: 1; }
        .fullTextDialog::backdrop { background: rgba(10, 10, 8, 0.5); backdrop-filter: blur(2px); }
        .fullTextContent { padding: 18px; min-height: 0; overflow-y: auto; overscroll-behavior: contain; font-size: 13.5px; line-height: 1.6; }

        mark { padding: 0 3px; border-radius: 4px; background: var(--mark-bg); color: var(--mark-text); font-weight: 600; }

        .empty {
          padding: 24px; border: 1px dashed var(--border-strong); border-radius: var(--radius-md);
          color: var(--text-faint); text-align: center; background: var(--surface); font-size: 13px;
        }

        @media (max-width: 760px) {
          header { padding: 12px 16px; }
          main { grid-template-columns: 1fr; }
          .panel { border-right: 0; border-bottom: 1px solid var(--border); }
          .results { padding: 16px; }
          .scrollWidget { right: 12px; bottom: 12px; }
        }
      </style>

      <div class="app">
        <header>
          <h1>채팅 찾기/바꾸기</h1>
          <div class="headerActions">
            <button class="themeToggle" id="themeBtn" title="다크 모드로 변경">🌙</button>
            <button class="close" id="closeBtn" title="닫기">x</button>
          </div>
        </header>
        <main>
          <section class="panel">
            <div class="field">
              <label for="findText">찾을 내용</label>
              <input id="findText" type="text" autocomplete="off" />
            </div>
            <div class="field panelSection currentOnly">
              <label for="replaceText">바꿀 내용</label>
              <input id="replaceText" type="text" autocomplete="off" />
            </div>
            <div class="actions currentOnly">
              <button id="replaceCurrentBtn">하나 바꾸기</button>
              <button id="replaceAllBtn" class="primary">모두 바꾸기</button>
              <button id="undoBtn" class="danger wide">되돌리기</button>
            </div>
            <div class="field rangeField panelSection currentOnly">
              <label>채팅 범위 보기</label>
              <div class="rangeInputs">
                <input id="rangeStart" type="text" inputmode="numeric" autocomplete="off" placeholder="시작" />
                <input id="rangeEnd" type="text" inputmode="numeric" autocomplete="off" placeholder="끝" />
              </div>
            </div>
            <div class="viewActions currentOnly">
              <button id="fullPreviewBtn">전체 보기</button>
              <button id="recentPreviewBtn">최근 20개 보기</button>
            </div>
            <div class="checks panelSection">
              <label class="check" title="원문 대신 RisuAI 번역 캐시에서 검색합니다. (조회 전용, 바꾸기 비활성화)"><input id="searchTranslation" type="checkbox" /> 번역 캐시 검색</label>
              <label class="check currentOnly" title="바꾸기 후 잘못된 조사를 알맞게 자동 변경합니다."><input id="autoCorrectParticles" type="checkbox" /> 조사 자동 변경</label>
              <label class="check currentOnly" title="조사 변경 시 '호격(아/야)'과 '인명 접미사(-이)'를 처리합니다. 사물을 바꿀 때는 끄는 것이 좋습니다."><input id="isNameMode" type="checkbox" /> 인명 모드</label>
              <label class="check"><input id="useRegex" type="checkbox" /> 정규식 사용</label>
              <label class="check"><input id="caseSensitive" type="checkbox" /> 대소문자 구분</label>
              <label class="check"><input id="includeUser" type="checkbox" checked /> 사용자</label>
              <label class="check"><input id="includeAssistant" type="checkbox" checked /> 캐릭터</label>
            </div>
            <div id="regexOptions" class="regexHelp" hidden>
              <label class="check"><input id="multiline" type="checkbox" /> 줄마다 ^, $ 적용 (m)</label>
              <label class="check"><input id="dotAll" type="checkbox" /> .에 줄바꿈 포함 (s)</label>
              <p>/패턴/flags 대신 패턴만 입력하세요. 모든 일치 항목을 검색하며, 대소문자 구분 옵션이 적용됩니다.</p>
            </div>
            <div id="status" class="status">현재 채팅을 불러오는 중입니다.</div>
          </section>
          <section class="results">
            <div class="resultHead">
              <h2 id="resultTitle">현재 채팅</h2>
              <span id="matchCount">0 matches</span>
            </div>
            <div id="matchList"></div>
          </section>
        </main>
        <div class="scrollWidget">
          <button id="scrollTopBtn" title="맨 위로">↑</button>
          <button id="scrollBottomBtn" title="맨 아래로">↓</button>
        </div>
        <dialog class="editDialog fullTextDialog" id="fullTextModal" aria-labelledby="fullTextModalTitle">
          <div class="editDialogHead">
            <h2 id="fullTextModalTitle">전체 보기</h2>
            <div class="editDialogHeadActions">
              <button class="transToggle" id="fullTextTransBtn" type="button" aria-pressed="false">번역 보기</button>
              <button class="editDialogClose" id="fullTextModalClose" type="button" aria-label="전체 보기 닫기" autofocus>×</button>
            </div>
          </div>
          <div class="fullTextBody">
            <div class="snippet fullTextContent" id="fullTextModalContent" tabindex="0"></div>
            <div class="scrollWidget">
              <button id="fullTextTopBtn" type="button" title="맨 위로" aria-label="맨 위로">↑</button>
              <button id="fullTextBottomBtn" type="button" title="맨 아래로" aria-label="맨 아래로">↓</button>
            </div>
          </div>
          <div class="editDialogActions fullTextActions">
            <button id="fullTextEditBtn" type="button">직접 수정</button>
          </div>
        </dialog>
        <div class="editModal" id="editModal">
          <div class="editDialog">
            <div class="editDialogHead">
              <h2 id="editModalTitle">메시지 직접 수정</h2>
              <button class="editDialogClose" id="editModalClose" title="닫기">x</button>
            </div>
            <div class="editDialogBody">
              <textarea class="editArea" id="editModalText"></textarea>
            </div>
            <div class="editDialogActions">
              <button id="editModalSave">저장</button>
              <button id="editModalCancel">취소</button>
            </div>
          </div>
        </div>
      </div>
    `;

    document.getElementById("closeBtn").addEventListener("click", () => api.hideContainer());
    document.getElementById("themeBtn").addEventListener("click", toggleTheme);
    document.getElementById("replaceCurrentBtn").addEventListener("click", replaceCurrent);
    document.getElementById("replaceAllBtn").addEventListener("click", replaceAll);
    document.getElementById("undoBtn").addEventListener("click", undoLast);
    document.getElementById("fullPreviewBtn").addEventListener("click", showFullPreview);
    document.getElementById("recentPreviewBtn").addEventListener("click", showRecentPreview);
    document.getElementById("fullTextModalClose").addEventListener("click", closeFullTextModal);
    document.getElementById("fullTextTransBtn").addEventListener("click", () => {
      if (!state.viewingMatch) return;
      toggleTranslationByKey(getMessageTransKey(state.viewingMatch));
    });
    document.getElementById("fullTextEditBtn").addEventListener("click", editFullTextMessage);
    document.getElementById("fullTextTopBtn").addEventListener("click", () => scrollFullText(false));
    document.getElementById("fullTextBottomBtn").addEventListener("click", () => scrollFullText(true));
    document.getElementById("fullTextModal").addEventListener("close", () => {
      state.viewingMatch = null;
      document.body.classList.remove("viewingFullText");
      document.getElementById("fullTextModalContent").textContent = "";
    });
    document.getElementById("fullTextModal").addEventListener("click", (event) => {
      if (event.target.id !== "fullTextModal") return;
      const bounds = event.currentTarget.getBoundingClientRect();
      if (event.clientX < bounds.left || event.clientX > bounds.right ||
          event.clientY < bounds.top || event.clientY > bounds.bottom) closeFullTextModal();
    });
    document.getElementById("editModalSave").addEventListener("click", saveEditModal);
    document.getElementById("editModalCancel").addEventListener("click", closeEditModal);
    document.getElementById("editModalClose").addEventListener("click", closeEditModal);
    document.getElementById("editModal").addEventListener("pointerdown", (event) => {
      if (event.target.id === "editModal") closeEditModal();
    });
    document.getElementById("scrollTopBtn").addEventListener("click", () => scrollResults(false));
    document.getElementById("scrollBottomBtn").addEventListener("click", () => scrollResults(true));
    document.getElementById("findText").addEventListener("input", scheduleSearch);
    ["rangeStart", "rangeEnd"].forEach((id) => {
      document.getElementById(id).addEventListener("input", () => {
        state.showAllPreview = false;
        if (document.getElementById("findText").value) scheduleSearch();
        else renderMatches();
      });
    });

    document.getElementById("searchTranslation").addEventListener("change", () => {
      updateSearchTranslationMode();
      for (const st of state.translationStates.values()) {
        st.showingTranslated = false;
      }
      runSearch();
    });
    document.getElementById("useRegex").addEventListener("change", () => {
      updateRegexOptions();
      scheduleSearch();
    });
    ["caseSensitive", "includeUser", "includeAssistant", "multiline", "dotAll"].forEach((id) => {
      document.getElementById(id).addEventListener("change", scheduleSearch);
    });
  }

  async function openUI(scope = "current") {
    try {
      const granted = await api.requestPluginPermission("db");
      if (!granted) {
        console.log("Database permission was denied.");
        return;
      }

      state.openSessionId += 1;
      state.searchRunId += 1;
      state.scope = scope;
      state.matches = [];
      state.currentMatch = 0;
      state.showAllPreview = false;
      state.translationStates.clear();
      state.translationTargets.clear();
      state.translationCacheEntries = null;
      const savedTheme = await api.pluginStorage.getItem("theme");
      state.theme = savedTheme === "dark" ? "dark" : "light";
      renderUI();
      updateSearchTranslationMode();
      applyTheme();
      await api.showContainer("fullscreen");
      const count = state.scope === "current" ? await refreshChat() : 0;
      renderMatches();
      renderStatus(
        state.scope === "current"
          ? `현재 선택된 채팅을 불러왔습니다. 메시지 ${count}개.`
          : "전체 검색 모드입니다. 찾을 단어를 입력하세요."
      );
    } catch (error) {
      renderStatus(error.message, "error");
    }
  }

  await api.registerButton(
    {
      name: "찾기/바꾸기",
      icon: "🔍️",
      iconType: "html",
      location: "chat",
    },
    () => openUI("current")
  );

  await api.registerSetting("전체 채팅 검색", () => openUI("global"), "🔎", "html");

  console.log("Chat Find & Replace loaded.");
})();
