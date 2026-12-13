/* AI 비서실 · 릴레이 대시보드
 *
 * - 구글 로그인(GIS) → 릴레이 서버에서 24시간 세션 토큰 발급 → sessionStorage 에만 보관
 * - 탭 1 비서실 지시 : 한 번 묻고 25초마다 답 확인, 화면에 띄우면 즉시 ack
 * - 탭 2 에이전트 채팅방 : 28초마다 feed 동기화, 말풍선 대화, '정리·되돌리기'는 화면에서만
 */
(function () {
  "use strict";

  /* ── 설정 ───────────────────────────────────────────────── */

  var CFG = window.AI_OFFICE_CONFIG || {};
  var RELAY_URL = String(CFG.RELAY_URL || "").trim().replace(/\/+$/, "");
  var GOOGLE_CLIENT_ID = String(CFG.GOOGLE_CLIENT_ID || "").trim();

  var KEYS = {
    session: "ai-office.session",
    tab: "ai-office.tab",
    meeting: "ai-office.meeting",
    turns: "ai-office.turns"
  };
  var DESK_POLL_MS = 25000; // 25초
  var ROOM_POLL_MS = 28000; // 28초
  var TURN_CHOICES = [4, 6, 8];

  var PEOPLE = {
    me: { label: "나", avatar: "나" },
    muse: { label: "뮤즈", avatar: "뮤" },
    pickle: { label: "에리카", avatar: "에" },
    najusanghoe: { label: "나주상회", avatar: "상" },
    ddokddoki: { label: "똑똑이", avatar: "똑" }
  };
  // 배지용 짧은 이름
  var BADGE_TARGET = {
    "agent-room": "뮤즈",
    pickle: "에리카",
    najusanghoe: "나주상회",
    ddokddoki: "똑똑이"
  };
  // source → 말풍선/아바타 종류 (사람 지시 web 은 뮤즈로 보여 줍니다)
  var SOURCE_SIDE = {
    web: "muse",
    "agent-room": "muse",
    pickle: "pickle",
    najusanghoe: "najusanghoe",
    ddokddoki: "ddokddoki"
  };
  var DESK_TARGETS = ["agent-room", "pickle", "najusanghoe", "ddokddoki"];

  function sideOf(source) {
    return SOURCE_SIDE[source] || "muse";
  }

  /* ── 상태 ───────────────────────────────────────────────── */

  var state = {
    session: null,
    tab: "desk",
    meeting: false,
    turns: 4,
    desk: new Map(), // id -> {id, message, source, status, answer, createdAt}
    room: [],
    hidden: new Set(), // '정리'로 화면에서만 감춘 id
    tidy: false,
    busy: false,
    lastRoomSync: "",
    loading: { desk: false, room: false },
    queued: { desk: false, room: false },
    timers: { desk: null, room: null }
  };

  /* ── 작은 도구들 ─────────────────────────────────────────── */

  function $(selector) {
    return document.querySelector(selector);
  }

  function make(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }

  function fmtTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    try {
      return date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit" });
    } catch (err) {
      return "";
    }
  }

  function byCreatedAt(a, b) {
    return String(a.created_at || "").localeCompare(String(b.created_at || ""));
  }

  // "[자동 회의 2/4] 주제: 원문" → { turn, max, topic }
  function readMeetingHeader(message) {
    var match = /^\[자동 회의\s+(\d+)\s*\/\s*(\d+)\]\s*주제:\s*([\s\S]*)$/.exec(
      String(message || "").trim()
    );
    if (!match) return null;
    return { turn: Number(match[1]), max: Number(match[2]), topic: match[3] };
  }

  function nearBottom(el) {
    return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  }

  function toBottom(el) {
    el.scrollTop = el.scrollHeight;
  }

  var toastTimer = null;
  function toast(message) {
    var el = $("#toast");
    if (!el) return;
    // 입력창을 가리지 않도록 그 높이만큼 위로 띄운다
    var pane = document.querySelector(state.tab === "room" ? "#pane-room" : "#pane-desk");
    var composer = pane ? pane.querySelector(".composer") : null;
    var offset = composer ? composer.getBoundingClientRect().height : 0;
    el.style.bottom = Math.round(offset + 14) + "px";
    el.textContent = message;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.add("hidden");
    }, 4200);
  }

  function setText(selector, text) {
    var el = $(selector);
    if (el) el.textContent = text;
  }

  /* ── 세션 ──────────────────────────────────────────────── */

  function loadSession() {
    try {
      var raw = sessionStorage.getItem(KEYS.session);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function endSession() {
    state.session = null;
    try {
      sessionStorage.removeItem(KEYS.session);
    } catch (err) {
      /* 저장소를 못 쓰는 환경은 그냥 넘어감 */
    }
    state.desk.clear();
    state.room = [];
    state.hidden.clear();
    state.tidy = false;
    stopTimers();
  }

  /* ── API ──────────────────────────────────────────────── */

  function ApiError(status, message) {
    this.name = "ApiError";
    this.status = status;
    this.message = message;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  function api(path, options) {
    var opts = options || {};
    if (!RELAY_URL) {
      return Promise.reject(new ApiError(0, "RELAY_URL 이 비어 있어요. config.js 를 채워 주세요."));
    }
    var headers = { Accept: "application/json" };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";
    if (state.session && state.session.token) {
      headers.Authorization = "Bearer " + state.session.token;
    }

    return fetch(RELAY_URL + path, {
      method: opts.method || "GET",
      headers: headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      cache: "no-store"
    })
      .catch(function () {
        throw new ApiError(0, "릴레이 서버에 닿지 않았어요. 주소와 네트워크를 확인해 주세요.");
      })
      .then(function (response) {
        return response
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (response.status === 401) {
              endSession();
              showLogin("세션이 끝났어요. 다시 로그인해 주세요.");
              throw new ApiError(401, "세션이 끝났어요.");
            }
            if (!response.ok) {
              var detail = data && data.detail;
              var message;
              if (Array.isArray(detail)) {
                message = "입력 값을 확인해 주세요. (" + response.status + ")";
              } else if (typeof detail === "string" && detail) {
                message = detail;
              } else {
                message = "요청에 실패했어요. (" + response.status + ")";
              }
              if (response.status === 429) {
                var retry = response.headers.get("Retry-After");
                message = "요청이 너무 많아요" + (retry ? " · " + retry + "초 뒤에 다시 시도해 주세요" : "");
              }
              throw new ApiError(response.status, message);
            }
            return data || {};
          });
      });
  }

  function ack(ids) {
    if (!ids || !ids.length) return Promise.resolve();
    return api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } }).catch(function (err) {
      if (err.status !== 401) console.warn("확인(ack) 실패", err);
    });
  }

  /* ── 로그인 화면 ────────────────────────────────────────── */

  var googleRendered = false;

  function configIssues() {
    var issues = [];
    if (!RELAY_URL || /your[-_ ]?relay|example\.com/i.test(RELAY_URL)) issues.push("RELAY_URL");
    if (!GOOGLE_CLIENT_ID || /your[-_ ]?google|YOUR_GOOGLE_CLIENT_ID|example\.com/i.test(GOOGLE_CLIENT_ID)) {
      issues.push("GOOGLE_CLIENT_ID");
    }
    return issues;
  }

  function showLogin(message) {
    stopTimers();
    var app = $("#app-view");
    var login = $("#login-view");
    if (!login || !app) return;
    app.classList.add("hidden");
    login.classList.remove("hidden");
    setText("#login-status", message || "");
    mountGoogleButton();
    if (login.scrollTo) login.scrollTop = 0;
  }

  function mountGoogleButton() {
    var slot = $("#google-button");
    var warning = $("#config-warning");
    if (!slot || !warning) return;

    var issues = configIssues();
    if (issues.length) {
      warning.classList.remove("hidden");
      setText(
        "#config-warning-text",
        "config.js 의 " + issues.join(", ") + " 값을 채운 뒤 새로고침해 주세요."
      );
      slot.innerHTML = "";
      return;
    }
    warning.classList.add("hidden");

    var attempt = 0;
    var tryRender = function () {
      var gsi = window.google && window.google.accounts && window.google.accounts.id;
      if (!gsi) {
        attempt += 1;
        if (attempt < 30) {
          setTimeout(tryRender, 200);
        } else {
          setText("#login-status", "구글 로그인 스크립트를 불러오지 못했어요. 네트워크를 확인해 주세요.");
        }
        return;
      }
      if (googleRendered) return;
      window.google.accounts.id.initialize({
        client_id: GOOGLE_CLIENT_ID,
        callback: handleCredential,
        auto_select: false,
        cancel_on_tap_outside: true
      });
      slot.innerHTML = "";
      window.google.accounts.id.renderButton(slot, {
        type: "standard",
        theme: "outline",
        size: "large",
        text: "signin_with",
        shape: "pill",
        logo_alignment: "left",
        width: 300
      });
      googleRendered = true;
    };
    tryRender();
  }

  function handleCredential(response) {
    if (!response || !response.credential) return;
    setText("#login-status", "확인하는 중…");
    fetch(RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: response.credential })
    })
      .then(function (res) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (data) {
            if (!res.ok) {
              var detail = data && data.detail;
              throw new ApiError(res.status, typeof detail === "string" ? detail : "로그인하지 못했어요.");
            }
            if (!data.token) throw new ApiError(res.status, "세션 토큰을 받지 못했어요.");
            state.session = { token: data.token, email: data.email || "" };
            try {
              sessionStorage.setItem(KEYS.session, JSON.stringify(state.session));
            } catch (err) {
              /* 저장 실패해도 이번 탭에서는 계속 쓸 수 있게 */
            }
            showApp();
          });
      })
      .catch(function (err) {
        setText("#login-status", (err && err.message) || "로그인하지 못했어요.");
      });
  }

  /* ── 앱 화면 ────────────────────────────────────────────── */

  function showApp() {
    $("#login-view").classList.add("hidden");
    $("#app-view").classList.remove("hidden");
    setText("#session-email", (state.session && state.session.email) || "");
    restorePrefs();
    applyMode();
    applyTab(restoreTab());
  }

  function restoreTab() {
    try {
      return sessionStorage.getItem(KEYS.tab) === "room" ? "room" : "desk";
    } catch (err) {
      return "desk";
    }
  }

  function restorePrefs() {
    try {
      state.meeting = sessionStorage.getItem(KEYS.meeting) === "on";
      var stored = Number(sessionStorage.getItem(KEYS.turns));
      state.turns = TURN_CHOICES.indexOf(stored) >= 0 ? stored : 4;
    } catch (err) {
      state.meeting = false;
      state.turns = 4;
    }
  }

  function applyTab(tab) {
    state.tab = tab === "room" ? "room" : "desk";
    try {
      sessionStorage.setItem(KEYS.tab, state.tab);
    } catch (err) {
      /* 무시 */
    }
    var deskOn = state.tab === "desk";
    $("#pane-desk").classList.toggle("hidden", !deskOn);
    $("#pane-room").classList.toggle("hidden", deskOn);
    $("#tab-desk").classList.toggle("is-active", deskOn);
    $("#tab-room").classList.toggle("is-active", !deskOn);
    $("#tab-desk").setAttribute("aria-selected", String(deskOn));
    $("#tab-room").setAttribute("aria-selected", String(!deskOn));
    startTimers();
  }

  /* ── 폴링 ──────────────────────────────────────────────── */

  function stopTimers() {
    clearTimeout(state.timers.desk);
    clearTimeout(state.timers.room);
    state.timers.desk = null;
    state.timers.room = null;
  }

  function startTimers() {
    stopTimers();
    if (!state.session) return;
    if (state.tab === "desk") {
      loadDesk(false);
      state.timers.desk = setTimeout(deskTick, DESK_POLL_MS);
    } else {
      syncRoom(false);
      state.timers.room = setTimeout(roomTick, ROOM_POLL_MS);
    }
  }

  function deskTick() {
    if (!state.session || state.tab !== "desk") return;
    loadDesk(false).then(function () {
      if (state.session && state.tab === "desk") {
        state.timers.desk = setTimeout(deskTick, DESK_POLL_MS);
      }
    });
  }

  function roomTick() {
    if (!state.session || state.tab !== "room") return;
    syncRoom(false).then(function () {
      if (state.session && state.tab === "room") {
        state.timers.room = setTimeout(roomTick, ROOM_POLL_MS);
      }
    });
  }

  /* ── 탭 1 : 비서실 지시 ─────────────────────────────────── */

  function setDeskStatus(message) {
    setText("#desk-status", message);
  }

  function updateDeskStatus(newAnswers) {
    var pending = 0;
    state.desk.forEach(function (item) {
      if (item.status === "pending") pending += 1;
    });
    if (pending > 0) {
      setDeskStatus("답변을 기다리는 중 · " + pending + "건 (25초마다 확인해요)");
    } else if (newAnswers > 0) {
      setDeskStatus("새 답변 " + newAnswers + "건을 받았어요. 바로 확인 처리했어요.");
    } else {
      setDeskStatus("대기 중인 답변이 없어요");
    }
  }

  function loadDesk(showSpinner) {
    if (!state.session) return Promise.resolve();
    if (state.loading.desk) {
      state.queued.desk = true;
      return Promise.resolve();
    }
    state.loading.desk = true;
    if (showSpinner) setDeskStatus("확인하는 중…");

    return Promise.all([api("/api/muse-chat/replies"), api("/api/muse-chat/pending")])
      .then(function (results) {
        var replies = results[0] || {};
        var pending = results[1] || {};
        var newAnswers = 0;
        var ackList = [];

        (replies.items || []).forEach(function (item) {
          if (item.meeting_id) return; // 회의 답변은 채팅방에서 봅니다
          if (!SOURCE_SIDE[item.source]) return;
          var known = state.desk.get(item.id);
          if (known) {
            if (!known.answer && item.reply) newAnswers += 1;
            known.answer = item.reply;
            known.answeredAt = item.replied_at;
            known.status = "done";
          } else {
            state.desk.set(item.id, {
              id: item.id,
              message: item.message,
              source: item.source,
              status: "done",
              answer: item.reply,
              answeredAt: item.replied_at,
              createdAt: item.created_at
            });
            if (item.reply) newAnswers += 1;
          }
          if (!item.acked) ackList.push(item.id);
        });

        (pending.items || []).forEach(function (item) {
          if (item.meeting_id) return;
          if (state.desk.has(item.id)) return;
          state.desk.set(item.id, {
            id: item.id,
            message: item.message,
            source: item.source,
            status: "pending",
            answer: null,
            createdAt: item.created_at
          });
        });

        renderDesk();
        updateDeskStatus(newAnswers);
        if (ackList.length) ack(ackList); // 화면에 띄운 즉시 확인 처리
      })
      .catch(function (err) {
        if (err.status !== 401) setDeskStatus(err.message || "답변을 확인하지 못했어요.");
      })
      .then(function () {
        state.loading.desk = false;
        if (state.queued.desk) {
          state.queued.desk = false;
          setTimeout(function () {
            loadDesk(false);
          }, 0);
        }
      });
  }

  function renderDesk() {
    var thread = $("#desk-thread");
    if (!thread) return;
    var items = Array.from(state.desk.values()).sort(function (a, b) {
      return String(a.createdAt || "").localeCompare(String(b.createdAt || ""));
    });
    var stick = nearBottom(thread);
    thread.innerHTML = "";

    if (!items.length) {
      var empty = make("div", "empty");
      empty.appendChild(make("p", "empty-icon", "🗒️"));
      empty.appendChild(make("p", null, "아직 보낸 지시가 없어요."));
      empty.appendChild(make("p", null, "아래에 한 가지를 적어 보내 보세요."));
      thread.appendChild(empty);
      return;
    }

    items.forEach(function (item) {
      thread.appendChild(
        messageRow({
          side: "me",
          text: item.message,
          time: fmtTime(item.createdAt)
        })
      );
      var answerSide = sideOf(item.source);
      if (item.answer) {
        thread.appendChild(
          messageRow({ side: answerSide, text: item.answer, time: fmtTime(item.answeredAt) })
        );
      } else {
        thread.appendChild(messageRow({ side: answerSide, pending: true }));
      }
    });

    if (stick) toBottom(thread);
  }

  function sendDesk(event) {
    if (event) event.preventDefault();
    if (state.busy || !state.session) return;
    var input = $("#desk-input");
    var message = input.value.trim();
    if (!message) {
      input.focus();
      return;
    }
    var selected = $("#desk-target").value;
    var source = DESK_TARGETS.indexOf(selected) >= 0 ? selected : "agent-room";
    state.busy = true;
    $("#desk-send").disabled = true;

    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: message, source: source, meeting_turns: 1 }
    })
      .then(function (data) {
        var item = data.item;
        state.desk.set(item.id, {
          id: item.id,
          message: item.message,
          source: item.source,
          status: "pending",
          answer: null,
          createdAt: item.created_at
        });
        input.value = "";
        renderDesk();
        setDeskStatus("답변을 기다리는 중… (25초마다 확인해요)");
        return loadDesk(false);
      })
      .catch(function (err) {
        if (err.status !== 401) toast(err.message || "지시를 보내지 못했어요.");
      })
      .then(function () {
        state.busy = false;
        $("#desk-send").disabled = false;
      });
  }

  /* ── 탭 2 : 에이전트 채팅방 ─────────────────────────────── */

  function messageRow(opts) {
    var isMe = opts.side === "me";
    var person = isMe ? PEOPLE.me : PEOPLE[opts.side] || PEOPLE.muse;
    var row = make("div", "msg " + (isMe ? "msg--me" : "msg--" + opts.side));

    if (!isMe) row.appendChild(make("div", "avatar avatar--" + opts.side, person.avatar));

    var body = make("div", "msg-body");
    var meta = make("div", isMe ? "meta" : "meta meta--ai");
    meta.appendChild(make("span", "name", person.label));
    if (opts.time) meta.appendChild(make("span", null, opts.time));

    var bubble = make("div", "bubble" + (opts.pending ? " bubble--pending" : ""));
    if (opts.badge) bubble.appendChild(make("span", "turn-badge", opts.badge));
    if (opts.pending) {
      bubble.appendChild(make("span", "dots", "답변을 기다리는 중"));
    } else {
      bubble.appendChild(document.createTextNode(opts.text || ""));
    }

    if (isMe) {
      body.appendChild(bubble);
      body.appendChild(meta);
    } else {
      body.appendChild(meta);
      body.appendChild(bubble);
    }
    row.appendChild(body);
    return row;
  }

  function relayRow(item) {
    var target = BADGE_TARGET[item.source] || "상대";
    var done = item.status === "done";
    var label =
      "🤝 회의 " +
      (item.turn_index || 2) +
      "/" +
      (item.max_turns || 1) +
      " · " +
      target +
      "에게 " +
      (done ? "전달 완료" : "전달 중");
    var row = make("div", "relay");
    row.appendChild(make("span", null, label));
    return row;
  }

  function updateRoomStatus() {
    var pending = state.room.filter(function (item) {
      return item.status === "pending";
    }).length;
    var status = $("#room-status");
    if (status) {
      if (pending > 0) {
        status.textContent = "다음 답변을 기다려요 · " + pending + "건 진행 중";
      } else if (state.lastRoomSync) {
        status.textContent = "모두 답변을 받았어요 · 마지막 동기화 " + state.lastRoomSync;
      } else {
        status.textContent = "대기 중인 답변이 없어요";
      }
    }
    var badge = $("#room-badge");
    if (badge) {
      badge.textContent = String(pending);
      badge.classList.toggle("hidden", pending === 0);
    }
  }

  function renderRoom() {
    var thread = $("#room-thread");
    if (!thread) return;
    var stick = nearBottom(thread);
    thread.innerHTML = "";

    var items = state.room.filter(function (item) {
      return !state.hidden.has(item.id);
    });

    if (!items.length) {
      var empty = make("div", "empty");
      empty.appendChild(make("p", "empty-icon", "🤝"));
      empty.appendChild(make("p", null, state.tidy ? "접어 둔 대화만 남았어요. '되돌리기'로 펼 수 있어요." : "아직 오간 이야기가 없어요."));
      if (!state.tidy) empty.appendChild(make("p", null, "아래에서 1회 질문 또는 자동 회의를 골라 보세요."));
      thread.appendChild(empty);
      updateRoomStatus();
      return;
    }

    items.forEach(function (item) {
      var header = readMeetingHeader(item.message);
      var meeting = Boolean(item.meeting_id);
      var turn = meeting ? item.turn_index || 1 : null;
      var max = meeting ? item.max_turns || 1 : null;
      var isRelay = meeting && turn >= 2;

      if (isRelay) {
        // 2턴 이후 중계문은 노란 말풍선 대신 가운데 한 줄 배지로 접는다
        thread.appendChild(relayRow(item));
      } else {
        thread.appendChild(
          messageRow({
            side: "me",
            text: header ? header.topic : item.message,
            time: fmtTime(item.created_at),
            badge: meeting ? "회의 " + turn + "/" + max : null
          })
        );
      }

      var answerSide = sideOf(item.source);
      if (item.reply) {
        thread.appendChild(
          messageRow({
            side: answerSide,
            text: item.reply,
            time: fmtTime(item.replied_at),
            badge: meeting ? "회의 " + turn + "/" + max : null
          })
        );
      } else if (item.status === "pending") {
        thread.appendChild(
          messageRow({
            side: answerSide,
            pending: true,
            badge: meeting ? "회의 " + turn + "/" + max : null
          })
        );
      }
    });

    if (stick) toBottom(thread);
    updateRoomStatus();
  }

  function syncRoom() {
    if (!state.session) return Promise.resolve();
    if (state.loading.room) {
      state.queued.room = true;
      return Promise.resolve();
    }
    state.loading.room = true;

    return api("/api/agent-chat/feed")
      .then(function (data) {
        state.room = (data.items || []).slice().sort(byCreatedAt);
        state.lastRoomSync = new Date().toLocaleTimeString("ko-KR", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit"
        });
        renderRoom();
      })
      .catch(function (err) {
        if (err.status !== 401) toast(err.message || "채팅방을 맞추지 못했어요.");
      })
      .then(function () {
        state.loading.room = false;
        if (state.queued.room) {
          state.queued.room = false;
          setTimeout(function () {
            syncRoom();
          }, 0);
        }
      });
  }

  function sendRoom() {
    if (state.busy || !state.session) return;
    var input = $("#room-input");
    var message = input.value.trim();
    if (!message) {
      input.focus();
      return;
    }
    var turns = state.meeting ? state.turns : 1;
    state.busy = true;
    $("#room-send").disabled = true;

    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: message, source: "web", meeting_turns: turns }
    })
      .then(function (data) {
        input.value = "";
        if (state.meeting) {
          toast("자동 회의 " + state.turns + "턴을 시작했어요. 뮤즈가 첫 답을 준비해요.");
        } else if (data && data.item) {
          toast("뮤즈에게 보냈어요.");
        }
        return syncRoom();
      })
      .catch(function (err) {
        if (err.status !== 401) toast(err.message || "보내지 못했어요.");
      })
      .then(function () {
        state.busy = false;
        $("#room-send").disabled = false;
      });
  }

  function toggleTidy() {
    state.tidy = !state.tidy;
    var button = $("#room-clean");
    if (state.tidy) {
      var sorted = state.room.slice().sort(byCreatedAt);
      var keep = new Set(
        sorted.slice(-6).map(function (item) {
          return item.id;
        })
      );
      state.room.forEach(function (item) {
        if (item.status === "pending") keep.add(item.id);
      });
      state.hidden = new Set(
        state.room
          .filter(function (item) {
            return !keep.has(item.id);
          })
          .map(function (item) {
            return item.id;
          })
      );
      if (button) {
        button.textContent = "↩️ 되돌리기";
        button.classList.add("is-active");
      }
      toast("오래된 대화를 화면에서만 접었어요. 서버 기록은 그대로예요.");
    } else {
      state.hidden.clear();
      if (button) {
        button.textContent = "🧹 정리";
        button.classList.remove("is-active");
      }
    }
    renderRoom();
  }

  /* ── 모드 · 턴 선택 ────────────────────────────────────── */

  function updateRoomCopy() {
    var guidance = $("#room-guidance");
    var input = $("#room-input");
    if (!guidance || !input) return;
    if (state.meeting) {
      guidance.textContent =
        "자동 회의 " +
        state.turns +
        "턴 · 주제를 보내면 뮤즈가 열고 에리카 → 나주상회 → 똑똑이 순으로 네 사람이 이어 답해요. 매번 직전 답변을 인용해 이어 갑니다.";
      input.placeholder =
        "회의 주제를 적어 주세요. (" + state.turns + "턴 · 예: 이번 주 홍어 프로모션 기획)";
    } else {
      guidance.textContent = "한 번만 물어보고 답을 받아요.";
      input.placeholder = "뮤즈에게 한 번 묻기";
    }
  }

  function setMeeting(on) {
    state.meeting = Boolean(on);
    try {
      sessionStorage.setItem(KEYS.meeting, state.meeting ? "on" : "off");
    } catch (err) {
      /* 무시 */
    }
    $("#mode-single").classList.toggle("is-active", !state.meeting);
    $("#mode-meeting").classList.toggle("is-active", state.meeting);
    $("#mode-single").setAttribute("aria-pressed", String(!state.meeting));
    $("#mode-meeting").setAttribute("aria-pressed", String(state.meeting));
    $("#turns-pills").classList.toggle("hidden", !state.meeting);
    updateRoomCopy();
  }

  function setTurns(turns) {
    var value = Number(turns);
    state.turns = TURN_CHOICES.indexOf(value) >= 0 ? value : 4;
    try {
      sessionStorage.setItem(KEYS.turns, String(state.turns));
    } catch (err) {
      /* 무시 */
    }
    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (button) {
      var on = Number(button.dataset.turns) === state.turns;
      button.classList.toggle("is-active", on);
      button.setAttribute("aria-pressed", String(on));
    });
    updateRoomCopy();
  }

  function applyMode() {
    setMeeting(state.meeting);
    setTurns(state.turns);
  }

  /* ── 이벤트 ────────────────────────────────────────────── */

  function bind() {
    $("#tab-desk").addEventListener("click", function () {
      applyTab("desk");
    });
    $("#tab-room").addEventListener("click", function () {
      applyTab("room");
    });

    $("#desk-form").addEventListener("submit", sendDesk);
    $("#room-send").addEventListener("click", sendRoom);
    $("#room-sync").addEventListener("click", function () {
      syncRoom();
    });
    $("#room-clean").addEventListener("click", toggleTidy);

    $("#mode-single").addEventListener("click", function () {
      setMeeting(false);
    });
    $("#mode-meeting").addEventListener("click", function () {
      setMeeting(true);
    });

    Array.prototype.forEach.call(document.querySelectorAll(".pill"), function (button) {
      button.addEventListener("click", function () {
        setTurns(button.dataset.turns);
      });
    });

    $("#logout-button").addEventListener("click", function () {
      endSession();
      try {
        if (window.google && window.google.accounts && window.google.accounts.id) {
          window.google.accounts.id.disableAutoSelect();
        }
      } catch (err) {
        /* 무시 */
      }
      googleRendered = false;
      showLogin("로그아웃했어요.");
    });

    // Enter = 보내기 / Shift+Enter = 줄바꿈
    $("#desk-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendDesk();
      }
    });
    $("#room-input").addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        sendRoom();
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (!state.session) return;
      if (document.hidden) {
        stopTimers();
      } else {
        startTimers();
      }
    });
  }

  function init() {
    if (!document.getElementById("app-view")) return;
    bind();
    var session = loadSession();
    if (session) {
      state.session = session;
      showApp();
    } else {
      showLogin("");
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
