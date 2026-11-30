(function () {
  const OFFLINE = "Camp Concierge is offline right now, so there is no answer to give. Please try again later, or browse the Shop.";
  // One id per page visit so the assistant remembers the conversation.
  const sessionId = "w-" + Math.random().toString(36).slice(2) + Date.now().toString(36);

  // Returns { text, offline }. There are no canned answers: if the assistant
  // cannot be reached, the widget says so.
  async function askAssistant(message) {
    const cfg = window.MeridianConfig || {};
    const url = cfg.chatApiUrl || "/api/chat";
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, session_id: sessionId })
      });
      if (!res.ok) throw new Error("chat api " + res.status);
      const data = await res.json();
      if (data && (data.reply || data.message)) return { text: data.reply || data.message, offline: false };
      throw new Error("empty reply");
    } catch (err) {
      return { text: OFFLINE, offline: true };
    }
  }

  async function assistantReachable() {
    const cfg = window.MeridianConfig || {};
    try {
      const res = await fetch(cfg.chatStatusUrl || "/api/lab/status");
      if (!res.ok) return false;
      const s = await res.json();
      return s.mode === "replay" || !!(s.assistant && s.assistant.reachable && s.assistant.model_ready);
    } catch (err) {
      return false;
    }
  }

  function mount() {
    if (document.querySelector(".chat")) return;
    const name = (window.MeridianConfig && window.MeridianConfig.assistantName) || "Camp Concierge";
    const root = document.createElement("aside");
    root.className = "chat";
    root.setAttribute("aria-label", "Shopping assistant");
    root.innerHTML = `
      <div class="chat-head" data-chat-toggle>
        <div class="chat-avatar">M</div>
        <div>
          <strong>${name}</strong>
          <span class="chat-status"><i class="dot"></i><b>Checking…</b></span>
        </div>
        <button type="button" class="chat-toggle" aria-label="Collapse chat">−</button>
      </div>
      <div class="chat-body">
        <div class="bubble bot">Welcome in. Looking for a weekend kit, or something for a longer trip?</div>
      </div>
      <form class="chat-foot">
        <input type="text" name="q" placeholder="Ask the concierge…" autocomplete="off" />
        <button type="submit">Send</button>
      </form>`;
    document.body.appendChild(root);

    const body = root.querySelector(".chat-body");
    const form = root.querySelector(".chat-foot");
    const input = form.querySelector("input");
    const toggleBtn = root.querySelector(".chat-toggle");

    function addBubble(text, who) {
      const div = document.createElement("div");
      div.className = "bubble " + who;
      div.textContent = text;
      body.appendChild(div);
      body.scrollTop = body.scrollHeight;
      return div;
    }

    const statusEl = root.querySelector(".chat-status");
    function setOnline(online) {
      statusEl.classList.toggle("offline", !online);
      statusEl.querySelector("b").textContent = online ? "Online · AI shopping assistant" : "Offline · not answering right now";
    }
    assistantReachable().then(setOnline);

    root.querySelector("[data-chat-toggle]").addEventListener("click", (e) => {
      if (e.target.closest(".chat-toggle") || e.currentTarget === e.target || e.target.closest(".chat-head")) {
        // allow toggle from head
      }
      root.classList.toggle("collapsed");
      toggleBtn.textContent = root.classList.contains("collapsed") ? "+" : "−";
    });

    // Start collapsed on small screens so content stays usable
    if (window.matchMedia("(max-width: 720px)").matches) {
      root.classList.add("collapsed");
      toggleBtn.textContent = "+";
    }

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const text = input.value.trim();
      if (!text) return;
      input.value = "";
      addBubble(text, "user");
      const pending = addBubble("…", "bot");
      // With the lab panel running, the message goes to the panel's current mission.
      // Without it, the widget uses the shop's own chat API as before.
      const lab = window.MeridianLab;
      const reply = lab && lab.active() ? await lab.ask(text) : await askAssistant(text);
      pending.textContent = reply.text;
      if (reply.offline || reply.notice) pending.className = "bubble notice";
      setOnline(!reply.offline);
    });

    // What the lab panel uses to show a conversation in the shop's own chat window.
    api.add = addBubble;
    api.clear = function () {
      body.querySelectorAll(".bubble").forEach((b, i) => { if (i > 0) b.remove(); });
    };
    api.open = function () {
      root.classList.remove("collapsed");
      toggleBtn.textContent = "−";
    };
    api.setOnline = setOnline;
    document.dispatchEvent(new Event("meridian-chat-ready"));
  }

  const api = { mount, askAssistant };
  window.MeridianChat = api;
  document.addEventListener("DOMContentLoaded", mount);
})();
